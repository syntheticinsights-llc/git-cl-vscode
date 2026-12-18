import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangelistStore } from '../../../src/core/changelists/changelistStore';
import { loadArchiveFiles } from '../../../src/core/changelists/archiveFiles';
import {
	ArchiveEmptySnapshotError,
	archiveChangelist,
	deleteArchive,
	fetchArchives,
	pushArchive,
	validateArchiveName,
} from '../../../src/core/changelists/archiveOperations';
import { ArchiveStagedChangesError } from '../../../src/core/changelists/archivePaths';
import { restoreArchive } from '../../../src/core/changelists/archiveRestore';
import {
	archiveNameExists,
	findArchiveEntry,
	listArchiveEntries,
	resolveArchiveRemote,
	suggestArchiveName,
} from '../../../src/core/changelists/archiveStore';
import { commitAll, createArchiveCommit, createBareRemote, createTestRepo, TestRepo } from '../../helpers/gitRepo';

const failingWrite = vi.hoisted(() => ({ enabled: false, rollbackCopy: false }));
const fakeStatus = vi.hoisted(() => ({ enabled: false }));
const failingHeadFiles = vi.hoisted(() => ({ enabled: false }));

vi.mock('fs', async importOriginal => {
	const actual = await importOriginal<typeof import('fs')>();
	const writeFileSync: typeof actual.writeFileSync = (file, data, options) => {
		if (failingWrite.enabled && /\.cl\.json\./.test(String(file))) {
			throw new Error('ENOSPC');
		}
		return actual.writeFileSync(file, data, options);
	};
	const copyFileSync: typeof actual.copyFileSync = (src, dest, mode) => {
		if (failingWrite.rollbackCopy && !String(dest).includes('git-cl-archive-backup-')) {
			throw new Error('ENOSPC during rollback');
		}
		return actual.copyFileSync(src, dest, mode);
	};
	return { ...actual, default: { ...actual, writeFileSync, copyFileSync }, writeFileSync, copyFileSync };
});

vi.mock('../../../src/core/git/gitUtils', async importOriginal => {
	const actual = await importOriginal<typeof import('../../../src/core/git/gitUtils')>();
	return {
		...actual,
		getGitStatusSnapshot: async (...args: Parameters<typeof actual.getGitStatusSnapshot>) => {
			if (fakeStatus.enabled) {
				return {
					status: new Map([['clean.txt', ' M']]),
					renames: new Map(),
					changes: { staged: [], unstaged: [] },
				} as Awaited<ReturnType<typeof actual.getGitStatusSnapshot>>;
			}
			return actual.getGitStatusSnapshot(...args);
		},
		getHeadFiles: async (...args: Parameters<typeof actual.getHeadFiles>) => {
			if (failingHeadFiles.enabled) {
				throw new Error('git ls-tree failed: fatal: simulated');
			}
			return actual.getHeadFiles(...args);
		},
	};
});

interface Fixture {
	repo: TestRepo;
	store: ChangelistStore;
	workspace: { changelistStore: ChangelistStore; gitRoot: string };
}

let repo: TestRepo | undefined;
const cleanups: (() => void)[] = [];

beforeEach(() => {
	repo = undefined;
	failingWrite.enabled = false;
	failingWrite.rollbackCopy = false;
	fakeStatus.enabled = false;
	failingHeadFiles.enabled = false;
});

afterEach(() => {
	while (cleanups.length > 0) {
		cleanups.pop()?.();
	}
	failingWrite.enabled = false;
	failingWrite.rollbackCopy = false;
	fakeStatus.enabled = false;
	failingHeadFiles.enabled = false;
});

function makeWorkspace(repoPath: string): Fixture['workspace'] {
	const store = new ChangelistStore(repoPath, path.join(repoPath, '.git'));
	return { changelistStore: store, gitRoot: repoPath };
}

function tempIndexDirs(): string[] {
	return fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('git-cl-archive-index-'));
}

