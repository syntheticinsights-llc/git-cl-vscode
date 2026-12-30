import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

const vscodeMock = vi.hoisted(() => {
	class EventEmitter<T> {
		private readonly listeners: Array<(value: T) => void> = [];
		readonly event = (listener: (value: T) => void) => {
			this.listeners.push(listener);
			return { dispose: () => undefined };
		};
		fire(value: T): void {
			for (const listener of this.listeners) {
				listener(value);
			}
		}
		dispose(): void {
			this.listeners.length = 0;
		}
	}
	return { EventEmitter };
});

vi.mock('vscode', () => ({ EventEmitter: vscodeMock.EventEmitter }));

import { HEAD_SCHEME } from '../../../src/extension/diff/headContentProvider';
import { INDEX_SCHEME } from '../../../src/extension/diff/indexContentProvider';
import { GIT_CL_REF_SCHEME } from '../../../src/extension/diff/refContentProvider';
import {
	REMEMBERED_REPO_KEY,
	RepoWatcher,
	type DisposableLike,
	type FileWatcherLike,
	type ReloadableContentProvider,
	type RepoWatcherEnvironment,
} from '../../../src/extension/workspace/repoWatcher';
import type { RepoRef } from '../../../src/extension/workspace/workspaceRepos';

class FakeWatcher implements FileWatcherLike {
	disposed = false;
	private readonly changeListeners: Array<() => void> = [];

	onDidChange(listener: () => void): DisposableLike {
		this.changeListeners.push(listener);
		return { dispose: () => undefined };
	}

	onDidCreate(): DisposableLike {
		return { dispose: () => undefined };
	}

	onDidDelete(): DisposableLike {
		return { dispose: () => undefined };
	}

	emitChange(): void {
		for (const listener of this.changeListeners) {
			listener();
		}
	}

	dispose(): void {
		this.disposed = true;
	}
}

function repoRef(root: string): RepoRef {
	return {
		root,
		commonDir: path.join(root, '.git'),
		gitDir: path.join(root, '.git'),
		label: path.basename(root),
	};
}

function fakeReloadableProvider(): ReloadableContentProvider & { reloadRepository: ReturnType<typeof vi.fn> } {
	return {
		reloadRepository: vi.fn(),
		onDidChange: () => ({ dispose: () => undefined }),
		provideTextDocumentContent: async () => '',
	} as unknown as ReloadableContentProvider & { reloadRepository: ReturnType<typeof vi.fn> };
}

function fakeArchiveProvider(): vscode.TextDocumentContentProvider {
	return {
		onDidChange: () => ({ dispose: () => undefined }),
		provideTextDocumentContent: async () => '',
	} as unknown as vscode.TextDocumentContentProvider;
}

function createContext(remembered?: string): { context: vscode.ExtensionContext; store: Map<string, unknown> } {
	const store = new Map<string, unknown>();
	if (remembered !== undefined) {
		store.set(REMEMBERED_REPO_KEY, remembered);
	}
	const context = {
		globalState: {
			get: <T>(key: string, defaultValue?: T): T | undefined => (
				store.has(key) ? store.get(key) as T : defaultValue
			),
			update: async (key: string, value: unknown): Promise<void> => {
				store.set(key, value);
			},
		},
	} as unknown as vscode.ExtensionContext;
	return { context, store };
}

