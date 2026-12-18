import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChangelistStore } from '../../../src/core/changelists/changelistStore';
import { findArchiveEntry } from '../../../src/core/changelists/archiveStore';
import { archiveChangelist } from '../../../src/core/changelists/archiveOperations';
import {
	ArchiveGitVersionError,
	ArchiveRestoreConflictError,
	createMergeTreeError,
	ensureMergeWithinScope,
	findRestoreRisks,
	restoreArchive,
} from '../../../src/core/changelists/archiveRestore';
import { ArchivePathError, ArchiveStagedChangesError } from '../../../src/core/changelists/archivePaths';
import { captureArchiveBackup } from '../../../src/core/changelists/archiveBackup';
import { commitAll, createArchiveCommit, createTestRepo, TestRepo } from '../../helpers/gitRepo';

function gitInput(cwd: string, args: string[], input: string): string {
	return execFileSync('git', args, { cwd, input, encoding: 'utf8' }).trim();
}

let repo: TestRepo | undefined;

beforeEach(() => {
	repo = undefined;
});

afterEach(() => {
	repo?.cleanup();
});

function workspace(repoPath: string): { changelistStore: ChangelistStore; gitRoot: string } {
	const store = new ChangelistStore(repoPath, path.join(repoPath, '.git'));
	store.load();
	return { changelistStore: store, gitRoot: repoPath };
}

