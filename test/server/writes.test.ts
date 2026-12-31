import * as fs from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChangelistSnapshot } from '../../src/server/snapshot';
import { commitAll } from '../helpers/gitRepo';
import { createScanRoot, initRepo, repoQuery, startTestServer, TestServer } from './helpers';

const servers: TestServer[] = [];
const roots: string[] = [];

afterEach(async () => {
	while (servers.length > 0) {
		await servers.pop()?.dispose();
	}
	while (roots.length > 0) {
		fs.rmSync(roots.pop()!, { recursive: true, force: true });
	}
});

async function setupRepo(files: Record<string, string>): Promise<{ repoRoot: string; repo: ReturnType<typeof initRepo>; server: TestServer }> {
	const scanRoot = createScanRoot();
	roots.push(scanRoot);
	const repo = initRepo(path.join(scanRoot, 'work'));
	for (const [file, content] of Object.entries(files)) {
		repo.write(file, content);
	}
	commitAll(repo, 'initial');
	const server = await startTestServer({ scanRoots: [scanRoot] });
	servers.push(server);
	return { repoRoot: repo.root, repo, server };
}

describe('changelist operations', () => {
	it('adds, moves, removes, deletes and prunes files, rejecting unsafe paths', async () => {
		const { repo, server } = await setupRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' });
		repo.write('a.txt', 'a2\n');
		repo.write('b.txt', 'b2\n');
		repo.write('c.txt', 'c2\n');
		const clFile = path.join(repo.root, '.git', 'cl.json');
		const readCl = (): Record<string, string[]> => JSON.parse(fs.readFileSync(clFile, 'utf-8'));

		expect((await server.request('POST', '/api/changelist/add', { repo: repo.root, name: 'work', files: ['a.txt', 'b.txt'] })).status).toBe(200);
		expect(readCl()).toEqual({ work: ['a.txt', 'b.txt'] });
		expect((await server.request('POST', '/api/changelist/add', { repo: repo.root, name: 'other', files: ['b.txt'] })).status).toBe(200);
		expect(readCl()).toEqual({ work: ['a.txt'], other: ['b.txt'] });
		expect((await server.request('POST', '/api/changelist/remove', { repo: repo.root, name: 'other', files: ['b.txt'] })).status).toBe(200);
		expect(readCl()).toEqual({ work: ['a.txt'] });
		const snapshot = await server.request<ChangelistSnapshot>('GET', `/api/snapshot?${repoQuery(repo)}`);
		expect(snapshot.body.unassigned.sort()).toEqual(['b.txt', 'c.txt']);
		expect((await server.request('POST', '/api/changelist/delete', { repo: repo.root, name: 'work' })).status).toBe(200);
		expect(readCl()).toEqual({});

		fs.writeFileSync(clFile, JSON.stringify({
			work: ['a.txt', 'ghost.txt'],
			other: ['ghost2.txt'],
		}));
		const prunedAll = await server.request<{ removed: Record<string, string[]> }>('POST', '/api/changelist/prune', { repo: repo.root });
		expect(prunedAll.status).toBe(200);
		expect(prunedAll.body.removed).toEqual({ work: ['ghost.txt'], other: ['ghost2.txt'] });
		expect(readCl()).toEqual({ work: ['a.txt'] });

		fs.writeFileSync(clFile, JSON.stringify({ work: ['a.txt', 'ghost.txt'] }));
		const prunedOne = await server.request<{ removed: Record<string, string[]> }>('POST', '/api/changelist/prune', {
			repo: repo.root,
			name: 'work',
		});
		expect(prunedOne.body.removed).toEqual({ work: ['ghost.txt'] });
		expect(readCl()).toEqual({ work: ['a.txt'] });

		const beforeInvalid = fs.readFileSync(clFile, 'utf-8');
		expect((await server.request('POST', '/api/changelist/add', { repo: repo.root, name: 'x', files: ['../outside.txt'] })).status).toBe(400);
		expect((await server.request('POST', '/api/changelist/add', { repo: repo.root, name: 'x', files: ['/etc/passwd'] })).status).toBe(400);
		expect((await server.request('POST', '/api/changelist/add', { repo: repo.root, name: 'bad name', files: ['a.txt'] })).status).toBe(400);
		expect((await server.request('POST', '/api/changelist/remove', { repo: repo.root, name: 'work', files: ['../b.txt'] })).status).toBe(400);
		expect(fs.readFileSync(clFile, 'utf-8')).toBe(beforeInvalid);
		expect((await server.request('POST', '/api/changelist/add', { repo: path.dirname(repo.root), name: 'x', files: ['a.txt'] })).status).toBe(403);
	});
});

