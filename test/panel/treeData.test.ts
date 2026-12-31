import { describe, expect, it } from 'vitest';
import type { ArchiveFileEntry, ChangelistSnapshot, SnapshotFileInfo, SnapshotRepoInfo } from '../../panel/src/api/client';
import { resolvePrimaryAction, syncSummaryText } from '../../panel/src/workbench/stagingAction';
import { archiveLineStatsOf, buildChangelistIndexTree, buildScopeFileTree, lineStatsOf, rowOf } from '../../panel/src/workbench/treeData';

function fileInfo(additions: number, deletions: number, extra: Partial<SnapshotFileInfo> = {}): SnapshotFileInfo {
	return { code: 'M', additions, deletions, importOnly: false, ...extra };
}

function snapshotWith(
	prefixTree: ChangelistSnapshot['prefixTree'],
	changelistNames: string[],
	files: Record<string, SnapshotFileInfo> = {},
	unassigned: string[] = [],
): ChangelistSnapshot {
	return {
		repo: {
			root: '/repo',
			name: 'repo',
			branch: 'main',
			head: 'abc',
			specialState: null,
			upstream: null,
			ahead: 0,
			behind: 0,
			defaultRemote: null,
		},
		changelists: changelistNames.map((name) => ({
			name,
			files: [`${name}.txt`],
			stagedCount: 0,
			unstagedCount: 1,
		})),
		prefixTree,
		unassigned,
		fileTreeByGroup: {},
		files,
		changes: { staged: [], unstaged: [] },
		stagedSnapshot: { fingerprint: 'x', hasStaged: false, hasConflicts: false, files: [] },
		archives: [],
	};
}

describe('buildChangelistIndexTree', () => {
	it('counts changelist leaves recursively for nested prefix groups', () => {
		const snapshot = snapshotWith(
			[
				{ type: 'item', item: 'solo' },
				{
					type: 'group',
					prefix: 'feat',
					children: [
						{ type: 'item', item: 'feat-a' },
						{
							type: 'group',
							prefix: 'feat-ui',
							children: [
								{ type: 'item', item: 'feat-ui-a' },
								{ type: 'item', item: 'feat-ui-b' },
							],
						},
					],
				},
			],
			['solo', 'feat-a', 'feat-ui-a', 'feat-ui-b'],
		);

		const nodes = buildChangelistIndexTree(snapshot);
		const solo = rowOf(nodes[0]!);
		expect(solo.kind).toBe('changelist');

		const group = rowOf(nodes[1]!);
		expect(group).toMatchObject({ kind: 'prefix', label: 'feat', changelistCount: 3 });

		const nestedGroup = rowOf(nodes[1]!.children![1]!);
		expect(nestedGroup).toMatchObject({ kind: 'prefix', label: 'ui', changelistCount: 2 });
	});

	it('aggregates file counts and line stats for changelists, prefix groups, and unassigned', () => {
		const files: Record<string, SnapshotFileInfo> = {
			'solo.txt': fileInfo(3, 1),
			'feat-a.txt': fileInfo(2, 0),
			'feat-ui-a.txt': fileInfo(0, 4),
			'feat-ui-b.txt': fileInfo(5, 5),
			'loose.txt': fileInfo(1, 2),
		};
		const snapshot = snapshotWith(
			[
				{ type: 'item', item: 'solo' },
				{
					type: 'group',
					prefix: 'feat',
					children: [
						{ type: 'item', item: 'feat-a' },
						{
							type: 'group',
							prefix: 'feat-ui',
							children: [
								{ type: 'item', item: 'feat-ui-a' },
								{ type: 'item', item: 'feat-ui-b' },
							],
						},
					],
				},
			],
			['solo', 'feat-a', 'feat-ui-a', 'feat-ui-b'],
			files,
			['loose.txt'],
		);

		const nodes = buildChangelistIndexTree(snapshot);
		expect(rowOf(nodes[0]!)).toMatchObject({ kind: 'changelist', fileCount: 1, additions: 3, deletions: 1 });
		expect(rowOf(nodes[1]!)).toMatchObject({
			kind: 'prefix', changelistCount: 3, fileCount: 3, additions: 7, deletions: 9,
		});
		expect(rowOf(nodes[1]!.children![1]!)).toMatchObject({
			kind: 'prefix', changelistCount: 2, fileCount: 2, additions: 5, deletions: 9,
		});
		expect(nodes.map(rowOf).find((row) => row.kind === 'unassigned')).toMatchObject({
			kind: 'unassigned', fileCount: 1, additions: 1, deletions: 2,
		});
	});

	it('counts a rename pair once in fileCount and line stats', () => {
		const files: Record<string, SnapshotFileInfo> = {
			'old.txt': fileInfo(4, 2),
			'new.txt': fileInfo(4, 2, { code: 'R', renameFrom: 'old.txt' }),
			'other.txt': fileInfo(1, 0),
		};
		const snapshot = snapshotWith(
			[{ type: 'item', item: 'renamed' }],
			['renamed'],
			files,
		);
		snapshot.changelists[0]!.files = ['old.txt', 'new.txt', 'other.txt'];

		const row = rowOf(buildChangelistIndexTree(snapshot)[0]!);
		expect(row).toMatchObject({ kind: 'changelist', fileCount: 2, additions: 5, deletions: 2 });
	});
});

