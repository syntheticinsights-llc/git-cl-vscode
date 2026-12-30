import * as fs from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import type { EditorOpenRequest } from '../../src/server/editor';
import { commitAll } from '../helpers/gitRepo';
import { createScanRoot, initRepo, startTestServer, TestServer } from './helpers';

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

async function setup(openResult: { opened: boolean; reason?: string } = { opened: true }): Promise<{
	repoRoot: string;
	requests: EditorOpenRequest[];
	server: TestServer;
}> {
	const scanRoot = createScanRoot();
	roots.push(scanRoot);
	const repo = initRepo(path.join(scanRoot, 'work'));
	repo.write('dir/a.txt', 'a\n');
	commitAll(repo, 'initial');
	const requests: EditorOpenRequest[] = [];
	const server = await startTestServer({
		scanRoots: [scanRoot],
		editorOpener: async request => {
			requests.push(request);
			return openResult;
		},
	});
	servers.push(server);
	return { repoRoot: repo.root, requests, server };
}

describe('POST /api/open', () => {
	it('opens a sanitized repo file with a defaulted or explicit line', async () => {
		const { repoRoot, requests, server } = await setup();
		const defaulted = await server.request<{ ok: boolean; opened: boolean }>('POST', '/api/open', {
			repo: repoRoot,
			file: 'dir/a.txt',
		});
		expect(defaulted.status).toBe(200);
		expect(defaulted.body).toEqual({ ok: true, opened: true });
		const explicit = await server.request('POST', '/api/open', { repo: repoRoot, file: './dir/a.txt', line: 7 });
		expect(explicit.status).toBe(200);
		expect(requests).toEqual([
			{ filePath: path.join(repoRoot, 'dir', 'a.txt'), line: 1 },
			{ filePath: path.join(repoRoot, 'dir', 'a.txt'), line: 7 },
		]);
	});

	it('returns a degradation contract when no window accepts the request', async () => {
		const { repoRoot, server } = await setup({ opened: false, reason: '没有活跃的 VS Code 窗口接受请求' });
		const response = await server.request<{ ok: boolean; opened: boolean; reason: string }>('POST', '/api/open', {
			repo: repoRoot,
			file: 'dir/a.txt',
		});
		expect(response.status).toBe(200);
		expect(response.body).toEqual({ ok: true, opened: false, reason: '没有活跃的 VS Code 窗口接受请求' });
	});

	it('rejects unsafe paths, bad lines, and unknown repos before invoking the editor', async () => {
		const { repoRoot, requests, server } = await setup();
		const cases: Array<Record<string, unknown>> = [
			{ repo: repoRoot, file: '../outside.txt' },
			{ repo: repoRoot, file: '/etc/passwd' },
			{ repo: repoRoot, file: '' },
			{ repo: repoRoot, file: 'dir/a.txt', line: 0 },
			{ repo: repoRoot, file: 'dir/a.txt', line: -3 },
			{ repo: repoRoot, file: 'dir/a.txt', line: 1.5 },
			{ repo: repoRoot, file: 'dir/a.txt', line: '2' },
		];
		for (const body of cases) {
			const response = await server.request('POST', '/api/open', body);
			expect(response.status).toBe(400);
		}
		expect((await server.request('POST', '/api/open', { repo: `${repoRoot}/missing`, file: 'dir/a.txt' })).status).toBe(400);
		expect((await server.request('POST', '/api/open', { file: 'dir/a.txt' })).status).toBe(400);
		expect(requests).toEqual([]);
	});
});
