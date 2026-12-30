import { describe, expect, it, vi } from 'vitest';
import type { ChangeEntry } from '../../../src/core/git/changeStatus';
import {
	handleWebviewMessage,
	type HostToWebviewMessage,
	type WebviewHostActions,
} from '../../../src/extension/webview/webviewProtocol';

function createDeps(overrides: Partial<WebviewHostActions> = {}): {
	deps: WebviewHostActions;
	sent: HostToWebviewMessage[];
	dispatch: ReturnType<typeof vi.fn>;
	selectRepository: ReturnType<typeof vi.fn>;
	resolveRepo: ReturnType<typeof vi.fn>;
	openWorkingDiff: ReturnType<typeof vi.fn>;
	openChangeDiff: ReturnType<typeof vi.fn>;
	openArchiveDiff: ReturnType<typeof vi.fn>;
	openSourceFile: ReturnType<typeof vi.fn>;
	reportError: ReturnType<typeof vi.fn>;
} {
	const sent: HostToWebviewMessage[] = [];
	const dispatch = vi.fn(async () => ({ status: 200, body: { ok: true } }));
	const selectRepository = vi.fn();
	const resolveRepo = vi.fn(async (input: string) => input);
	const openWorkingDiff = vi.fn(async () => undefined);
	const openChangeDiff = vi.fn(async () => undefined);
	const openArchiveDiff = vi.fn(async () => undefined);
	const openSourceFile = vi.fn(async () => undefined);
	const reportError = vi.fn();
	const deps: WebviewHostActions = {
		postMessage: message => sent.push(message),
		dispatch,
		getActiveRepoRoot: () => '/repo/active',
		selectRepository,
		resolveRepo,
		openWorkingDiff,
		openChangeDiff,
		openArchiveDiff,
		openSourceFile,
		reportError,
		...overrides,
	};
	return {
		deps,
		sent,
		dispatch: deps.dispatch as ReturnType<typeof vi.fn>,
		selectRepository: deps.selectRepository as ReturnType<typeof vi.fn>,
		resolveRepo: deps.resolveRepo as ReturnType<typeof vi.fn>,
		openWorkingDiff: deps.openWorkingDiff as ReturnType<typeof vi.fn>,
		openChangeDiff: deps.openChangeDiff as ReturnType<typeof vi.fn>,
		openArchiveDiff: deps.openArchiveDiff as ReturnType<typeof vi.fn>,
		openSourceFile: deps.openSourceFile as ReturnType<typeof vi.fn>,
		reportError: deps.reportError as ReturnType<typeof vi.fn>,
	};
}

const entry: ChangeEntry = { path: 'src/a.ts', kind: 'modified', status: 'M' };

