import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	registerCommand: vi.fn(),
	joinPath: vi.fn(),
	createPanelHost: vi.fn(),
	dispatchApi: vi.fn(),
	clipboardWriteText: vi.fn(async () => undefined),
	getConfiguration: vi.fn(() => ({ get: vi.fn((_key: string, fallback: string) => fallback) })),
	configRead: vi.fn(() => ({
		editorUrlTemplate: '',
		scanRoots: [],
		favorites: [],
		openInCurrentWindow: true,
		commitMessageCommand: 'opencode run --archived',
	})),
}));

vi.mock('../../../src/server/config', async importOriginal => {
	const actual = await importOriginal<typeof import('../../../src/server/config')>();
	return {
		...actual,
		ConfigStore: class {
			read = mocks.configRead;
		},
	};
});

vi.mock('vscode', () => ({
	Uri: { joinPath: mocks.joinPath, file: vi.fn((fsPath: string) => ({ fsPath })) },
	commands: { registerCommand: mocks.registerCommand, executeCommand: vi.fn() },
	env: { clipboard: { writeText: mocks.clipboardWriteText } },
	workspace: { getConfiguration: mocks.getConfiguration },
	Range: class {},
}));

vi.mock('vscode-panel-kit/host', () => ({
	createPanelHost: mocks.createPanelHost,
}));

vi.mock('../../../src/server/api', async importOriginal => {
	const actual = await importOriginal<typeof import('../../../src/server/api')>();
	return { ...actual, dispatchApi: mocks.dispatchApi };
});

import {
	OPEN_DETACHED_WINDOW_COMMAND,
	OPEN_IN_EDITOR_COMMAND,
	registerPanelNavigationCommands,
	WorkbenchPanelHost,
} from '../../../src/extension/webview/workbenchPanelHost';

function createController() {
	return {
		viewId: 'git-cl.workbenchView',
		panelType: 'git-cl.workbenchPanel',
		resolveWebviewView: vi.fn(async () => undefined),
		deserializeWebviewPanel: vi.fn(async () => undefined),
		openInEditor: vi.fn(async () => ({ id: 'editor-panel' })),
		openDetachedWindow: vi.fn(async () => ({ id: 'panel' })),
		broadcastRefresh: vi.fn(),
		broadcastCustom: vi.fn(),
		dispose: vi.fn(),
	};
}

function createWatcher() {
	const listeners: { change: (() => void)[]; repos: (() => void)[] } = { change: [], repos: [] };
	return {
		listeners,
		onDidChange: vi.fn((listener: () => void) => {
			listeners.change.push(listener);
			return { dispose: vi.fn() };
		}),
		onDidChangeRepos: vi.fn((listener: () => void) => {
			listeners.repos.push(listener);
			return { dispose: vi.fn() };
		}),
		getActiveRepoRoot: vi.fn(() => '/repo'),
		getRepos: vi.fn(() => []),
		selectRepository: vi.fn(),
		notifyMutation: vi.fn(async () => undefined),
	};
}

function createFavorites() {
	return {
		onDidChange: vi.fn(() => ({ dispose: vi.fn() })),
		getFavorites: vi.fn(() => []),
		isFavorite: vi.fn(() => false),
		setFavorite: vi.fn(),
	};
}

type HostOptions = {
	viewId: string;
	panelType: string;
	title: string;
	iconPath: unknown;
	panelFile: () => string;
	missingBuildHint: string;
	fetchHandler: (request: { method: string; path: string; body?: string }) => Promise<{
		status: number;
		headers: Record<string, string>;
		body: string;
	}>;
	getInitPayload: () => unknown;
	onCustomMessage: (name: string, payload: unknown) => Promise<void>;
	onError: (message: string) => void;
};