function createHarness(initialRepos: RepoRef[], remembered?: string) {
	let detected = initialRepos;
	let headCommit = 'head-1';
	let indexStamp = 'index-1';
	const head = fakeReloadableProvider();
	const index = fakeReloadableProvider();
	const archive = fakeArchiveProvider();
	const registered = new Map<string, unknown>();
	const watchers: Array<{ baseDir: string; pattern: string; watcher: FakeWatcher }> = [];
	const nudgeBuiltinGit = vi.fn();
	let repoChangeListener: (() => void) | undefined;
	let saveListener: ((fsPath: string) => void) | undefined;
	const { context, store } = createContext(remembered);
	const env: RepoWatcherEnvironment = {
		detectRepos: async () => detected,
		onDidChangeRepos: listener => {
			repoChangeListener = listener;
			return { dispose: () => undefined };
		},
		createFileSystemWatcher: (baseDir, pattern) => {
			const watcher = new FakeWatcher();
			watchers.push({ baseDir, pattern, watcher });
			return watcher;
		},
		registerContentProvider: (scheme, provider) => {
			registered.set(scheme, provider);
			return { dispose: () => undefined };
		},
		onDidSaveTextDocument: listener => {
			saveListener = listener;
			return { dispose: () => undefined };
		},
		getHeadCommit: async () => headCommit,
		readIndexStamp: () => indexStamp,
		getGitRoot: async () => {
			throw new Error('not a repository');
		},
		firstWorkspaceFolderPath: () => undefined,
		createProviders: () => ({ head, index, archive }),
		nudgeBuiltinGit,
		debounceMs: 0,
		syncDebounceMs: 0,
	};
	const watcher = new RepoWatcher(context, undefined, env);
	const changes: Array<string | undefined> = [];
	watcher.onDidChange(root => changes.push(root));
	return {
		watcher,
		head,
		index,
		archive,
		registered,
		watchers,
		nudgeBuiltinGit,
		changes,
		store,
		setDetected: (repos: RepoRef[]): void => { detected = repos; },
		setHead: (value: string): void => { headCommit = value; },
		setIndex: (value: string): void => { indexStamp = value; },
		triggerRepoChange: (): void => { repoChangeListener?.(); },
		emitSave: (fsPath: string): void => { saveListener?.(fsPath); },
		findWatcher: (baseDir: string, pattern: string): FakeWatcher | undefined =>
			watchers.find(item => item.baseDir === baseDir && item.pattern === pattern)?.watcher,
	};
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
	const startedAt = Date.now();
	while (!predicate()) {
		if (Date.now() - startedAt > timeoutMs) {
			throw new Error('Timed out waiting for condition');
		}
		await new Promise(resolve => setTimeout(resolve, 1));
	}
}

