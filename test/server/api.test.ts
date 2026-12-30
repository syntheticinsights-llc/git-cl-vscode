import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { ApiHost, ApiRequest, dispatchApi, type ApiResponse, type SettingsPatch } from '../../src/server/api';
import type { WebConfig } from '../../src/server/config';
import { RepoValidationError, type RepoSummary } from '../../src/server/repos';

const defaultConfig: WebConfig = {
	editorUrlTemplate: 'vscode://template/{path}:{line}',
	scanRoots: ['/scan'],
	favorites: [],
	openInCurrentWindow: true,
};

function request(
	method: string,
	pathname: string,
	options: { query?: Record<string, string>; body?: unknown } = {}
): ApiRequest {
	return {
		method,
		pathname,
		query: new URLSearchParams(options.query ?? {}),
		body: options.body,
	};
}

function createHost(overrides: Partial<ApiHost> = {}): {
	host: ApiHost;
	readRepo: string;
	repo: RepoSummary;
	updateSettings: ReturnType<typeof vi.fn>;
	setFavorite: ReturnType<typeof vi.fn>;
	openFile: ReturnType<typeof vi.fn>;
} {
	const readRepo = '/workspace/repo-a';
	const repo: RepoSummary = {
		root: readRepo,
		name: 'repo-a',
		favorite: false,
		branch: 'main',
		changelistCount: 2,
		changedCount: 3,
	};
	const updateSettings = vi.fn((patch: SettingsPatch) => ({ ...defaultConfig, ...patch }));
	const setFavorite = vi.fn((target: string, favorite: boolean) => ({
		favorites: favorite ? [target] : [],
	}));
	const openFile = vi.fn(() => ({ opened: true }));
	const host: ApiHost = {
		listRepos: () => [repo],
		resolveRepo: async input => {
			if (input !== readRepo) {
				throw new RepoValidationError(403, `Repository is not allowed: ${String(input)}`);
			}
			return readRepo;
		},
		setFavorite,
		readSettings: () => defaultConfig,
		updateSettings,
		openFile,
		...overrides,
	};
	return { host, readRepo, repo, updateSettings, setFavorite, openFile };
}

describe('dispatchApi host injection', () => {
	it('serves the repo list and settings from the injected host', async () => {
		const { host, repo } = createHost();
		expect(await dispatchApi(request('GET', '/api/repos'), host)).toEqual({ status: 200, body: [repo] });
		expect(await dispatchApi(request('GET', '/api/settings'), host)).toEqual({
			status: 200,
			body: defaultConfig,
		});
	});

	it('validates and forwards the settings patch', async () => {
		const { host, updateSettings } = createHost();
		const response = await dispatchApi(
			request('POST', '/api/settings', { body: { openInCurrentWindow: false, scanRoots: [' /a ', '/b'] } }),
			host
		);
		expect(response.status).toBe(200);
		expect(updateSettings).toHaveBeenCalledWith({ openInCurrentWindow: false, scanRoots: ['/a', '/b'] });
	});

	it('resolves the repo before updating favorites and composes the contract payload', async () => {
		const { host, readRepo, setFavorite } = createHost();
		const response = await dispatchApi(
			request('POST', '/api/repos/favorite', { body: { repo: readRepo, favorite: true } }),
			host
		);
		expect(response).toEqual({
			status: 200,
			body: { ok: true, repo: readRepo, favorite: true, favorites: [readRepo] },
		});
		expect(setFavorite).toHaveBeenCalledWith(readRepo, true);
	});

	it('sanitizes the file and delegates opening to the host', async () => {
		const { host, openFile, readRepo } = createHost();
		const response = await dispatchApi(
			request('POST', '/api/open', { body: { repo: readRepo, file: './src/a.ts', line: 9 } }),
			host
		);
		expect(response).toEqual({ status: 200, body: { ok: true, opened: true } });
		expect(openFile).toHaveBeenCalledWith({ filePath: path.join(readRepo, 'src/a.ts'), line: 9 });
	});

	it('keeps the degradation contract when the host could not open the file', async () => {
		const { host, readRepo } = createHost({
			openFile: () => ({ opened: false }),
		});
		const response = await dispatchApi(
			request('POST', '/api/open', { body: { repo: readRepo, file: 'src/a.ts' } }),
			host
		);
		expect(response).toEqual({
			status: 200,
			body: { ok: true, opened: false, reason: '没有活跃的 VS Code 窗口接受请求' },
		});
	});
});

describe('dispatchApi validation and error mapping', () => {
	it('returns 404 for unknown paths and 405 for unsupported methods', async () => {
		const { host } = createHost();
		expect(await dispatchApi(request('GET', '/api/nope'), host)).toEqual({
			status: 404,
			body: { error: 'Not found: /api/nope' },
		});
		expect(await dispatchApi(request('DELETE', '/api/settings'), host)).toEqual({
			status: 405,
			body: { error: 'Method DELETE is not allowed for /api/settings.' },
		});
	});

	it('requires an object body for POST routes', async () => {
		const { host } = createHost();
		const missing = await dispatchApi(request('POST', '/api/settings'), host);
		expect(missing.status).toBe(400);
		expect(missing.body).toEqual({ error: 'Request body is required.' });
		const arrayBody = await dispatchApi(request('POST', '/api/settings', { body: [] }), host);
		expect(arrayBody.status).toBe(400);
		expect(arrayBody.body).toEqual({ error: 'JSON body must be an object.' });
	});

	it('maps host repo validation failures to API errors without throwing', async () => {
		const { host } = createHost();
		const response = await dispatchApi(request('GET', '/api/snapshot', { query: { repo: '/outside' } }), host);
		expect(response.status).toBe(403);
		expect(response.body).toEqual({ error: 'Repository is not allowed: /outside' });
	});

	it('rejects traversal in file paths and invalid line numbers', async () => {
		const { host, readRepo, openFile } = createHost();
		const traversal = await dispatchApi(
			request('POST', '/api/open', { body: { repo: readRepo, file: '../secret' } }),
			host
		);
		expect(traversal.status).toBe(400);
		const badLine = await dispatchApi(
			request('POST', '/api/open', { body: { repo: readRepo, file: 'a.ts', line: 0 } }),
			host
		);
		expect(badLine).toEqual({ status: 400, body: { error: 'line must be a positive integer.' } });
		expect(openFile).not.toHaveBeenCalled();
	});

	it('maps unexpected host failures to a 500 API error', async () => {
		const { host, readRepo } = createHost({
			setFavorite: () => {
				throw new Error('disk full');
			},
		});
		const failure: ApiResponse = await dispatchApi(
			request('POST', '/api/repos/favorite', { body: { repo: readRepo, favorite: false } }),
			host
		);
		expect(failure).toEqual({ status: 500, body: { error: 'disk full' } });
	});
});
