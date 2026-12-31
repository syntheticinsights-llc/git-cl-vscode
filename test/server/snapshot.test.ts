import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChangelistStore } from '../../src/core/changelists/changelistStore';
import { ConfigStore, DEFAULT_COMMIT_MESSAGE_COMMAND, DEFAULT_EDITOR_URL_TEMPLATE } from '../../src/server/config';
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

async function trackedServer(options: Parameters<typeof startTestServer>[0]): Promise<TestServer> {
	const server = await startTestServer(options);
	servers.push(server);
	return server;
}

describe('git-cl web server config and repositories', () => {
	it('uses the default editor template, env scan roots, and persists settings', async () => {
		const tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-cl-web-config-')));
		roots.push(tempDir);
		const missingPath = path.join(tempDir, 'missing', 'config.json');
		expect(new ConfigStore(missingPath, {}).read()).toEqual({
			editorUrlTemplate: DEFAULT_EDITOR_URL_TEMPLATE,
			scanRoots: ['~/Dev/GitHub'],
			favorites: [],
			openInCurrentWindow: true,
			commitMessageCommand: DEFAULT_COMMIT_MESSAGE_COMMAND,
		});
		expect(new ConfigStore(missingPath, {}).read().commitMessageCommand).toBe('opencode run --archived');
		expect(new ConfigStore(missingPath, { GIT_CL_SCAN_ROOTS: ' /one , /two ' }).read().scanRoots).toEqual(['/one', '/two']);
		expect(new ConfigStore(missingPath, { GIT_CL_COMMIT_MESSAGE_COMMAND: 'env-gen --msg-only' }).read().commitMessageCommand)
			.toBe('env-gen --msg-only');

		const scanRoot = createScanRoot();
		roots.push(scanRoot);
		const alpha = initRepo(path.join(scanRoot, 'alpha'));
		alpha.write('a.txt', 'base\n');
		commitAll(alpha, 'initial');
		const beta = initRepo(path.join(scanRoot, 'beta'));
		beta.write('b.txt', 'base\n');
		commitAll(beta, 'initial');
		beta.write('b.txt', 'changed\n');
		const store = new ChangelistStore(beta.root, path.join(beta.root, '.git'));
		store.load();
		store.addFiles('active', ['b.txt']);
		store.save();
		fs.mkdirSync(path.join(scanRoot, 'not-a-repo'));
		const outside = initRepo(path.join(tempDir, 'outside-repo'));
		outside.write('x.txt', 'x\n');
		commitAll(outside, 'initial');

		const server = await trackedServer({
			scanRoots: [scanRoot],
			panelHtml: '<!doctype html><body>panel-marker</body>',
		});
		const settings = await server.request<{ editorUrlTemplate: string; scanRoots: string[]; favorites: string[]; openInCurrentWindow: boolean; commitMessageCommand: string }>('GET', '/api/settings');
		expect(settings.status).toBe(200);
		expect(settings.body).toEqual({
			editorUrlTemplate: DEFAULT_EDITOR_URL_TEMPLATE,
			scanRoots: [scanRoot],
			favorites: [],
			openInCurrentWindow: true,
			commitMessageCommand: DEFAULT_COMMIT_MESSAGE_COMMAND,
		});

		const repos = await server.request<Array<Record<string, unknown>>>('GET', '/api/repos');
		expect(repos.status).toBe(200);
		expect(repos.body.map(repo => repo.name)).toEqual(['alpha', 'beta']);
		expect(repos.body[1]).toMatchObject({
			root: beta.root,
			name: 'beta',
			branch: 'main',
			favorite: false,
			changelistCount: 1,
			changedCount: 1,
		});
		expect(repos.body[0]).toMatchObject({ name: 'alpha', branch: 'main', changelistCount: 0, changedCount: 0 });

		const favorite = await server.request<{ favorites: string[] }>('POST', '/api/repos/favorite', { repo: beta.root, favorite: true });
		expect(favorite.status).toBe(200);
		expect(favorite.body.favorites).toEqual([beta.root]);
		const reposAfterFavorite = await server.request<Array<Record<string, unknown>>>('GET', '/api/repos');
		expect(reposAfterFavorite.body.map(repo => repo.name)).toEqual(['beta', 'alpha']);
		expect(reposAfterFavorite.body[0].favorite).toBe(true);
		const unfavorite = await server.request<{ favorites: string[] }>('POST', '/api/repos/favorite', { repo: beta.root, favorite: false });
		expect(unfavorite.body.favorites).toEqual([]);
		const outsideFavorite = await server.request('POST', '/api/repos/favorite', { repo: outside.root, favorite: true });
		expect(outsideFavorite.status).toBe(403);

		const updated = await server.request<{ editorUrlTemplate: string; scanRoots: string[]; openInCurrentWindow: boolean; commitMessageCommand: string }>('POST', '/api/settings', {
			editorUrlTemplate: 'vscode://file/{path}:{line}',
			scanRoots: [scanRoot],
			openInCurrentWindow: false,
			commitMessageCommand: ' custom-gen --msg-only ',
		});
		expect(updated.status).toBe(200);
		expect(updated.body.editorUrlTemplate).toBe('vscode://file/{path}:{line}');
		expect(updated.body.openInCurrentWindow).toBe(false);
		expect(updated.body.commitMessageCommand).toBe('custom-gen --msg-only');
		const stored = JSON.parse(fs.readFileSync(server.configPath, 'utf-8'));
		expect(stored.editorUrlTemplate).toBe('vscode://file/{path}:{line}');
		expect(stored.scanRoots).toEqual([scanRoot]);
		expect(stored.openInCurrentWindow).toBe(false);
		expect(stored.commitMessageCommand).toBe('custom-gen --msg-only');
		expect(new ConfigStore(server.configPath, { GIT_CL_COMMIT_MESSAGE_COMMAND: 'env-gen' }).read().commitMessageCommand)
			.toBe('custom-gen --msg-only');
		expect((await server.request('POST', '/api/settings', { openInCurrentWindow: 'no' })).status).toBe(400);
		expect((await server.request('POST', '/api/settings', { editorUrlTemplate: '' })).status).toBe(400);
		expect((await server.request('POST', '/api/settings', { scanRoots: [] })).status).toBe(400);
		expect((await server.request('POST', '/api/settings', { commitMessageCommand: '   ' })).status).toBe(400);
		expect((await server.request('POST', '/api/settings', { commitMessageCommand: 42 })).status).toBe(400);

		const panel = await server.getText('/');
		expect(panel.status).toBe(200);
		expect(panel.body).toContain('panel-marker');
		fs.rmSync(server.panelFile);
		const missingPanel = await server.getText('/');
		expect(missingPanel.status).toBe(200);
		expect(missingPanel.body).toContain('dist/panel.html');
		expect(missingPanel.body).toContain('尚未构建');
		expect((await server.request('GET', '/api/unknown')).status).toBe(404);
		expect((await server.request('POST', '/api/settings')).status).toBe(400);
	});

	it('rejects repositories outside scan roots and favorites', async () => {
		const scanRoot = createScanRoot();
		const otherRoot = createScanRoot();
		roots.push(scanRoot, otherRoot);
		const allowed = initRepo(path.join(scanRoot, 'allowed'));
		allowed.write('a.txt', 'base\n');
		commitAll(allowed, 'initial');
		const blocked = initRepo(path.join(otherRoot, 'blocked'));
		blocked.write('a.txt', 'base\n');
		commitAll(blocked, 'initial');
		const server = await trackedServer({ scanRoots: [scanRoot] });

		expect((await server.request('GET', `/api/snapshot?${repoQuery(blocked)}`)).status).toBe(403);
		expect((await server.request('GET', `/api/snapshot?${repoQuery(path.join(scanRoot, 'missing'))}`)).status).toBe(400);
		expect((await server.request('GET', '/api/snapshot')).status).toBe(400);
		expect((await server.request('GET', `/api/snapshot?${repoQuery(path.join(scanRoot, '..'))}`)).status).toBe(403);
	});
});