describe('restoreArchive', () => {
	it('restores all file states atomically into the working tree without polluting the real index', async () => {
		repo = createTestRepo('git-cl-archive-restore-');
		repo.write('mod.txt', 'one\ntwo\nthree\n');
		repo.write('del.txt', 'delete me\n');
		repo.write('olddir/old.txt', 'rename me\n');
		repo.write('binary.bin', Buffer.from([0, 1, 2, 3]));
		repo.write('exec.sh', '#!/bin/sh\necho base\n', 0o644);
		fs.symlinkSync('one', path.join(repo.root, 'link'));
		repo.write('other-staged.txt', 'other base\n');
		const parent = commitAll(repo, 'initial');
		const archiveCommit = createArchiveCommit(repo, 'snap', parent, {
			'mod.txt': { content: 'one\narchive\nthree\n' },
			'nested/deep/add.txt': { content: 'added\n' },
			'del.txt': null,
			'olddir/old.txt': null,
			'newdir/deep/new.txt': { content: 'rename me\n' },
			'binary.bin': { content: Buffer.from([0, 9, 9, 9]) },
			'exec.sh': { content: '#!/bin/sh\necho archive\n', mode: '100755' },
			'link': { content: 'two', mode: '120000' },
		});
		repo.write('other-staged.txt', 'other staged\n');
		repo.git('add', 'other-staged.txt');
		const otherIndexBefore = repo.git('ls-files', '-s', '--', 'other-staged.txt').trim();
		const target = workspace(repo.root);
		target.changelistStore.addFiles('existing', ['other-staged.txt']);
		target.changelistStore.save();

		const entry = await findArchiveEntry(repo.root, 'snap');
		expect(entry).toBeDefined();
		const risks = await findRestoreRisks(target, entry!);
		expect(risks.conflicts).toEqual([]);

		await restoreArchive(target, entry!, 'restored');

		expect(repo.read('mod.txt')).toBe('one\narchive\nthree\n');
		expect(repo.read('nested/deep/add.txt')).toBe('added\n');
		expect(repo.exists('del.txt')).toBe(false);
		expect(repo.exists('olddir/old.txt')).toBe(false);
		expect(repo.exists('olddir')).toBe(false);
		expect(repo.read('newdir/deep/new.txt')).toBe('rename me\n');
		expect(fs.readFileSync(path.join(repo.root, 'binary.bin'))).toEqual(Buffer.from([0, 9, 9, 9]));
		expect(repo.read('exec.sh')).toBe('#!/bin/sh\necho archive\n');
		expect(fs.statSync(path.join(repo.root, 'exec.sh')).mode & 0o111).not.toBe(0);
		expect(fs.lstatSync(path.join(repo.root, 'link')).isSymbolicLink()).toBe(true);
		expect(fs.readlinkSync(path.join(repo.root, 'link'))).toBe('two');

		expect(repo.git('diff', '--cached', '--name-only').trim()).toBe('other-staged.txt');
		expect(repo.git('ls-files', '-s', '--', 'other-staged.txt').trim()).toBe(otherIndexBefore);
		expect(repo.read('other-staged.txt')).toBe('other staged\n');

		target.changelistStore.load();
		expect(target.changelistStore.getNames().sort()).toEqual(['existing', 'restored']);
		expect(target.changelistStore.getFiles('existing')).toEqual(['other-staged.txt']);
		expect([...target.changelistStore.getFiles('restored')].sort()).toEqual([
			'binary.bin',
			'del.txt',
			'exec.sh',
			'link',
			'mod.txt',
			'nested/deep/add.txt',
			'newdir/deep/new.txt',
			'olddir/old.txt',
		]);
		expect(repo.git('show-ref', '--verify', 'refs/heads/git-cl/snap')).toContain(archiveCommit);
	});

	it('merges with an advanced HEAD using 3-way merge and context offsets', async () => {
		repo = createTestRepo('git-cl-archive-merge-');
		repo.write('merge.txt', Array.from({ length: 10 }, (_, i) => `line${i + 1}`).join('\n') + '\n');
		const parent = commitAll(repo, 'initial');
		createArchiveCommit(repo, 'snap', parent, {
			'merge.txt': { content: 'line1\nline2\nline3\nline4\nline5\nline6\nline7\narchive8\nline9\nline10\n' },
		});
		repo.write('merge.txt', 'head1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\nline9\nline10\n');
		commitAll(repo, 'advance head');
		const target = workspace(repo.root);
		const entry = await findArchiveEntry(repo.root, 'snap');

		await restoreArchive(target, entry!, 'restored');

		expect(repo.read('merge.txt')).toBe(
			'head1\nline2\nline3\nline4\nline5\nline6\nline7\narchive8\nline9\nline10\n'
		);
		expect(repo.git('diff', '--cached', '--name-only').trim()).toBe('');
	});

	it('aborts atomically on text or binary conflicts and reports risks', async () => {
		repo = createTestRepo('git-cl-archive-conflict-');
		repo.write('conflict.txt', 'a\nb\nc\n');
		repo.write('binary.bin', Buffer.from([0, 1, 2]));
		const parent = commitAll(repo, 'initial');
		createArchiveCommit(repo, 'snap', parent, {
			'conflict.txt': { content: 'a\narchive\nc\n' },
			'binary.bin': { content: Buffer.from([0, 3, 4]) },
		});
		repo.git('checkout', '-q', '-b', 'feature');
		repo.write('conflict.txt', 'a\nlocal\nc\n');
		repo.write('binary.bin', Buffer.from([0, 9, 9]));
		const indexBefore = repo.git('ls-files', '-s');
		const target = workspace(repo.root);
		const entry = await findArchiveEntry(repo.root, 'snap');

		const risks = await findRestoreRisks(target, entry!);
		expect(risks.conflicts.sort()).toEqual(['binary.bin', 'conflict.txt']);
		expect(risks.branchMismatch).toEqual({ sourceBranch: 'main', currentBranch: 'feature' });

		await expect(restoreArchive(target, entry!, 'restored')).rejects.toBeInstanceOf(ArchiveRestoreConflictError);

		expect(repo.read('conflict.txt')).toBe('a\nlocal\nc\n');
		expect(fs.readFileSync(path.join(repo.root, 'binary.bin'))).toEqual(Buffer.from([0, 9, 9]));
		expect(repo.git('ls-files', '-s')).toBe(indexBefore);
		target.changelistStore.load();
		expect(target.changelistStore.getNames()).toEqual([]);
		expect(repo.git('show-ref', '--verify', 'refs/heads/git-cl/snap')).toContain(entry!.commitSha);
	});

	it('merges restored files into an existing target changelist when requested', async () => {
		repo = createTestRepo('git-cl-archive-target-');
		repo.write('a.txt', 'base\n');
		const parent = commitAll(repo, 'initial');
		createArchiveCommit(repo, 'snap', parent, { 'a.txt': { content: 'archive\n' } });
		const target = workspace(repo.root);
		target.changelistStore.addFiles('snap', ['other.txt']);
		target.changelistStore.save();
		const entry = await findArchiveEntry(repo.root, 'snap');

		await restoreArchive(target, entry!, 'snap');

		target.changelistStore.load();
		expect([...target.changelistStore.getFiles('snap')].sort()).toEqual(['a.txt', 'other.txt']);
		expect(repo.read('a.txt')).toBe('archive\n');
	});
});

