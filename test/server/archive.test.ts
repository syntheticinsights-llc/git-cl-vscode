import * as fs from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ArchiveFileEntry } from '../../src/core/changelists/archiveFiles';
import type { RestoreRisks } from '../../src/core/changelists/archiveRestore';
import type { ChangelistSnapshot } from '../../src/server/snapshot';
import { commitAll, createArchiveCommit, createBareRemote } from '../helpers/gitRepo';
import { createScanRoot, initRepo, repoQuery, startTestServer, TestServer } from './helpers';

const servers: TestServer[] = [];
const roots: string[] = [];
const cleanups: Array<() => void> = [];

afterEach(async () => {
	while (servers.length > 0) {
		await servers.pop()?.dispose();
	}
	while (roots.length > 0) {
		fs.rmSync(roots.pop()!, { recursive: true, force: true });
	}
	while (cleanups.length > 0) {
		cleanups.pop()?.();
	}
});

describe('archive operations', () => {
	it('creates, inspects, preflights, restores and deletes an archive', async () => {
		const scanRoot = createScanRoot();
		roots.push(scanRoot);
		const repo = initRepo(path.join(scanRoot, 'archive'));
		repo.write('a.txt', 'base\n');
		repo.write('b.txt', 'b\n');
		commitAll(repo, 'initial');
		repo.write('a.txt', 'work\n');
		repo.write('b.txt', 'b2\n');
		const server = await startTestServer({ scanRoots: [scanRoot] });
		servers.push(server);
		expect((await server.request('POST', '/api/changelist/add', {
			repo: repo.root,
			name: 'saved',
			files: ['a.txt', 'b.txt'],
		})).status).toBe(200);

		const rejectedKeep = await server.request<{ code: string }>('POST', '/api/archive/create', {
			repo: repo.root,
			changelist: 'saved',
			keepWorkingChanges: true,
		});
		expect(rejectedKeep.status).toBe(400);
		expect(rejectedKeep.body.code).toBe('KEEP_WORKING_CHANGES_UNSUPPORTED');
		expect(repo.git('branch', '--list', 'git-cl/saved').trim()).toBe('');

		const created = await server.request<{ name: string }>('POST', '/api/archive/create', {
			repo: repo.root,
			changelist: 'saved',
			archiveName: 'saved',
		});
		expect(created.status).toBe(200);
		expect(created.body.name).toBe('saved');
		expect(repo.git('branch', '--list', 'git-cl/saved').trim()).not.toBe('');
		expect(repo.read('a.txt')).toBe('base\n');
		expect(repo.read('b.txt')).toBe('b\n');
		const snapshotAfterArchive = await server.request<ChangelistSnapshot>('GET', `/api/snapshot?${repoQuery(repo)}`);
		expect(snapshotAfterArchive.body.changelists).toEqual([]);
		expect(snapshotAfterArchive.body.archives).toHaveLength(1);
		expect(snapshotAfterArchive.body.archives[0]).toMatchObject({
			name: 'saved',
			syncState: 'local',
			fileCount: 2,
		});

		const files = await server.request<ArchiveFileEntry[]>('GET', `/api/archive/files?${repoQuery(repo, { name: 'saved' })}`);
		expect(files.status).toBe(200);
		expect(files.body.map(file => file.path)).toEqual(['a.txt', 'b.txt']);
		expect(files.body[0]).toMatchObject({ status: 'M' });
		expect((await server.request('GET', `/api/archive/files?${repoQuery(repo)}`)).status).toBe(400);
		expect((await server.request('GET', `/api/archive/files?${repoQuery(repo, { name: 'missing' })}`)).status).toBe(404);

		const cleanRisks = await server.request<RestoreRisks>('POST', '/api/archive/restore-check', { repo: repo.root, name: 'saved' });
		expect(cleanRisks.status).toBe(200);
		expect(cleanRisks.body).toEqual({ conflicts: [] });

		repo.write('a.txt', 'dirty\n');
		const dirtyRisks = await server.request<RestoreRisks>('POST', '/api/archive/restore-check', { repo: repo.root, name: 'saved' });
		expect(dirtyRisks.body.conflicts).toEqual(['a.txt']);
		const blockedRestore = await server.request<{ code: string; details: RestoreRisks }>('POST', '/api/archive/restore', {
			repo: repo.root,
			name: 'saved',
		});
		expect(blockedRestore.status).toBe(409);
		expect(blockedRestore.body.code).toBe('RESTORE_RISKS');
		expect(blockedRestore.body.details.conflicts).toEqual(['a.txt']);
		expect(repo.read('a.txt')).toBe('dirty\n');
		repo.git('checkout', '--', 'a.txt');

		repo.git('checkout', '-b', 'feature');
		const mismatchRisks = await server.request<RestoreRisks>('POST', '/api/archive/restore-check', { repo: repo.root, name: 'saved' });
		expect(mismatchRisks.body).toEqual({
			conflicts: [],
			branchMismatch: { sourceBranch: 'main', currentBranch: 'feature' },
		});
		const mismatchRestore = await server.request<{ code: string }>('POST', '/api/archive/restore', { repo: repo.root, name: 'saved' });
		expect(mismatchRestore.status).toBe(409);
		expect(mismatchRestore.body.code).toBe('RESTORE_RISKS');

		const forced = await server.request('POST', '/api/archive/restore', { repo: repo.root, name: 'saved', force: true });
		expect(forced.status).toBe(200);
		expect(repo.read('a.txt')).toBe('work\n');
		expect(repo.read('b.txt')).toBe('b2\n');
		const restoredSnapshot = await server.request<ChangelistSnapshot>('GET', `/api/snapshot?${repoQuery(repo)}`);
		expect(restoredSnapshot.body.changelists).toEqual([
			{ name: 'saved', files: ['a.txt', 'b.txt'], stagedCount: 0, unstagedCount: 2 },
		]);

		expect((await server.request('POST', '/api/archive/delete', { repo: repo.root, name: 'saved' })).status).toBe(200);
		expect(repo.git('branch', '--list', 'git-cl/saved').trim()).toBe('');
		expect((await server.request('GET', `/api/archive/files?${repoQuery(repo, { name: 'saved' })}`)).status).toBe(404);
		expect((await server.request('POST', '/api/archive/delete', { repo: repo.root, name: 'missing' })).status).toBe(400);
		expect((await server.request('POST', '/api/archive/delete', { repo: repo.root, name: 'saved', scope: 'bogus' })).status).toBe(400);
	});

	it('reports a conflicting archive name with a suggestion', async () => {
		const scanRoot = createScanRoot();
		roots.push(scanRoot);
		const repo = initRepo(path.join(scanRoot, 'conflict'));
		repo.write('a.txt', 'base\n');
		const head = commitAll(repo, 'initial');
		repo.write('a.txt', 'work\n');
		createArchiveCommit(repo, 'demo', head, { 'other.txt': { content: 'x\n' } });
		const server = await startTestServer({ scanRoots: [scanRoot] });
		servers.push(server);
		expect((await server.request('POST', '/api/changelist/add', { repo: repo.root, name: 'demo', files: ['a.txt'] })).status).toBe(200);
		const conflict = await server.request<{ code: string; details: { suggestedName: string } }>('POST', '/api/archive/create', {
			repo: repo.root,
			changelist: 'demo',
		});
		expect(conflict.status).toBe(409);
		expect(conflict.body.code).toBe('ARCHIVE_NAME_CONFLICT');
		expect(conflict.body.details.suggestedName).toBe('demo-2');
		expect(repo.read('a.txt')).toBe('work\n');
	});

	it('pushes, fetches and deletes remote archive branches', async () => {
		const scanRoot = createScanRoot();
		roots.push(scanRoot);
		const repo = initRepo(path.join(scanRoot, 'remote'));
		repo.write('a.txt', 'base\n');
		commitAll(repo, 'initial');
		const remote = createBareRemote('git-cl-web-remote-');
		cleanups.push(remote.cleanup);
		repo.git('remote', 'add', 'origin', remote.path);
		repo.write('a.txt', 'work\n');
		const server = await startTestServer({ scanRoots: [scanRoot] });
		servers.push(server);
		expect((await server.request('POST', '/api/changelist/add', { repo: repo.root, name: 'remote-work', files: ['a.txt'] })).status).toBe(200);
		expect((await server.request('POST', '/api/archive/create', {
			repo: repo.root,
			changelist: 'remote-work',
			archiveName: 'remote-arch',
		})).status).toBe(200);

		expect((await server.request('POST', '/api/archive/push', { repo: repo.root, name: 'remote-arch' })).status).toBe(200);
		expect(repo.git('--git-dir', remote.path, 'for-each-ref', 'refs/heads/git-cl/')).toContain('refs/heads/git-cl/remote-arch');
		expect((await server.request('POST', '/api/archive/fetch', { repo: repo.root })).status).toBe(200);
		const snapshot = await server.request<ChangelistSnapshot>('GET', `/api/snapshot?${repoQuery(repo)}`);
		expect(snapshot.body.archives[0]).toMatchObject({ name: 'remote-arch', syncState: 'synced' });

		expect((await server.request('POST', '/api/archive/delete', {
			repo: repo.root,
			name: 'remote-arch',
			scope: 'both',
		})).status).toBe(200);
		expect(repo.git('--git-dir', remote.path, 'for-each-ref', 'refs/heads/git-cl/').trim()).toBe('');
		expect(repo.git('branch', '--list', 'git-cl/remote-arch').trim()).toBe('');
		expect((await server.request('POST', '/api/archive/push', { repo: repo.root, name: 'missing' })).status).toBe(400);
		expect((await server.request('POST', '/api/archive/delete', {
			repo: repo.root,
			name: 'missing',
			scope: 'remote',
		})).status).toBe(400);
	});
});