describe('WorkbenchPanelHost', () => {
	let controller: ReturnType<typeof createController>;
	let watcher: ReturnType<typeof createWatcher>;
	let favorites: ReturnType<typeof createFavorites>;
	let channel: { appendLine: ReturnType<typeof vi.fn> };

	beforeEach(() => {
		vi.clearAllMocks();
		controller = createController();
		watcher = createWatcher();
		favorites = createFavorites();
		channel = { appendLine: vi.fn() };
		mocks.createPanelHost.mockReturnValue(controller);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	function createHost(): WorkbenchPanelHost {
		return new WorkbenchPanelHost(
			watcher as never,
			favorites as never,
			{ fsPath: '/ext' } as never,
			channel as never
		);
	}

	function hostOptions(): HostOptions {
		return mocks.createPanelHost.mock.calls[0][0] as HostOptions;
	}

	it('configures the shared panel host for the Changelists view and resource icon', () => {
		createHost();
		const options = hostOptions();
		expect(options.viewId).toBe('git-cl.workbenchView');
		expect(options.panelType).toBe('git-cl.workbenchPanel');
		expect(options.title).toBe('Changelists');
		expect(mocks.joinPath).toHaveBeenCalledWith(
			{ fsPath: '/ext' },
			'resources',
			'changelists.svg'
		);
		expect(options.panelFile()).toBe('/ext/dist/panel.html');
		expect(options.missingBuildHint).toContain('npm run build:panel');
		expect(options.getInitPayload()).toEqual({ activeRepo: '/repo' });
		options.onError('boom');
		expect(channel.appendLine).toHaveBeenCalledWith('boom');
	});

	it('maps panel fetch requests to the API dispatcher and JSON responses', async () => {
		mocks.dispatchApi.mockResolvedValue({ status: 200, body: { ok: true } });
		createHost();
		const result = await hostOptions().fetchHandler({
			method: 'get',
			path: '/api/snapshot?repo=%2Frepo',
		});
		expect(mocks.dispatchApi).toHaveBeenCalledWith(
			{
				method: 'GET',
				pathname: '/api/snapshot',
				query: new URLSearchParams({ repo: '/repo' }),
			},
			expect.any(Object)
		);
		expect(result).toEqual({
			status: 200,
			headers: { 'content-type': 'application/json; charset=utf-8' },
			body: '{"ok":true}',
		});
	});

	it('reads commitMessageCommand from the shared config store for panel settings', async () => {
		createHost();
		mocks.dispatchApi.mockImplementation(async (_request: unknown, host: { readSettings: () => unknown }) => ({
			status: 200,
			body: await host.readSettings(),
		}));
		const result = await hostOptions().fetchHandler({ method: 'GET', path: '/api/settings' });
		expect(result.status).toBe(200);
		expect(JSON.parse(result.body)).toMatchObject({ commitMessageCommand: 'opencode run --archived' });
		expect(mocks.configRead).toHaveBeenCalled();
	});

	it('parses JSON bodies and rejects malformed requests', async () => {
		createHost();
		const fetchHandler = hostOptions().fetchHandler;
		expect((await fetchHandler({ method: '', path: '/api/repos' })).status).toBe(400);
		expect((await fetchHandler({ method: 'GET', path: 'http://[' })).status).toBe(400);
		expect(
			(await fetchHandler({ method: 'POST', path: '/api/stage', body: '{bad' })).status
		).toBe(400);
		mocks.dispatchApi.mockRejectedValue(new Error('boom'));
		const failed = await fetchHandler({ method: 'GET', path: '/api/repos' });
		expect(failed.status).toBe(500);
		expect(JSON.parse(failed.body)).toEqual({ error: 'boom' });
	});

	it('broadcasts a debounced refresh to all panel targets on watcher changes', () => {
		vi.useFakeTimers();
		createHost();
		for (const listener of watcher.listeners.change) listener();
		for (const listener of watcher.listeners.repos) listener();
		vi.advanceTimersByTime(199);
		expect(controller.broadcastRefresh).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(controller.broadcastRefresh).toHaveBeenCalledTimes(1);
	});

	it('exposes the panel type and delegates restored panel deserialization', async () => {
		const host = createHost();
		expect(host.panelType).toBe('git-cl.workbenchPanel');
		const panel = { id: 'restored' } as never;
		await host.deserializeWebviewPanel(panel, { restored: true });
		expect(controller.deserializeWebviewPanel).toHaveBeenCalledWith(panel, { restored: true });
	});

	it('delegates editor and detached window opening and registers both commands', async () => {
		const host = createHost();
		await expect(host.openInEditor()).resolves.toEqual({ id: 'editor-panel' });
		await expect(host.openDetachedWindow()).resolves.toEqual({ id: 'panel' });
		expect(controller.openInEditor).toHaveBeenCalledTimes(1);
		expect(controller.openDetachedWindow).toHaveBeenCalledTimes(1);
		mocks.registerCommand.mockImplementation((_id: string, callback: () => unknown) => {
			return { callback };
		});
		const disposables = registerPanelNavigationCommands(host);
		expect(disposables).toHaveLength(2);
		expect(mocks.registerCommand).toHaveBeenCalledWith(
			OPEN_IN_EDITOR_COMMAND,
			expect.any(Function)
		);
		expect(mocks.registerCommand).toHaveBeenCalledWith(
			OPEN_DETACHED_WINDOW_COMMAND,
			expect.any(Function)
		);
		const callbacks = mocks.registerCommand.mock.calls as unknown as [string, () => unknown][];
		await callbacks[0]![1]();
		await callbacks[1]![1]();
		expect(controller.openInEditor).toHaveBeenCalledTimes(2);
		expect(controller.openDetachedWindow).toHaveBeenCalledTimes(2);
	});

	it('routes copy-text custom messages to vscode.env.clipboard', async () => {
		createHost();
		await hostOptions().onCustomMessage('copy-text', { text: 'feature-task-1' });
		expect(mocks.clipboardWriteText).toHaveBeenCalledWith('feature-task-1');
	});

	it('disposes the panel host and pending refresh timer', () => {
		vi.useFakeTimers();
		const host = createHost();
		for (const listener of watcher.listeners.change) listener();
		host.dispose();
		expect(controller.dispose).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(500);
		expect(controller.broadcastRefresh).not.toHaveBeenCalled();
	});
});