describe('handleWebviewMessage host protocol', () => {
	it('answers ready with the host active repository', async () => {
		const { deps, sent } = createDeps();
		await handleWebviewMessage({ type: 'ready' }, deps);
		expect(sent).toEqual([{ type: 'init', activeRepo: '/repo/active' }]);
	});

	it('dispatches api requests and echoes the response with the same id', async () => {
		const { deps, sent, dispatch } = createDeps({
			dispatch: vi.fn(async () => ({ status: 409, body: { error: 'conflict', code: 'CONFLICT' } })),
		});
		await handleWebviewMessage(
			{ type: 'api-request', id: '42', method: 'post', path: '/api/stage?repo=%2Frepo', body: { repo: '/repo' } },
			deps
		);
		expect(dispatch).toHaveBeenCalledWith({
			method: 'POST',
			pathname: '/api/stage',
			query: new URLSearchParams({ repo: '/repo' }),
			body: { repo: '/repo' },
		});
		expect(sent).toEqual([
			{ type: 'api-response', id: '42', status: 409, body: { error: 'conflict', code: 'CONFLICT' } },
		]);
	});

	it('turns a throwing dispatcher into a 500 response', async () => {
		const { deps, sent } = createDeps({
			dispatch: vi.fn(async () => {
				throw new Error('boom');
			}),
		});
		await handleWebviewMessage({ type: 'api-request', id: '7', method: 'GET', path: '/api/repos' }, deps);
		expect(sent).toEqual([{ type: 'api-response', id: '7', status: 500, body: { error: 'boom' } }]);
	});

	it('rejects malformed api requests with 400 when the id is known', async () => {
		const { deps, sent, dispatch } = createDeps();
		await handleWebviewMessage({ type: 'api-request', id: '1', method: 'GET' }, deps);
		await handleWebviewMessage({ type: 'api-request', id: '2', method: 'GET', path: 'http://[' }, deps);
		expect(dispatch).not.toHaveBeenCalled();
		expect(sent).toEqual([
			{ type: 'api-response', id: '1', status: 400, body: { error: 'Invalid API request.' } },
			{ type: 'api-response', id: '2', status: 400, body: { error: 'Invalid request path.' } },
		]);
	});

	it('selects the repository reported by the panel', async () => {
		const { deps, selectRepository } = createDeps();
		await handleWebviewMessage({ type: 'select-repo', repo: '/repo/b' }, deps);
		expect(selectRepository).toHaveBeenCalledWith('/repo/b');
	});

	it('routes working tree diff clicks to the host diff opener', async () => {
		const { deps, openWorkingDiff, resolveRepo } = createDeps({
			resolveRepo: vi.fn(async () => '/canonical/repo'),
		});
		await handleWebviewMessage(
			{ type: 'open-working-diff', repo: '/repo', path: 'src/a.ts', renameFrom: 'src/old.ts' },
			deps
		);
		expect(resolveRepo).toHaveBeenCalledWith('/repo');
		expect(openWorkingDiff).toHaveBeenCalledWith('/canonical/repo', 'src/a.ts', 'src/old.ts');
	});

	it('routes staged and unstaged change diffs with the validated entry', async () => {
		const { deps, openChangeDiff } = createDeps();
		await handleWebviewMessage(
			{ type: 'open-change-diff', repo: '/repo', entry, section: 'staged' },
			deps
		);
		expect(openChangeDiff).toHaveBeenCalledWith('/repo', entry, 'staged');
		await handleWebviewMessage(
			{ type: 'open-change-diff', repo: '/repo', entry: { ...entry, kind: 'bogus' }, section: 'staged' },
			deps
		);
		expect(openChangeDiff).toHaveBeenCalledTimes(1);
	});

	it('routes archive diffs with the archive name and file path', async () => {
		const { deps, openArchiveDiff } = createDeps();
		await handleWebviewMessage(
			{ type: 'open-archive-diff', repo: '/repo', archive: 'task-old', path: 'src/a.ts' },
			deps
		);
		expect(openArchiveDiff).toHaveBeenCalledWith('/repo', 'task-old', 'src/a.ts');
	});

	it('opens source files with a defaulted or explicit line', async () => {
		const { deps, openSourceFile } = createDeps();
		await handleWebviewMessage({ type: 'open-source-file', repo: '/repo', path: 'src/a.ts' }, deps);
		await handleWebviewMessage({ type: 'open-source-file', repo: '/repo', path: 'src/a.ts', line: 12 }, deps);
		await handleWebviewMessage({ type: 'open-source-file', repo: '/repo', path: 'src/a.ts', line: 0 }, deps);
		expect(openSourceFile).toHaveBeenNthCalledWith(1, '/repo', 'src/a.ts', 1);
		expect(openSourceFile).toHaveBeenNthCalledWith(2, '/repo', 'src/a.ts', 12);
		expect(openSourceFile).toHaveBeenCalledTimes(2);
	});

	it('reports resolution failures instead of throwing', async () => {
		const { deps, reportError, openWorkingDiff } = createDeps({
			resolveRepo: vi.fn(async () => {
				throw new Error('Repository is not a workspace repository');
			}),
		});
		await expect(
			handleWebviewMessage({ type: 'open-working-diff', repo: '/unknown', path: 'a.ts' }, deps)
		).resolves.toBeUndefined();
		expect(openWorkingDiff).not.toHaveBeenCalled();
		expect(reportError).toHaveBeenCalledWith(
			expect.stringContaining('Repository is not a workspace repository')
		);
	});

	it('ignores malformed and unknown messages', async () => {
		const { deps, sent, selectRepository, dispatch } = createDeps();
		for (const message of [null, 'text', [], { type: 'unknown' }, { type: 'select-repo', repo: '' }]) {
			await handleWebviewMessage(message, deps);
		}
		expect(sent).toEqual([]);
		expect(selectRepository).not.toHaveBeenCalled();
		expect(dispatch).not.toHaveBeenCalled();
	});
});