describe('restoreArchive native merge guardrails', () => {
	it('reports a conflict when a renamed archive target already has unrelated worktree text', async () => {
		repo = createTestRepo('git-cl-restore-rename-conflict-');
		repo.write('old.txt', 'rename base\n');
		const parent = commitAll(repo, 'initial');
		createArchiveCommit(repo, 'snap', parent, {
			'old.txt': null,
			'new.txt': { content: 'rename base\n' },
		});
		repo.write('new.txt', 'unrelated local text\n');
		const target = workspace(repo.root);
		const entry = await findArchiveEntry(repo.root, 'snap');

		await expect(restoreArchive(target, entry!, 'restored')).rejects.toBeInstanceOf(ArchiveRestoreConflictError);

		expect(repo.read('old.txt')).toBe('rename base\n');
		expect(repo.read('new.txt')).toBe('unrelated local text\n');
	});

	it('restores an orphan archive commit against the empty-tree baseline', async () => {
		repo = createTestRepo('git-cl-restore-orphan-');
		repo.write('a.txt', 'base\n');
		commitAll(repo, 'initial');
		const blob = gitInput(repo.root, ['hash-object', '-w', '--stdin'], 'orphan\n');
		const tree = gitInput(repo.root, ['mktree'], `100644 blob ${blob}\tonly.txt\n`);
		const commit = gitInput(
			repo.root,
			['commit-tree', tree, '-m', 'git-cl archive: orphan\n\nSource-Branch: main'],
			''
		);
		repo.git('update-ref', 'refs/heads/git-cl/orphan', commit);
		const target = workspace(repo.root);
		const entry = await findArchiveEntry(repo.root, 'orphan');

		await restoreArchive(target, entry!, 'restored');

		expect(repo.read('only.txt')).toBe('orphan\n');
		expect(repo.read('a.txt')).toBe('base\n');
	});

	it('merges an archive from another branch with the current branch', async () => {
		repo = createTestRepo('git-cl-restore-cross-branch-');
		repo.write('merge.txt', Array.from({ length: 8 }, (_, i) => `line${i + 1}`).join('\n') + '\n');
		const parent = commitAll(repo, 'initial');
		createArchiveCommit(repo, 'snap', parent, {
			'merge.txt': { content: 'line1\nline2\nline3\nline4\nline5\nline6\nline7\narchived8\n' },
		}, 'main');
		repo.git('checkout', '-q', '-b', 'feature');
		repo.write('merge.txt', 'feature1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\n');
		commitAll(repo, 'feature work');
		const target = workspace(repo.root);
		const entry = await findArchiveEntry(repo.root, 'snap');

		await restoreArchive(target, entry!, 'restored');

		expect(repo.read('merge.txt')).toBe(
			'feature1\nline2\nline3\nline4\nline5\nline6\nline7\narchived8\n'
		);
	});

	it('rejects restore when an affected path has staged changes', async () => {
		repo = createTestRepo('git-cl-restore-staged-');
		repo.write('a.txt', 'base\n');
		const parent = commitAll(repo, 'initial');
		createArchiveCommit(repo, 'snap', parent, { 'a.txt': { content: 'archive\n' } });
		repo.write('a.txt', 'staged\n');
		repo.git('add', 'a.txt');
		const indexBefore = repo.git('ls-files', '-s');
		const target = workspace(repo.root);
		const entry = await findArchiveEntry(repo.root, 'snap');

		await expect(restoreArchive(target, entry!, 'restored')).rejects.toThrow(ArchiveStagedChangesError);
		await expect(restoreArchive(target, entry!, 'restored')).rejects.toThrow(/a\.txt/);

		expect(repo.read('a.txt')).toBe('staged\n');
		expect(repo.git('ls-files', '-s')).toBe(indexBefore);
	});

	it('merges or conflicts with an untracked target file without clobbering it', async () => {
		repo = createTestRepo('git-cl-restore-untracked-');
		repo.write('seed.txt', 'seed\n');
		const parent = commitAll(repo, 'initial');
		createArchiveCommit(repo, 'same', parent, { 'new.txt': { content: 'same\n' } });
		createArchiveCommit(repo, 'different', parent, { 'new.txt': { content: 'archive\n' } });
		repo.write('new.txt', 'same\n');
		const target = workspace(repo.root);

		await restoreArchive(target, (await findArchiveEntry(repo.root, 'same'))!, 'same');
		expect(repo.read('new.txt')).toBe('same\n');

		await expect(
			restoreArchive(target, (await findArchiveEntry(repo.root, 'different'))!, 'different')
		).rejects.toBeInstanceOf(ArchiveRestoreConflictError);
		expect(repo.read('new.txt')).toBe('same\n');
	});

	it('blocks restoring over an ignored untracked file but allows tracked ignored paths', async () => {
		repo = createTestRepo('git-cl-restore-ignored-');
		repo.write('.gitignore', '*.log\n');
		repo.write('tracked.log', 'base\n');
		repo.git('add', '-f', 'tracked.log');
		const parent = commitAll(repo, 'initial');
		createArchiveCommit(repo, 'tracked-only', parent, { 'tracked.log': { content: 'archive\n' } });
		createArchiveCommit(repo, 'adds-ignored', parent, { 'local.log': { content: 'from archive\n' } });
		repo.write('local.log', 'local ignored\n');
		const target = workspace(repo.root);

		await restoreArchive(target, (await findArchiveEntry(repo.root, 'tracked-only'))!, 'tracked-only');
		expect(repo.read('tracked.log')).toBe('archive\n');

		await expect(
			restoreArchive(target, (await findArchiveEntry(repo.root, 'adds-ignored'))!, 'ignored')
		).rejects.toBeInstanceOf(ArchiveRestoreConflictError);
		expect(repo.read('local.log')).toBe('local ignored\n');
	});

	it('refuses to write through a symbolic-link parent inside or outside the repository', async () => {
		repo = createTestRepo('git-cl-restore-symlink-parent-');
		repo.write('seed.txt', 'seed\n');
		const parent = commitAll(repo, 'initial');
		const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-cl-restore-outside-'));
		try {
			fs.mkdirSync(path.join(repo.root, 'target'));
			fs.symlinkSync(path.join(repo.root, 'target'), path.join(repo.root, 'alias'));
			fs.symlinkSync(outsideDir, path.join(repo.root, 'outside'));
			createArchiveCommit(repo, 'inside', parent, { 'alias/file.txt': { content: 'inside\n' } });
			createArchiveCommit(repo, 'outside', parent, { 'outside/file.txt': { content: 'outside\n' } });
			const target = workspace(repo.root);

			await expect(
				restoreArchive(target, (await findArchiveEntry(repo.root, 'inside'))!, 'inside')
			).rejects.toBeInstanceOf(ArchivePathError);
			expect(fs.existsSync(path.join(repo.root, 'target', 'file.txt'))).toBe(false);

			await expect(
				restoreArchive(target, (await findArchiveEntry(repo.root, 'outside'))!, 'outside')
			).rejects.toBeInstanceOf(ArchivePathError);
			expect(fs.existsSync(path.join(outsideDir, 'file.txt'))).toBe(false);
		} finally {
			fs.rmSync(outsideDir, { recursive: true, force: true });
		}
	});

	it('keeps CRLF line endings when archiving and immediately restoring a text file', async () => {
		repo = createTestRepo('git-cl-restore-crlf-');
		repo.write('.gitattributes', '*.txt text eol=crlf\n');
		repo.write('crlf.txt', 'line1\r\nline2\r\nline3\r\n');
		commitAll(repo, 'initial');
		repo.write('crlf.txt', 'line1\r\nchanged\r\nline3\r\n');
		const target = workspace(repo.root);
		target.changelistStore.addFiles('feature', ['crlf.txt']);
		target.changelistStore.save();

		await archiveChangelist(target, 'feature', 'feature');
		await restoreArchive(target, (await findArchiveEntry(repo.root, 'feature'))!, 'restored');

		expect(fs.readFileSync(path.join(repo.root, 'crlf.txt'))).toEqual(Buffer.from('line1\r\nchanged\r\nline3\r\n'));
	});

	it('preserves an executable worktree mode when the archive only changes text', async () => {
		repo = createTestRepo('git-cl-restore-mode-');
		repo.write('script.sh', '#!/bin/sh\necho base\n', 0o644);
		const parent = commitAll(repo, 'initial');
		createArchiveCommit(repo, 'snap', parent, {
			'script.sh': { content: '#!/bin/sh\necho archive\n', mode: '100644' },
		});
		fs.chmodSync(path.join(repo.root, 'script.sh'), 0o755);
		const target = workspace(repo.root);

		await restoreArchive(target, (await findArchiveEntry(repo.root, 'snap'))!, 'restored');

		expect(repo.read('script.sh')).toBe('#!/bin/sh\necho archive\n');
		expect(fs.statSync(path.join(repo.root, 'script.sh')).mode & 0o111).not.toBe(0);
	});
});