describe('lineStatsOf', () => {
	it('sums additions and deletions across visible files', () => {
		const files: Record<string, SnapshotFileInfo> = {
			'a.ts': fileInfo(3, 1),
			'b.ts': fileInfo(2, 4),
		};
		expect(lineStatsOf(['a.ts', 'b.ts'], files)).toEqual({ fileCount: 2, additions: 5, deletions: 5 });
	});

	it('folds a renamed-away path into its visible target', () => {
		const files: Record<string, SnapshotFileInfo> = {
			'old.ts': fileInfo(9, 9),
			'new.ts': fileInfo(8, 3, { code: 'R', renameFrom: 'old.ts' }),
		};
		expect(lineStatsOf(['old.ts', 'new.ts'], files)).toEqual({ fileCount: 1, additions: 8, deletions: 3 });
	});

	it('treats missing file info and zero-change files as zero', () => {
		const files: Record<string, SnapshotFileInfo> = {
			'empty.ts': fileInfo(0, 0),
			'bin.png': fileInfo(0, 0, { code: 'A' }),
		};
		expect(lineStatsOf(['empty.ts', 'bin.png', 'missing.ts'], files)).toEqual({ fileCount: 3, additions: 0, deletions: 0 });
		expect(lineStatsOf([], files)).toEqual({ fileCount: 0, additions: 0, deletions: 0 });
	});
});

describe('archiveLineStatsOf', () => {
	const entry = (path: string, stats?: { additions: number; deletions: number }): ArchiveFileEntry => ({
		path,
		status: 'M',
		lineStats: stats,
	});

	it('sums available line stats and skips entries without them', () => {
		const entries = [entry('a.ts', { additions: 3, deletions: 2 }), entry('b.ts'), entry('c.ts', { additions: 0, deletions: 4 })];
		expect(archiveLineStatsOf(entries)).toEqual({ additions: 3, deletions: 6 });
	});

	it('returns zeroes for an empty archive', () => {
		expect(archiveLineStatsOf([])).toEqual({ additions: 0, deletions: 0 });
	});
});

describe('buildScopeFileTree', () => {
	it('includes import-only files inside a folder action path without matching sibling prefixes', () => {
		const files: Record<string, SnapshotFileInfo> = {
			'pkg/a/main.dart': fileInfo(5, 2, { code: ' M' }),
			'pkg/a/sub/import_only.dart': fileInfo(1, 1, { code: ' M', importOnly: true }),
			'pkg/a-extra/other_import.dart': fileInfo(1, 0, { code: ' M', importOnly: true }),
			'pkg/b/main_b.dart': fileInfo(2, 0, { code: ' M' }),
		};
		const allPaths = Object.keys(files);
		const snapshot = snapshotWith([{ type: 'item', item: 'feat-a' }], ['feat-a'], files);
		snapshot.changelists[0]!.files = allPaths;

		const nodes = buildScopeFileTree('feat-a', allPaths, snapshot, false);
		const pkgFolder = nodes[0]!;
		const pkgRow = rowOf(pkgFolder);
		expect(pkgRow).toMatchObject({ kind: 'folder', path: 'pkg' });
		if (pkgRow.kind === 'folder') {
			expect([...pkgRow.paths].sort()).toEqual([...allPaths].sort());
		}

		const folderA = pkgFolder.children!.find((child) => {
			const row = rowOf(child);
			return row.kind === 'folder' && row.path === 'pkg/a';
		})!;
		const folderARow = rowOf(folderA);
		expect(folderARow.kind).toBe('folder');
		if (folderARow.kind === 'folder') {
			expect([...folderARow.paths].sort()).toEqual([
				'pkg/a/main.dart',
				'pkg/a/sub/import_only.dart',
			]);
		}

		const importGroup = nodes.map(rowOf).find((row) => row.kind === 'importOnly');
		expect(importGroup).toMatchObject({
			kind: 'importOnly',
			paths: ['pkg/a-extra/other_import.dart', 'pkg/a/sub/import_only.dart'],
		});
	});
});