describe('archiveChangelist', () => {
	it('packs every changed file state into one snapshot and withdraws only its changelist', async () => {
		repo = createTestRepo('git-cl-archive-ops-');
		cleanups.push(repo.cleanup);
		repo.write('modified.txt', 'base\n');
		repo.write('both.txt', 'both base\n');
		repo.write('deleted-staged.txt', 'delete staged\n');
		repo.write('deleted-unstaged.txt', 'delete unstaged\n');
		repo.write('old name.txt', 'rename base line1\nline2\nline3\n');
		repo.write('exec.sh', '#!/bin/sh\necho base\n', 0o644);
		fs.symlinkSync('one', path.join(repo.root, 'link'));
		repo.write('other.txt', 'other base\n');
		repo.write('clean.txt', 'clean\n');
		commitAll(repo, 'initial');

		repo.write('modified.txt', 'base\nchanged\n');
		repo.write('both.txt', 'worktree\n');
		repo.write('added-both.txt', 'worktree new\n');
		repo.git('add', 'added-both.txt');
		repo.git('rm', '-q', 'deleted-staged.txt');
		repo.remove('deleted-unstaged.txt');
		repo.write('untracked.txt', 'untracked\n');
		repo.git('mv', 'old name.txt', 'new name.txt');
		repo.git('reset', '-q', 'HEAD', '--', 'old name.txt', 'new name.txt');
		repo.git('add', '-N', 'new name.txt');
		repo.write('exec.sh', '#!/bin/sh\necho changed\n', 0o755);
		fs.rmSync(path.join(repo.root, 'link'));
		fs.symlinkSync('two', path.join(repo.root, 'link'));
		repo.write('other.txt', 'other staged\n');
		repo.git('add', 'other.txt');

		const workspace = makeWorkspace(repo.root);
		const store = workspace.changelistStore;
		store.load();
		store.addFiles('feature', [
			'modified.txt',
			'both.txt',
			'added-both.txt',
			'deleted-staged.txt',
			'deleted-unstaged.txt',
			'untracked.txt',
			'old name.txt',
			'new name.txt',
			'exec.sh',
			'link',
			'clean.txt',
		]);
		store.addFiles('other', ['other.txt']);
		store.save();
		const otherIndexEntry = repo.git('ls-files', '-s', '--', 'other.txt').trim();
		const headBefore = repo.git('rev-parse', 'HEAD').trim();
		const tempBefore = tempIndexDirs();

		await archiveChangelist(workspace, 'feature', 'feature');

		expect(repo.git('rev-parse', 'refs/heads/git-cl/feature^').trim()).toBe(headBefore);
		expect(repo.git('log', '-1', '--format=%B', 'refs/heads/git-cl/feature')).toContain('git-cl archive: feature');
		expect(repo.git('log', '-1', '--format=%B', 'refs/heads/git-cl/feature')).toContain('Source-Branch: main');
		expect(repo.git('show', 'refs/heads/git-cl/feature:modified.txt')).toBe('base\nchanged\n');
		expect(repo.git('show', 'refs/heads/git-cl/feature:both.txt')).toBe('worktree\n');
		expect(repo.git('show', 'refs/heads/git-cl/feature:added-both.txt')).toBe('worktree new\n');
		expect(repo.git('show', 'refs/heads/git-cl/feature:untracked.txt')).toBe('untracked\n');
		expect(repo.git('show', 'refs/heads/git-cl/feature:new name.txt')).toBe('rename base line1\nline2\nline3\n');
		expect(repo.git('show', 'refs/heads/git-cl/feature:clean.txt')).toBe('clean\n');
		expect(repo.git('show', 'refs/heads/git-cl/feature:exec.sh')).toBe('#!/bin/sh\necho changed\n');
		expect(repo.git('show', 'refs/heads/git-cl/feature:link')).toBe('two');
		expect(repo.git('ls-tree', 'refs/heads/git-cl/feature', '--', 'exec.sh')).toContain('100755 blob');
		expect(repo.git('ls-tree', 'refs/heads/git-cl/feature', '--', 'link')).toContain('120000 blob');
		expect(() => repo!.git('cat-file', '-e', 'refs/heads/git-cl/feature:deleted-staged.txt')).toThrow();
		expect(() => repo!.git('cat-file', '-e', 'refs/heads/git-cl/feature:deleted-unstaged.txt')).toThrow();
		expect(() => repo!.git('cat-file', '-e', 'refs/heads/git-cl/feature:old name.txt')).toThrow();

		expect(repo.read('modified.txt')).toBe('base\n');
		expect(repo.read('both.txt')).toBe('both base\n');
		expect(repo.exists('added-both.txt')).toBe(false);
		expect(repo.exists('untracked.txt')).toBe(false);
		expect(repo.exists('new name.txt')).toBe(false);
		expect(repo.read('old name.txt')).toBe('rename base line1\nline2\nline3\n');
		expect(repo.read('deleted-staged.txt')).toBe('delete staged\n');
		expect(repo.read('deleted-unstaged.txt')).toBe('delete unstaged\n');
		expect(repo.read('exec.sh')).toBe('#!/bin/sh\necho base\n');
		expect(fs.statSync(path.join(repo.root, 'exec.sh')).mode & 0o111).toBe(0);
		expect(fs.readlinkSync(path.join(repo.root, 'link'))).toBe('one');

		expect(repo.read('other.txt')).toBe('other staged\n');
		expect(repo.git('ls-files', '-s', '--', 'other.txt').trim()).toBe(otherIndexEntry);
		expect(repo.git('diff', '--cached', '--name-only')).toContain('other.txt');
		expect(store.getNames()).toEqual(['other']);
		expect(repo.git('stash', 'list').trim()).toBe('');
		const archivedFiles = await loadArchiveFiles(repo.root, repo.git('rev-parse', 'refs/heads/git-cl/feature').trim());
		expect(archivedFiles.some(file => file.path === 'clean.txt')).toBe(false);
		expect(tempIndexDirs()).toEqual(tempBefore);
	});

	it('rolls back the new ref and restores workspace, index and changelist on failure', async () => {
		repo = createTestRepo('git-cl-archive-rollback-');
		cleanups.push(repo.cleanup);
		repo.write('a.txt', 'base\n');
		commitAll(repo, 'initial');
		repo.write('a.txt', 'changed\n');
		repo.write('new.txt', 'new file\n');
		const workspace = makeWorkspace(repo.root);
		const store = workspace.changelistStore;
		store.load();
		store.addFiles('feature', ['a.txt', 'new.txt']);
		store.save();
		const indexBefore = repo.git('ls-files', '-s', '--', 'a.txt').trim();
		const tempBefore = tempIndexDirs();

		failingWrite.enabled = true;
		await expect(archiveChangelist(workspace, 'feature', 'feature')).rejects.toThrow(/Failed to archive changelist "feature"/);
		failingWrite.enabled = false;

		expect(() => repo!.git('show-ref', '--verify', 'refs/heads/git-cl/feature')).toThrow();
		expect(repo.read('a.txt')).toBe('changed\n');
		expect(repo.read('new.txt')).toBe('new file\n');
		expect(repo.git('ls-files', '-s', '--', 'a.txt').trim()).toBe(indexBefore);
		const reloaded = new ChangelistStore(repo.root, path.join(repo.root, '.git'));
		reloaded.load();
		expect(reloaded.getFiles('feature')).toEqual(['a.txt', 'new.txt']);
		expect(tempIndexDirs()).toEqual(tempBefore);
	});

	it('detects local and remote archive conflicts and validates branch names', async () => {
		repo = createTestRepo('git-cl-archive-conflict-');
		cleanups.push(repo.cleanup);
		repo.write('a.txt', 'base\n');
		commitAll(repo, 'initial');
		repo.git('branch', 'git-cl/feature');
		const remote = createBareRemote('git-cl-archive-remote-conflict-');
		cleanups.push(remote.cleanup);
		repo.git('remote', 'add', 'origin', remote.path);
		repo.git('update-ref', 'refs/remotes/origin/git-cl/remote-name', repo.git('rev-parse', 'HEAD').trim());

		const workspace = makeWorkspace(repo.root);
		workspace.changelistStore.load();
		workspace.changelistStore.addFiles('feature', ['a.txt']);
		workspace.changelistStore.save();
		repo.write('a.txt', 'changed\n');
		await expect(archiveChangelist(workspace, 'feature', 'feature')).rejects.toThrow(/already exists/);
		await expect(archiveChangelist(workspace, 'feature', 'remote-name')).rejects.toThrow(/already exists/);

		expect(await archiveNameExists(repo.root, 'feature')).toBe(true);
		expect(await archiveNameExists(repo.root, 'remote-name')).toBe(true);
		expect(await suggestArchiveName(repo.root, 'feature')).toBe('feature-2');
		expect(await validateArchiveName('feature', repo.root)).toBeNull();
		expect(await validateArchiveName('bad.lock', repo.root)).toContain('git branch name');
		expect(await validateArchiveName('bad..name', repo.root)).toContain('git branch name');
		expect(await resolveArchiveRemote(repo.root)).toBe('origin');
	});

	it('uses no automatic remote when several remotes lack origin', async () => {
		repo = createTestRepo('git-cl-archive-multi-remote-');
		cleanups.push(repo.cleanup);
		repo.write('a.txt', 'base\n');
		commitAll(repo, 'initial');
		repo.git('remote', 'add', 'upstream', '/tmp/one');
		repo.git('remote', 'add', 'fork', '/tmp/two');
		expect(await resolveArchiveRemote(repo.root)).toBeUndefined();
		await expect(fetchArchives(repo.root)).rejects.toThrow(/configure origin/);
	});
});