describe('RepoWatcher', () => {
	it('registers the three content providers, watches each repo, and restores the remembered active repo', async () => {
		const alpha = repoRef('/work/alpha');
		const beta = repoRef('/work/beta');
		const harness = createHarness([alpha, beta], beta.root);

		await harness.watcher.start();

		expect(harness.registered.get(HEAD_SCHEME)).toBe(harness.head);
		expect(harness.registered.get(INDEX_SCHEME)).toBe(harness.index);
		expect(harness.registered.get(GIT_CL_REF_SCHEME)).toBe(harness.archive);
		expect(harness.watcher.getActiveRepoRoot()).toBe(beta.root);
		for (const repo of [alpha, beta]) {
			expect(harness.findWatcher(repo.commonDir, 'cl.json')).toBeDefined();
			expect(harness.findWatcher(repo.commonDir, 'packed-refs')).toBeDefined();
			expect(harness.findWatcher(repo.commonDir, 'refs/**')).toBeDefined();
			expect(harness.findWatcher(repo.gitDir, 'HEAD')).toBeDefined();
			expect(harness.findWatcher(repo.gitDir, 'index')).toBeDefined();
			expect(harness.findWatcher(repo.gitDir, 'logs/HEAD')).toBeDefined();
			expect(harness.findWatcher(repo.root, '**')).toBeDefined();
		}

		harness.watcher.selectRepository(alpha.root);
		expect(harness.watcher.getActiveRepoRoot()).toBe(alpha.root);
		expect(harness.store.get(REMEMBERED_REPO_KEY)).toBe(alpha.root);
		expect(harness.changes[harness.changes.length - 1]).toBe(alpha.root);
	});

	it('falls back to the first repository when the remembered one is gone', async () => {
		const alpha = repoRef('/work/alpha');
		const beta = repoRef('/work/beta');
		const harness = createHarness([alpha, beta], '/work/missing');

		await harness.watcher.start();

		expect(harness.watcher.getActiveRepoRoot()).toBe(alpha.root);
	});

	it('reloads HEAD and index providers independently when their files change', async () => {
		const repo = repoRef('/work/repo');
		const harness = createHarness([repo]);
		await harness.watcher.start();
		const headWatcher = harness.findWatcher(repo.gitDir, 'HEAD');
		const indexWatcher = harness.findWatcher(repo.gitDir, 'index');
		const treeWatcher = harness.findWatcher(repo.root, '**');
		if (!headWatcher || !indexWatcher || !treeWatcher) {
			throw new Error('Missing watcher');
		}

		harness.setHead('head-2');
		headWatcher.emitChange();
		await waitFor(() => harness.head.reloadRepository.mock.calls.length === 1);
		expect(harness.head.reloadRepository).toHaveBeenCalledWith(repo.root);
		expect(harness.index.reloadRepository).not.toHaveBeenCalled();
		expect(harness.changes[harness.changes.length - 1]).toBe(repo.root);

		harness.setIndex('index-2');
		indexWatcher.emitChange();
		await waitFor(() => harness.index.reloadRepository.mock.calls.length === 1);
		expect(harness.index.reloadRepository).toHaveBeenCalledWith(repo.root);
		expect(harness.head.reloadRepository).toHaveBeenCalledTimes(1);

		const changesBefore = harness.changes.length;
		treeWatcher.emitChange();
		await waitFor(() => harness.changes.length > changesBefore);
		expect(harness.head.reloadRepository).toHaveBeenCalledTimes(1);
		expect(harness.index.reloadRepository).toHaveBeenCalledTimes(1);
	});

	it('notifyMutation force-reloads both providers, refreshes the panel, and nudges builtin Git', async () => {
		const repo = repoRef('/work/repo');
		const harness = createHarness([repo]);
		await harness.watcher.start();
		harness.setHead('head-2');
		harness.setIndex('index-2');

		await harness.watcher.notifyMutation(repo.root);
		await waitFor(() => harness.nudgeBuiltinGit.mock.calls.length === 1);

		expect(harness.head.reloadRepository).toHaveBeenCalledWith(repo.root);
		expect(harness.index.reloadRepository).toHaveBeenCalledWith(repo.root);
		expect(harness.nudgeBuiltinGit).toHaveBeenCalledWith(repo.root);
		expect(harness.changes[harness.changes.length - 1]).toBe(repo.root);

		const changesBefore = harness.changes.length;
		const treeWatcher = harness.findWatcher(repo.root, '**');
		if (!treeWatcher) {
			throw new Error('Missing tree watcher');
		}
		treeWatcher.emitChange();
		await waitFor(() => harness.changes.length > changesBefore);
		expect(harness.head.reloadRepository).toHaveBeenCalledTimes(1);
		expect(harness.index.reloadRepository).toHaveBeenCalledTimes(1);
	});

	it('re-watches when repositories disappear and falls back to a remaining active repository', async () => {
		const alpha = repoRef('/work/alpha');
		const beta = repoRef('/work/beta');
		const harness = createHarness([alpha, beta], alpha.root);
		await harness.watcher.start();

		harness.setDetected([beta]);
		harness.triggerRepoChange();
		await waitFor(() => harness.watcher.getRepos().length === 1);
		await waitFor(() => harness.watcher.getActiveRepoRoot() === beta.root);

		expect(harness.watcher.getRepos().map(repo => repo.root)).toEqual([beta.root]);
		expect(harness.store.get(REMEMBERED_REPO_KEY)).toBe(beta.root);
		expect(harness.watchers
			.filter(item => item.baseDir === alpha.commonDir || item.baseDir === alpha.gitDir || item.baseDir === alpha.root)
			.every(item => item.watcher.disposed)).toBe(true);
		expect(harness.changes.length).toBeGreaterThan(0);
	});

	it('schedules a probe for saved documents inside a watched repository', async () => {
		const repo = repoRef('/work/repo');
		const harness = createHarness([repo]);
		await harness.watcher.start();
		const changesBefore = harness.changes.length;

		harness.emitSave(path.join(repo.root, 'src', 'a.ts'));
		await waitFor(() => harness.changes.length > changesBefore);
		expect(harness.changes[harness.changes.length - 1]).toBe(repo.root);
	});
});