describe('backup symlink guard', () => {
	it('refuses to capture a backup through a symbolic-link parent', async () => {
		repo = createTestRepo('git-cl-backup-symlink-');
		repo.write('seed.txt', 'seed\n');
		commitAll(repo, 'initial');
		fs.mkdirSync(path.join(repo.root, 'target'));
		fs.symlinkSync(path.join(repo.root, 'target'), path.join(repo.root, 'alias'));

		await expect(captureArchiveBackup(repo.root, ['alias/file.txt'])).rejects.toBeInstanceOf(ArchivePathError);
		expect(fs.existsSync(path.join(repo.root, 'target', 'file.txt'))).toBe(false);
	});
});

describe('native merge helpers', () => {
	it('rejects a merged tree that changes paths outside the archive scope', async () => {
		repo = createTestRepo('git-cl-restore-scope-');
		repo.write('a.txt', 'a\n');
		repo.write('outside.txt', 'outside\n');
		repo.git('add', 'a.txt');
		repo.git('commit', '-qm', 'a');
		const treeA = repo.git('rev-parse', 'HEAD^{tree}').trim();
		repo.git('add', 'outside.txt');
		repo.git('commit', '-qm', 'outside');
		const treeB = repo.git('rev-parse', 'HEAD^{tree}').trim();

		await expect(ensureMergeWithinScope(repo.root, treeA, treeB, ['a.txt'])).rejects.toThrow(/outside\.txt/);
		await expect(ensureMergeWithinScope(repo.root, treeA, treeB, ['a.txt', 'outside.txt'])).resolves.toBeUndefined();
		await expect(ensureMergeWithinScope(repo.root, treeA, treeA, ['a.txt'])).resolves.toBeUndefined();
	});

	it('maps unsupported merge-tree options to a Git version upgrade error', () => {
		expect(createMergeTreeError(129, "error: unknown option `merge-base'", '')).toBeInstanceOf(ArchiveGitVersionError);
		expect(createMergeTreeError(129, 'usage: git merge-tree [--write-tree]', '')).toBeInstanceOf(ArchiveGitVersionError);
		const generic = createMergeTreeError(128, 'fatal: not a git repository', '');
		expect(generic).not.toBeInstanceOf(ArchiveGitVersionError);
		expect(generic.message).toContain('git merge-tree failed');
	});
});
