import { describe, expect, it } from 'vitest';
import type { ArchiveFileEntry, ChangelistSnapshot, SnapshotFileInfo } from '../../panel/src/api/client';
import { archiveLineStatsOf, buildChangelistIndexTree, lineStatsOf, rowOf } from '../../panel/src/workbench/treeData';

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
		repo: { root: '/repo', name: 'repo', branch: 'main', head: 'abc', specialState: null },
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