describe('snapshot assembly', () => {
	it('returns changelists, prefix groups, file stats, import-only flags, changes and staged snapshot', async () => {
		const scanRoot = createScanRoot();
		roots.push(scanRoot);
		const repo = initRepo(path.join(scanRoot, 'demo'));
		repo.write('mod.ts', 'line1\nline2\n');
		repo.write('importOnly.dart', "import 'dart:async';\n\nvoid main() {}\n");
		repo.write('staged.txt', 'old\n');
		repo.write('del.txt', 'gone\n');
		const head = commitAll(repo, 'initial');
		repo.write('mod.ts', 'line1\nline2 changed\nline3\n');
		repo.write('importOnly.dart', "import 'dart:async';\nimport 'dart:io';\n\nvoid main() {}\n");
		repo.write('staged.txt', 'new\n');
		repo.git('add', 'staged.txt');
		repo.remove('del.txt');
		repo.write('new.txt', 'hello\nworld\n');

		const server = await trackedServer({ scanRoots: [scanRoot] });
		for (const [name, files] of [
			['feature-a-one', ['mod.ts', 'staged.txt']],
			['feature-a-two', ['importOnly.dart']],
		] as const) {
			const added = await server.request('POST', '/api/changelist/add', { repo: repo.root, name, files });
			expect(added.status).toBe(200);
		}

		const response = await server.request<ChangelistSnapshot>('GET', `/api/snapshot?${repoQuery(repo)}`);
		expect(response.status).toBe(200);
		const snapshot = response.body;
		expect(snapshot.repo).toEqual({
			root: repo.root,
			name: 'demo',
			branch: 'main',
			head,
			specialState: null,
			upstream: null,
			ahead: 0,
			behind: 0,
			defaultRemote: null,
		});
		expect(snapshot.changelists).toEqual([
			{ name: 'feature-a-one', files: ['mod.ts', 'staged.txt'], stagedCount: 1, unstagedCount: 1 },
			{ name: 'feature-a-two', files: ['importOnly.dart'], stagedCount: 0, unstagedCount: 1 },
		]);
		expect(snapshot.prefixTree).toEqual([{
			type: 'group',
			prefix: 'feature-a',
			children: [
				{ type: 'item', item: 'feature-a-one' },
				{ type: 'item', item: 'feature-a-two' },
			],
		}]);
		expect(snapshot.unassigned.sort()).toEqual(['del.txt', 'new.txt']);
		expect(snapshot.files['mod.ts']).toMatchObject({ code: ' M', importOnly: false });
		expect(snapshot.files['mod.ts'].additions).toBeGreaterThan(0);
		expect(snapshot.files['mod.ts'].deletions).toBeGreaterThan(0);
		expect(snapshot.files['importOnly.dart'].importOnly).toBe(true);
		expect(snapshot.files['staged.txt'].code).toBe('M ');
		expect(snapshot.files['new.txt']).toMatchObject({ code: '??', additions: 2, deletions: 0 });
		expect(snapshot.files['del.txt'].code).toBe(' D');
		expect(snapshot.changes.staged.map(entry => entry.path)).toEqual(['staged.txt']);
		expect(snapshot.changes.unstaged.map(entry => entry.path).sort()).toEqual(['del.txt', 'importOnly.dart', 'mod.ts', 'new.txt']);
		expect(snapshot.stagedSnapshot.hasStaged).toBe(true);
		expect(snapshot.stagedSnapshot.hasConflicts).toBe(false);
		expect(snapshot.stagedSnapshot.files).toEqual(['staged.txt']);
		expect(snapshot.stagedSnapshot.fingerprint).toMatch(/^[0-9a-f]{64}$/);
		expect(snapshot.fileTreeByGroup['feature-a-one'].files).toEqual(['mod.ts', 'staged.txt']);
		expect(snapshot.fileTreeByGroup['feature-a-two'].files).toEqual(['importOnly.dart']);
		expect(snapshot.fileTreeByGroup.__unassigned__.files.sort()).toEqual(['del.txt', 'new.txt']);
		expect(snapshot.archives).toEqual([]);
	});
});