describe('resolvePrimaryAction', () => {
	const baseRepo: SnapshotRepoInfo = {
		root: '/repo',
		name: 'repo',
		branch: 'main',
		head: 'abc',
		specialState: null,
		upstream: 'origin/main',
		ahead: 0,
		behind: 0,
		defaultRemote: null,
	};

	it('turns into push when commit message is empty and branch is ahead of upstream', () => {
		const action = resolvePrimaryAction({
			message: '   ',
			hasStaged: false,
			repo: { ...baseRepo, ahead: 2 },
			hasConflicts: false,
			isBusy: false,
			submitting: false,
		});
		expect(action).toEqual({
			kind: 'push',
			disabled: false,
			label: '推送 2',
			tooltip: '推送 2 个提交到 origin/main',
		});
	});

	it('stays push when message is empty even if files are staged, then switches to commit once a message is typed', () => {
		const emptyMsg = resolvePrimaryAction({
			message: '',
			hasStaged: true,
			repo: { ...baseRepo, ahead: 1 },
			hasConflicts: false,
			isBusy: false,
			submitting: false,
		});
		expect(emptyMsg.kind).toBe('push');
		expect(emptyMsg.disabled).toBe(false);

		const withMsg = resolvePrimaryAction({
			message: 'feat: next',
			hasStaged: true,
			repo: { ...baseRepo, ahead: 1 },
			hasConflicts: false,
			isBusy: false,
			submitting: false,
		});
		expect(withMsg).toEqual({ kind: 'commit', disabled: false, label: '提交' });
	});

	it('turns into publish when branch has no upstream but a default remote exists', () => {
		const action = resolvePrimaryAction({
			message: '',
			hasStaged: false,
			repo: { ...baseRepo, branch: 'feat/x', upstream: null, defaultRemote: 'origin' },
			hasConflicts: false,
			isBusy: false,
			submitting: false,
		});
		expect(action).toEqual({
			kind: 'publish',
			disabled: false,
			label: '发布分支',
			tooltip: '将分支 feat/x 推送到 origin 并设置上游跟踪',
		});
	});

	it('returns disabled commit when nothing is staged and nothing needs pushing', () => {
		expect(resolvePrimaryAction({
			message: '',
			hasStaged: false,
			repo: baseRepo,
			hasConflicts: false,
			isBusy: false,
			submitting: false,
		})).toEqual({ kind: 'commit', disabled: true, label: '提交' });
	});

	it('formats sync summary text cleanly across states', () => {
		expect(syncSummaryText(2, { ...baseRepo, ahead: 1 })).toBe('已暂存 2 项');
		expect(syncSummaryText(0, { ...baseRepo, ahead: 2, behind: 1 })).toBe('待推送 2 · 落后 1');
		expect(syncSummaryText(0, { ...baseRepo, ahead: 3 })).toBe('待推送 3 个提交');
		expect(syncSummaryText(0, { ...baseRepo, upstream: null, defaultRemote: 'origin' })).toBe('分支尚未推送到远端');
		expect(syncSummaryText(0, { ...baseRepo, behind: 2 })).toBe('落后远端 2 个提交');
		expect(syncSummaryText(0, baseRepo)).toBe('已暂存 0 项');
	});
});