describe('revert and staging operations', () => {
	it('reverts tracked files and deletes files absent from HEAD', async () => {
		const { repo, server } = await setupRepo({ 'a.txt': 'base\n' });
		repo.write('a.txt', 'changed\n');
		repo.write('new.txt', 'new\n');
		const response = await server.request<{ reverted: string[]; deleted: string[] }>('POST', '/api/changelist/revert', {
			repo: repo.root,
			files: ['a.txt', 'new.txt'],
		});
		expect(response.status).toBe(200);
		expect(response.body).toEqual({ reverted: ['a.txt'], deleted: ['new.txt'] });
		expect(repo.read('a.txt')).toBe('base\n');
		expect(repo.exists('new.txt')).toBe(false);
	});

	it('stages, unstages, unstages all and commits with fingerprint protection', async () => {
		const { repo, server } = await setupRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
		repo.write('a.txt', 'a2\n');
		repo.write('b.txt', 'b2\n');
		const snapshot = async (): Promise<ChangelistSnapshot> =>
			(await server.request<ChangelistSnapshot>('GET', `/api/snapshot?${repoQuery(repo)}`)).body;

		expect((await server.request<{ staged: string[] }>('POST', '/api/stage', { repo: repo.root, files: ['a.txt'] })).body)
			.toEqual({ staged: ['a.txt'] });
		const beforeCommit = await snapshot();
		expect(beforeCommit.stagedSnapshot.hasStaged).toBe(true);
		const headBefore = repo.git('rev-parse', 'HEAD').trim();
		const mismatch = await server.request<{ code: string; details: { fingerprint: string } }>('POST', '/api/commit', {
			repo: repo.root,
			message: 'feat: test',
			fingerprint: 'stale-fingerprint',
		});
		expect(mismatch.status).toBe(409);
		expect(mismatch.body.code).toBe('FINGERPRINT_MISMATCH');
		expect(mismatch.body.details.fingerprint).toBe(beforeCommit.stagedSnapshot.fingerprint);
		expect((await server.request('POST', '/api/commit', { repo: repo.root, message: '' })).status).toBe(400);
		expect(repo.git('rev-parse', 'HEAD').trim()).toBe(headBefore);

		const committed = await server.request('POST', '/api/commit', {
			repo: repo.root,
			message: 'feat: test',
			fingerprint: beforeCommit.stagedSnapshot.fingerprint,
		});
		expect(committed.status).toBe(200);
		expect(repo.git('log', '-1', '--pretty=%s').trim()).toBe('feat: test');
		expect(repo.git('status', '--porcelain')).toBe(' M b.txt\n');
		expect((await snapshot()).stagedSnapshot.hasStaged).toBe(false);

		expect((await server.request<{ staged: string[] }>('POST', '/api/stage', { repo: repo.root, files: ['b.txt'] })).body)
			.toEqual({ staged: ['b.txt'] });
		expect((await server.request<{ unstaged: string[] }>('POST', '/api/unstage', { repo: repo.root, files: ['b.txt'] })).body)
			.toEqual({ unstaged: ['b.txt'] });
		expect((await snapshot()).stagedSnapshot.hasStaged).toBe(false);
		expect((await server.request('POST', '/api/stage', { repo: repo.root, files: ['b.txt'] })).status).toBe(200);
		expect((await server.request('POST', '/api/unstage-all', { repo: repo.root })).status).toBe(200);
		expect((await snapshot()).stagedSnapshot.hasStaged).toBe(false);
		expect(repo.git('status', '--porcelain')).toBe(' M b.txt\n');

		const nothing = await server.request<{ code: string }>('POST', '/api/commit', { repo: repo.root, message: 'empty' });
		expect(nothing.status).toBe(400);
		expect(nothing.body.code).toBe('NOTHING_STAGED');
		expect((await server.request('POST', '/api/stage', { repo: repo.root, files: ['../x.txt'] })).status).toBe(400);
	});
});

describe('push operations', () => {
	it('publishes a new branch and pushes subsequent ahead commits to the configured remote', async () => {
		const { repo, server } = await setupRepo({ 'a.txt': 'v1\n' });
		const snapshot = async (): Promise<ChangelistSnapshot> =>
			(await server.request<ChangelistSnapshot>('GET', `/api/snapshot?${repoQuery(repo)}`)).body;

		// No remote configured yet.
		expect((await snapshot()).repo).toMatchObject({ upstream: null, ahead: 0, behind: 0, defaultRemote: null });
		const noRemote = await server.request<{ code: string }>('POST', '/api/push', { repo: repo.root });
		expect(noRemote.status).toBe(400);
		expect(noRemote.body.code).toBe('NO_REMOTE');

		// Add a local bare remote as origin.
		const bareDir = path.join(path.dirname(repo.root), 'remote.git');
		fs.mkdirSync(bareDir, { recursive: true });
		repo.git('init', '--bare', bareDir);
		repo.git('remote', 'add', 'origin', bareDir);

		expect((await snapshot()).repo).toMatchObject({ upstream: null, ahead: 0, behind: 0, defaultRemote: 'origin' });

		const published = await server.request<{ ok: true; branch: string; upstream: string; published: boolean }>('POST', '/api/push', {
			repo: repo.root,
		});
		expect(published.status).toBe(200);
		expect(published.body).toEqual({ ok: true, branch: 'main', upstream: 'origin/main', published: true });
		expect((await snapshot()).repo).toMatchObject({ upstream: 'origin/main', ahead: 0, behind: 0, defaultRemote: null });

		// Create a local commit and verify ahead count, then push.
		repo.write('a.txt', 'v2\n');
		commitAll(repo, 'second');
		expect((await snapshot()).repo).toMatchObject({ upstream: 'origin/main', ahead: 1, behind: 0 });

		const pushed = await server.request<{ ok: true; branch: string; upstream: string; published: boolean }>('POST', '/api/push', {
			repo: repo.root,
		});
		expect(pushed.status).toBe(200);
		expect(pushed.body).toEqual({ ok: true, branch: 'main', upstream: 'origin/main', published: false });
		expect((await snapshot()).repo).toMatchObject({ upstream: 'origin/main', ahead: 0, behind: 0 });

		// Detached HEAD cannot push.
		repo.git('checkout', '--detach', 'HEAD');
		const detached = await server.request<{ code: string }>('POST', '/api/push', { repo: repo.root });
		expect(detached.status).toBe(409);
		expect(detached.body.code).toBe('DETACHED_HEAD');
	});
});