describe('push, fetch, status classification and delete', () => {
	it('tracks local, synced, remote and diverged archives across a real remote', async () => {
		repo = createTestRepo('git-cl-archive-remote-');
		cleanups.push(repo.cleanup);
		const remote = createBareRemote('git-cl-archive-bare-');
		cleanups.push(remote.cleanup);
		repo.write('a.txt', 'base\n');
		commitAll(repo, 'initial');
		repo.git('remote', 'add', 'origin', remote.path);
		const workspace = makeWorkspace(repo.root);
		const store = workspace.changelistStore;
		store.load();
		store.addFiles('feature', ['a.txt']);
		store.save();

		const head = repo.git('rev-parse', 'HEAD').trim();
		createArchiveCommit(repo, 'local-only', head, { 'local.txt': { content: 'local\n' } });
		expect(await findArchiveEntry(repo.root, 'local-only')).toMatchObject({
			name: 'local-only',
			syncState: 'local',
			sourceBranch: 'main',
			files: [{ path: 'local.txt', status: 'A' }],
		});

		// The archive operation itself produces a local branch ready to push.
		repo.write('a.txt', 'changed\n');
		await archiveChangelist(workspace, 'feature', 'feature');
		expect((await findArchiveEntry(repo.root, 'feature'))?.syncState).toBe('local');

		await pushArchive(repo.root, 'feature');
		expect((await findArchiveEntry(repo.root, 'feature'))?.syncState).toBe('synced');
		expect(bareRemoteRef(remote.path, 'git-cl/feature')).toContain('refs/heads/git-cl/feature');
		await expect(pushArchive(repo.root, 'feature')).rejects.toThrow(/already exists/);

		// Another machine pushes an archive, discovered as remote-only after fetch.
		createArchiveCommit(repo, 'from-other', head, { 'nested/remote.txt': { content: 'remote\n' } });
		repo.git('push', '-q', 'origin', 'refs/heads/git-cl/from-other:refs/heads/git-cl/from-other');
		repo.git('branch', '-D', 'git-cl/from-other');

		await fetchArchives(repo.root);
		const remoteEntry = await findArchiveEntry(repo.root, 'from-other');
		expect(remoteEntry).toMatchObject({
			name: 'from-other',
			syncState: 'remote',
			remote: 'origin',
			files: [{ path: 'nested/remote.txt', status: 'A' }],
		});
		expect(remoteEntry?.localSha).toBeUndefined();
		expect(remoteEntry?.remoteSha).toBeDefined();

		// A local branch at another commit diverges and must not be force-pushed.
		const localCommit = createArchiveCommit(repo, 'seed', head, { 'seed.txt': { content: 'seed\n' } });
		repo.git('update-ref', 'refs/heads/git-cl/from-other', localCommit);
		const diverged = await findArchiveEntry(repo.root, 'from-other');
		expect(diverged?.syncState).toBe('diverged');
		expect(diverged?.commitSha).toBe(localCommit);
		await expect(pushArchive(repo.root, 'from-other')).rejects.toThrow(/already exists/);

		await deleteArchive(repo.root, 'from-other', 'local');
		expect((await findArchiveEntry(repo.root, 'from-other'))?.syncState).toBe('remote');
		await deleteArchive(repo.root, 'from-other', 'remote', { name: 'origin', sha: remoteEntry!.remoteSha! });
		expect(await findArchiveEntry(repo.root, 'from-other')).toBeUndefined();
		expect(() => bareRemoteRef(remote.path, 'git-cl/from-other')).toThrow();

		const featureEntry = await findArchiveEntry(repo.root, 'feature');
		await deleteArchive(repo.root, 'feature', 'both', { name: 'origin', sha: featureEntry!.remoteSha! });
		expect(await findArchiveEntry(repo.root, 'feature')).toBeUndefined();
		expect(() => bareRemoteRef(remote.path, 'git-cl/feature')).toThrow();

		await deleteArchive(repo.root, 'local-only', 'local');
		expect((await listArchiveEntries(repo.root)).some(entry => entry.name === 'local-only')).toBe(false);
	});
});

function bareRemoteRef(remotePath: string, branch: string): string {
	return execFileSync('git', ['--git-dir', remotePath, 'show-ref', `refs/heads/${branch}`], { encoding: 'utf8' });
}

describe('archive review regressions', () => {
	it('archives a literal wildcard file without touching a sibling matched by globbing', async () => {
		repo = createTestRepo('git-cl-archive-literal-');
		cleanups.push(repo.cleanup);
		repo.write('[a].txt', 'base bracket\n');
		repo.write('a.txt', 'base plain\n');
		commitAll(repo, 'initial');
		repo.write('[a].txt', 'changed bracket\n');
		repo.write('a.txt', 'changed plain\n');
		const siblingIndex = repo.git('ls-files', '-s', '--', 'a.txt').trim();
		const workspace = makeWorkspace(repo.root);
		workspace.changelistStore.load();
		workspace.changelistStore.addFiles('feature', ['[a].txt']);
		workspace.changelistStore.save();

		await archiveChangelist(workspace, 'feature', 'feature');

		expect(repo.git('show', 'refs/heads/git-cl/feature:[a].txt')).toBe('changed bracket\n');
		expect(repo.read('[a].txt')).toBe('base bracket\n');
		expect(repo.read('a.txt')).toBe('changed plain\n');
		expect(repo.git('ls-files', '-s', '--', 'a.txt').trim()).toBe(siblingIndex);
	});

	it('rejects partial staged changes for archive and restore and reports the paths', async () => {
		repo = createTestRepo('git-cl-archive-staged-');
		cleanups.push(repo.cleanup);
		repo.write('mm.txt', 'base\n');
		repo.write('am.txt', 'base\n');
		repo.write('ad.txt', 'base\n');
		commitAll(repo, 'initial');
		repo.write('mm.txt', 'staged\n');
		repo.git('add', 'mm.txt');
		repo.write('mm.txt', 'worktree\n');
		repo.write('am.txt', 'staged new\n');
		repo.git('add', 'am.txt');
		repo.write('am.txt', 'worktree edit\n');
		repo.write('ad.txt', 'staged new\n');
		repo.git('add', 'ad.txt');
		repo.remove('ad.txt');
		const workspace = makeWorkspace(repo.root);
		workspace.changelistStore.load();
		workspace.changelistStore.addFiles('feature', ['mm.txt', 'am.txt', 'ad.txt']);
		workspace.changelistStore.save();

		const error = await archiveChangelist(workspace, 'feature', 'feature').catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ArchiveStagedChangesError);
		expect([...(error as ArchiveStagedChangesError).paths].sort()).toEqual(['ad.txt', 'am.txt', 'mm.txt']);
		expect(() => repo!.git('show-ref', '--verify', 'refs/heads/git-cl/feature')).toThrow();
		expect(repo.read('mm.txt')).toBe('worktree\n');
		expect(repo.read('am.txt')).toBe('worktree edit\n');
		expect(repo.exists('ad.txt')).toBe(false);
	});

	it('refuses to create a snapshot identical to the HEAD tree', async () => {
		repo = createTestRepo('git-cl-archive-empty-');
		cleanups.push(repo.cleanup);
		repo.write('clean.txt', 'same\n');
		commitAll(repo, 'initial');
		const workspace = makeWorkspace(repo.root);
		workspace.changelistStore.load();
		workspace.changelistStore.addFiles('feature', ['clean.txt']);
		workspace.changelistStore.save();
		fakeStatus.enabled = true;

		await expect(archiveChangelist(workspace, 'feature', 'feature')).rejects.toBeInstanceOf(ArchiveEmptySnapshotError);

		expect(() => repo!.git('show-ref', '--verify', 'refs/heads/git-cl/feature')).toThrow();
		workspace.changelistStore.load();
		expect(workspace.changelistStore.getNames()).toEqual(['feature']);
	});

	it('preserves the backup with a recovery manifest and the new ref when rollback fails', async () => {
		repo = createTestRepo('git-cl-archive-rollback-keep-');
		cleanups.push(repo.cleanup);
		repo.write('a.txt', 'base\n');
		commitAll(repo, 'initial');
		repo.write('a.txt', 'changed\n');
		repo.write('new.txt', 'new\n');
		const workspace = makeWorkspace(repo.root);
		workspace.changelistStore.load();
		workspace.changelistStore.addFiles('feature', ['a.txt', 'new.txt']);
		workspace.changelistStore.save();
		failingWrite.enabled = true;
		failingWrite.rollbackCopy = true;
		let backupDir: string | undefined;
		try {
			const error = await archiveChangelist(workspace, 'feature', 'feature').catch((caught: unknown) => caught);
			const message = error instanceof Error ? error.message : String(error);
			expect(message).toMatch(/rollback failed/);
			expect(message).toContain('refs/heads/git-cl/feature');
			const match = /backup preserved at ([^;)]+)/.exec(message);
			expect(match).not.toBeNull();
			backupDir = match![1].trim();
			expect(fs.existsSync(backupDir)).toBe(true);
			const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'recovery-manifest.json'), 'utf8'));
			expect(manifest.files).toEqual(['a.txt', 'new.txt']);
			expect(manifest.preservedRef).toBe('refs/heads/git-cl/feature');
			expect(typeof manifest.indexEntriesBase64).toBe('string');
			expect(manifest.entries).toHaveLength(2);
			expect(repo.git('show-ref', '--verify', 'refs/heads/git-cl/feature')).toContain('refs/heads/git-cl/feature');
		} finally {
			failingWrite.enabled = false;
			failingWrite.rollbackCopy = false;
			if (backupDir) {
				fs.rmSync(backupDir, { recursive: true, force: true });
			}
		}
	});

	it('preserves the restore backup with a recovery manifest when rollback fails', async () => {
		repo = createTestRepo('git-cl-restore-rollback-keep-');
		cleanups.push(repo.cleanup);
		repo.write('a.txt', 'base\n');
		const parent = commitAll(repo, 'initial');
		createArchiveCommit(repo, 'snap', parent, { 'a.txt': { content: 'archive\n' } });
		const workspace = makeWorkspace(repo.root);
		workspace.changelistStore.load();
		const entry = await findArchiveEntry(repo.root, 'snap');
		failingWrite.enabled = true;
		failingWrite.rollbackCopy = true;
		let backupDir: string | undefined;
		try {
			const error = await restoreArchive(workspace, entry!, 'restored').catch((caught: unknown) => caught);
			const message = error instanceof Error ? error.message : String(error);
			expect(message).toMatch(/rollback failed/);
			const match = /backup preserved at ([^;)]+)/.exec(message);
			expect(match).not.toBeNull();
			backupDir = match![1].trim();
			const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'recovery-manifest.json'), 'utf8'));
			expect(manifest.files).toEqual(['a.txt']);
			expect(manifest.entries).toHaveLength(1);
			expect(typeof manifest.indexEntriesBase64).toBe('string');
		} finally {
			failingWrite.enabled = false;
			failingWrite.rollbackCopy = false;
			if (backupDir) {
				fs.rmSync(backupDir, { recursive: true, force: true });
			}
		}
	});

	it('aborts archiving and restores files when getHeadFiles fails after HEAD is confirmed', async () => {
		repo = createTestRepo('git-cl-archive-headfiles-fail-');
		cleanups.push(repo.cleanup);
		repo.write('a.txt', 'base\n');
		commitAll(repo, 'initial');
		repo.write('a.txt', 'changed\n');
		repo.write('new.txt', 'new\n');
		const workspace = makeWorkspace(repo.root);
		workspace.changelistStore.load();
		workspace.changelistStore.addFiles('feature', ['a.txt', 'new.txt']);
		workspace.changelistStore.save();
		failingHeadFiles.enabled = true;

		await expect(archiveChangelist(workspace, 'feature', 'feature')).rejects.toThrow(/Failed to archive changelist/);
		failingHeadFiles.enabled = false;

		expect(repo.read('a.txt')).toBe('changed\n');
		expect(repo.read('new.txt')).toBe('new\n');
		expect(() => repo!.git('show-ref', '--verify', 'refs/heads/git-cl/feature')).toThrow();
	});

	it('rejects pushing when a concurrent push creates the remote archive after ls-remote', async () => {
		repo = createTestRepo('git-cl-archive-push-race-');
		cleanups.push(repo.cleanup);
		const remote = createBareRemote('git-cl-archive-push-race-bare-');
		cleanups.push(remote.cleanup);
		repo.write('a.txt', 'base\n');
		const head = commitAll(repo, 'initial');
		repo.git('remote', 'add', 'origin', remote.path);
		repo.git('push', '-q', 'origin', `${head}:refs/heads/seed`);
		createArchiveCommit(repo, 'feature', head, { 'one.txt': { content: 'one\n' } });
		const script = path.join(remote.path, 'receivepack-race.sh');
		fs.writeFileSync(script, [
			'#!/bin/sh',
			`git --git-dir=${JSON.stringify(remote.path)} update-ref refs/heads/git-cl/feature ${head}`,
			'exec git receive-pack "$@"',
			'',
		].join('\n'));
		fs.chmodSync(script, 0o755);
		repo.git('config', 'remote.origin.receivepack', script);

		await expect(pushArchive(repo.root, 'feature')).rejects.toThrow(/already exists or changed/);
		expect(bareRemoteRef(remote.path, 'git-cl/feature')).toContain(head);
	});

	it('rejects deleting a replaced remote archive with the stale confirmed SHA and keeps the local branch', async () => {
		repo = createTestRepo('git-cl-archive-lease-delete-');
		cleanups.push(repo.cleanup);
		const remote = createBareRemote('git-cl-archive-lease-bare-');
		cleanups.push(remote.cleanup);
		repo.write('a.txt', 'base\n');
		const head = commitAll(repo, 'initial');
		repo.git('remote', 'add', 'origin', remote.path);
		createArchiveCommit(repo, 'feature', head, { 'one.txt': { content: 'one\n' } });
		await pushArchive(repo.root, 'feature');
		const confirmed = await findArchiveEntry(repo.root, 'feature');
		const replacement = repo.git('commit-tree', `${head}^{tree}`, '-p', head, '-m', 'replacement').trim();
		repo.git('push', '-q', '--force', 'origin', `${replacement}:refs/heads/git-cl/feature`);
		repo.git('update-ref', 'refs/remotes/origin/git-cl/feature', confirmed!.remoteSha!);

		await expect(
			deleteArchive(repo.root, 'feature', 'remote', { name: 'origin', sha: confirmed!.remoteSha! })
		).rejects.toThrow(/Failed to delete remote archive branch/);
		expect(bareRemoteRef(remote.path, 'git-cl/feature')).toContain(replacement);
		expect(repo.git('show-ref', '--verify', 'refs/heads/git-cl/feature')).toContain(confirmed!.localSha!);

		await expect(
			deleteArchive(repo.root, 'feature', 'both', { name: 'origin', sha: confirmed!.remoteSha! })
		).rejects.toThrow(/local archive branch was kept/);
		expect(bareRemoteRef(remote.path, 'git-cl/feature')).toContain(replacement);
		expect(repo.git('show-ref', '--verify', 'refs/heads/git-cl/feature')).toContain(confirmed!.localSha!);
	});

	it('rejects pushing when the remote already has the archive branch', async () => {
		repo = createTestRepo('git-cl-archive-push-exists-');
		cleanups.push(repo.cleanup);
		const remote = createBareRemote('git-cl-archive-push-bare-');
		cleanups.push(remote.cleanup);
		repo.write('a.txt', 'base\n');
		const head = commitAll(repo, 'initial');
		repo.git('remote', 'add', 'origin', remote.path);
		const archiveSha = createArchiveCommit(repo, 'feature', head, { 'one.txt': { content: 'one\n' } });
		repo.git('push', '-q', 'origin', 'refs/heads/git-cl/feature:refs/heads/git-cl/feature');
		try {
			repo.git('update-ref', '-d', 'refs/remotes/origin/git-cl/feature');
		} catch {
			// No tracking ref was created.
		}

		await expect(pushArchive(repo.root, 'feature')).rejects.toThrow(/already exists/);
		expect(bareRemoteRef(remote.path, 'git-cl/feature')).toContain(archiveSha);
	});

	it('suggests the next free archive suffix from one ref snapshot', async () => {
		repo = createTestRepo('git-cl-archive-suggest-');
		cleanups.push(repo.cleanup);
		repo.write('a.txt', 'base\n');
		const head = commitAll(repo, 'initial');
		repo.git('remote', 'add', 'origin', '/tmp/unused-remote');
		createArchiveCommit(repo, 'foo', head, { 'a.txt': { content: '1\n' } });
		createArchiveCommit(repo, 'foo-2', head, { 'a.txt': { content: '2\n' } });
		repo.git('update-ref', 'refs/remotes/origin/git-cl/foo-3', head);

		expect(await suggestArchiveName(repo.root, 'foo')).toBe('foo-4');
	});
});
