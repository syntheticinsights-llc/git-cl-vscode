import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { getGitRoot, getHeadCommit } from '../../core/git/gitUtils';
import { HeadContentProvider, HEAD_SCHEME } from '../diff/headContentProvider';
import { IndexContentProvider, INDEX_SCHEME } from '../diff/indexContentProvider';
import { ArchiveRefContentProvider, GIT_CL_REF_SCHEME } from '../diff/refContentProvider';
import { getBuiltinGitRepository } from './builtinGit';
import { detectRepos, findRepoForPath, onDidChangeRepos, RepoRef } from './workspaceRepos';

export const REMEMBERED_REPO_KEY = 'git-cl.tree.repo';

export interface DisposableLike {
	dispose(): void;
}

export interface FileWatcherLike extends DisposableLike {
	onDidChange(listener: () => void): DisposableLike;
	onDidCreate(listener: () => void): DisposableLike;
	onDidDelete(listener: () => void): DisposableLike;
}

export interface ReloadableContentProvider extends vscode.TextDocumentContentProvider {
	reloadRepository(gitRoot: string): void;
}

export interface RepoWatcherProviders {
	head: ReloadableContentProvider;
	index: ReloadableContentProvider;
	archive: vscode.TextDocumentContentProvider;
}

/** Host seams kept small so the watcher's invalidation logic runs against fakes in unit tests. */
export interface RepoWatcherEnvironment {
	detectRepos?: () => Promise<RepoRef[]>;
	onDidChangeRepos?: (listener: () => void) => DisposableLike;
	createFileSystemWatcher?: (baseDir: string, pattern: string) => FileWatcherLike;
	registerContentProvider?: (scheme: string, provider: vscode.TextDocumentContentProvider) => DisposableLike;
	onDidSaveTextDocument?: (listener: (fsPath: string) => void) => DisposableLike;
	getHeadCommit?: (gitRoot: string) => Promise<string | null>;
	readIndexStamp?: (gitDir: string) => string | undefined;
	getGitRoot?: (folderPath: string) => Promise<string>;
	firstWorkspaceFolderPath?: () => string | undefined;
	createProviders?: () => RepoWatcherProviders;
	nudgeBuiltinGit?: (gitRoot: string) => Promise<void> | void;
	debounceMs?: number;
	syncDebounceMs?: number;
}

interface ResolvedEnvironment {
	detectRepos: () => Promise<RepoRef[]>;
	onDidChangeRepos: (listener: () => void) => DisposableLike;
	createFileSystemWatcher: (baseDir: string, pattern: string) => FileWatcherLike;
	registerContentProvider: (scheme: string, provider: vscode.TextDocumentContentProvider) => DisposableLike;
	onDidSaveTextDocument: (listener: (fsPath: string) => void) => DisposableLike;
	getHeadCommit: (gitRoot: string) => Promise<string | null>;
	readIndexStamp: (gitDir: string) => string | undefined;
	getGitRoot: (folderPath: string) => Promise<string>;
	firstWorkspaceFolderPath: () => string | undefined;
	createProviders: () => RepoWatcherProviders;
	nudgeBuiltinGit: (gitRoot: string) => Promise<void> | void;
	debounceMs: number;
	syncDebounceMs: number;
}

interface WatchedRepo {
	repo: RepoRef;
	watchers: DisposableLike[];
	timer: ReturnType<typeof setTimeout> | undefined;
	queue: Promise<void>;
	initialized: boolean;
	headCommit: string | null | undefined;
	indexStamp: string | undefined;
	disposed: boolean;
}

interface ProbeOptions {
	forceHead: boolean;
	forceIndex: boolean;
	emit: boolean;
}

const DEFAULT_DEBOUNCE_MS = 250;
const DEFAULT_SYNC_DEBOUNCE_MS = 150;

function readIndexStamp(gitDir: string): string | undefined {
	try {
		const stat = fs.statSync(path.join(gitDir, 'index'));
		return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
	} catch {
		return undefined;
	}
}

function resolveEnvironment(environment: RepoWatcherEnvironment | undefined, outputChannel?: vscode.OutputChannel): ResolvedEnvironment {
	const options = environment ?? {};
	return {
		detectRepos: options.detectRepos ?? detectRepos,
		onDidChangeRepos: options.onDidChangeRepos ?? onDidChangeRepos,
		createFileSystemWatcher: options.createFileSystemWatcher ?? ((baseDir, pattern) =>
			vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(baseDir), pattern))),
		registerContentProvider: options.registerContentProvider ?? ((scheme, provider) =>
			vscode.workspace.registerTextDocumentContentProvider(scheme, provider)),
		onDidSaveTextDocument: options.onDidSaveTextDocument ?? (listener =>
			vscode.workspace.onDidSaveTextDocument(document => listener(document.uri.fsPath))),
		getHeadCommit: options.getHeadCommit ?? getHeadCommit,
		readIndexStamp: options.readIndexStamp ?? readIndexStamp,
		getGitRoot: options.getGitRoot ?? getGitRoot,
		firstWorkspaceFolderPath: options.firstWorkspaceFolderPath
			?? (() => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath),
		createProviders: options.createProviders ?? (() => ({
			head: new HeadContentProvider(outputChannel),
			index: new IndexContentProvider(outputChannel),
			archive: new ArchiveRefContentProvider(outputChannel),
		})),
		nudgeBuiltinGit: options.nudgeBuiltinGit ?? (gitRoot => nudgeBuiltinGit(gitRoot, outputChannel)),
		debounceMs: options.debounceMs ?? DEFAULT_DEBOUNCE_MS,
		syncDebounceMs: options.syncDebounceMs ?? DEFAULT_SYNC_DEBOUNCE_MS,
	};
}

async function nudgeBuiltinGit(gitRoot: string, outputChannel?: vscode.OutputChannel): Promise<void> {
	const repository = await getBuiltinGitRepository(gitRoot);
	if (!repository) {
		return;
	}
	try {
		await repository.status();
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		outputChannel?.appendLine(`git-cl: Builtin Git refresh failed for ${gitRoot}: ${message}`);
	}
}

/**
 * Owns the detected workspace repositories, the active repository, and every filesystem watcher.
 * Content providers stay invalidated for open native diffs, and panel refreshes are driven by
 * debounced probes instead of a cached TreeView model.
 */
export class RepoWatcher implements vscode.Disposable {
	private readonly _onDidChange = new vscode.EventEmitter<string | undefined>();
	readonly onDidChange = this._onDidChange.event;
	private readonly _onDidChangeRepos = new vscode.EventEmitter<void>();
	readonly onDidChangeRepos = this._onDidChangeRepos.event;

	private readonly env: ResolvedEnvironment;
	private readonly outputChannel: vscode.OutputChannel | undefined;
	private readonly headContentProvider: ReloadableContentProvider;
	private readonly indexContentProvider: ReloadableContentProvider;
	private readonly subscriptions: DisposableLike[] = [];
	private readonly watches = new Map<string, WatchedRepo>();

	private repos: RepoRef[] = [];
	private reposByRoot = new Map<string, RepoRef>();
	private activeRepoRoot: string | undefined;
	private syncTimer: ReturnType<typeof setTimeout> | undefined;
	private syncing = false;
	private syncAgain = false;
	private disposed = false;

	constructor(
		private readonly context: vscode.ExtensionContext,
		outputChannel?: vscode.OutputChannel,
		environment?: RepoWatcherEnvironment
	) {
		this.outputChannel = outputChannel;
		this.env = resolveEnvironment(environment, outputChannel);
		const providers = this.env.createProviders();
		this.headContentProvider = providers.head;
		this.indexContentProvider = providers.index;
		this.subscriptions.push(
			this.env.registerContentProvider(HEAD_SCHEME, providers.head),
			this.env.registerContentProvider(INDEX_SCHEME, providers.index),
			this.env.registerContentProvider(GIT_CL_REF_SCHEME, providers.archive),
			this.env.onDidChangeRepos(() => this.scheduleSyncRepos()),
			this.env.onDidSaveTextDocument(fsPath => this.handleDocumentSaved(fsPath))
		);
	}

	async start(): Promise<void> {
		await this.syncReposNow(true);
	}

	getRepos(): readonly RepoRef[] {
		return this.repos;
	}

	getActiveRepoRoot(): string | undefined {
		return this.activeRepoRoot;
	}

	selectRepository(repoRoot: string): void {
		if (!this.reposByRoot.has(repoRoot) || this.activeRepoRoot === repoRoot) {
			return;
		}
		this.activeRepoRoot = repoRoot;
		void this.context.globalState.update(REMEMBERED_REPO_KEY, repoRoot);
		this._onDidChange.fire(repoRoot);
	}

	/**
	 * Called after a panel-initiated write succeeds. Forces HEAD and index provider invalidation,
	 * updates the watcher baselines so the imminent filesystem events do not reload twice, and
	 * nudges the builtin Git extension so Source Control reflects the write immediately.
	 */
	notifyMutation(repoRoot: string): Promise<void> {
		const watch = this.watches.get(repoRoot);
		if (!watch || watch.disposed) {
			return Promise.resolve();
		}
		const completed = this.enqueueProbe(watch, { forceHead: true, forceIndex: true, emit: true });
		void completed.then(() => {
			if (!this.disposed && !watch.disposed) {
				void Promise.resolve(this.env.nudgeBuiltinGit(repoRoot)).catch(() => undefined);
			}
		});
		return completed;
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		if (this.syncTimer) {
			clearTimeout(this.syncTimer);
			this.syncTimer = undefined;
		}
		for (const watch of this.watches.values()) {
			this.disposeWatch(watch);
		}
		this.watches.clear();
		for (const subscription of this.subscriptions.splice(0)) {
			subscription.dispose();
		}
		this._onDidChange.dispose();
		this._onDidChangeRepos.dispose();
	}

	private scheduleSyncRepos(): void {
		if (this.disposed) {
			return;
		}
		if (this.syncTimer) {
			clearTimeout(this.syncTimer);
		}
		this.syncTimer = setTimeout(() => {
			this.syncTimer = undefined;
			void this.syncReposNow(false);
		}, this.env.syncDebounceMs);
	}

	private async syncReposNow(initial: boolean): Promise<void> {
		if (this.disposed) {
			return;
		}
		if (this.syncing) {
			this.syncAgain = true;
			return;
		}
		this.syncing = true;
		let nextInitial = initial;
		try {
			for (;;) {
				this.syncAgain = false;
				const detected = await this.env.detectRepos();
				if (this.disposed) {
					return;
				}
				await this.applyDetectedRepos(detected, nextInitial);
				if (!this.syncAgain || this.disposed) {
					return;
				}
				nextInitial = false;
			}
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : String(error);
			this.outputChannel?.appendLine(`git-cl: Repository sync failed: ${message}`);
		} finally {
			this.syncing = false;
		}
	}

	private async applyDetectedRepos(detected: RepoRef[], initial: boolean): Promise<void> {
		const previousRepos = this.repos;
		const nextByRoot = new Map(detected.map(repo => [repo.root, repo] as const));
		for (const [root, watch] of [...this.watches]) {
			const next = nextByRoot.get(root);
			if (!next || next.commonDir !== watch.repo.commonDir || next.gitDir !== watch.repo.gitDir) {
				this.disposeWatch(watch);
				this.watches.delete(root);
			}
		}
		const added: WatchedRepo[] = [];
		for (const repo of detected) {
			const existing = this.watches.get(repo.root);
			if (existing) {
				existing.repo = repo;
			} else {
				added.push(this.addWatch(repo));
			}
		}
		const reposChanged = previousRepos.length !== detected.length
			|| detected.some((repo, index) => {
				const previous = previousRepos[index];
				return !previous
					|| previous.root !== repo.root
					|| previous.commonDir !== repo.commonDir
					|| previous.gitDir !== repo.gitDir
					|| previous.label !== repo.label;
			});
		this.repos = detected;
		this.reposByRoot = nextByRoot;

		await Promise.all(added.map(watch =>
			this.enqueueProbe(watch, { forceHead: false, forceIndex: false, emit: false })));
		if (this.disposed) {
			return;
		}

		const previousActive = this.activeRepoRoot;
		if (initial) {
			const remembered = this.context.globalState.get<string>(REMEMBERED_REPO_KEY);
			const rememberedRepo = remembered ? nextByRoot.get(remembered) : undefined;
			this.activeRepoRoot = rememberedRepo?.root ?? (await this.primaryRepo(detected))?.root;
		} else if (!this.activeRepoRoot || !nextByRoot.has(this.activeRepoRoot)) {
			this.activeRepoRoot = (await this.primaryRepo(detected))?.root;
			if (this.activeRepoRoot) {
				void this.context.globalState.update(REMEMBERED_REPO_KEY, this.activeRepoRoot);
			}
		}
		if (reposChanged) {
			this._onDidChangeRepos.fire();
		}
		const activeChanged = previousActive !== this.activeRepoRoot;
		if (reposChanged || activeChanged) {
			this._onDidChange.fire(activeChanged ? this.activeRepoRoot : undefined);
		}
	}

	private async primaryRepo(repos: readonly RepoRef[]): Promise<RepoRef | undefined> {
		if (repos.length === 0) {
			return undefined;
		}
		const folder = this.env.firstWorkspaceFolderPath();
		if (folder) {
			try {
				const root = await this.env.getGitRoot(folder);
				const match = repos.find(repo => repo.root === root);
				if (match) {
					return match;
				}
			} catch {
				// The first workspace folder is not a repository; fall through to the first detected repo.
			}
		}
		return repos[0];
	}

	private addWatch(repo: RepoRef): WatchedRepo {
		const watch: WatchedRepo = {
			repo,
			watchers: [],
			timer: undefined,
			queue: Promise.resolve(),
			initialized: false,
			headCommit: undefined,
			indexStamp: undefined,
			disposed: false,
		};
		this.watches.set(repo.root, watch);
		const addWatcher = (baseDir: string, pattern: string): void => {
			const watcher = this.env.createFileSystemWatcher(baseDir, pattern);
			const trigger = (): void => this.scheduleProbe(watch);
			watcher.onDidChange(trigger);
			watcher.onDidCreate(trigger);
			watcher.onDidDelete(trigger);
			watch.watchers.push(watcher);
		};
		addWatcher(repo.commonDir, 'cl.json');
		addWatcher(repo.commonDir, 'packed-refs');
		addWatcher(repo.commonDir, 'refs/**');
		addWatcher(repo.gitDir, 'HEAD');
		addWatcher(repo.gitDir, 'index');
		addWatcher(repo.gitDir, 'logs/HEAD');
		addWatcher(repo.root, '**');
		return watch;
	}

	private disposeWatch(watch: WatchedRepo): void {
		watch.disposed = true;
		if (watch.timer) {
			clearTimeout(watch.timer);
			watch.timer = undefined;
		}
		for (const watcher of watch.watchers.splice(0)) {
			watcher.dispose();
		}
	}

	private handleDocumentSaved(fsPath: string): void {
		const repo = findRepoForPath(this.repos, fsPath);
		if (!repo) {
			return;
		}
		const watch = this.watches.get(repo.root);
		if (watch) {
			this.scheduleProbe(watch);
		}
	}

	private scheduleProbe(watch: WatchedRepo): void {
		if (this.disposed || watch.disposed) {
			return;
		}
		if (watch.timer) {
			clearTimeout(watch.timer);
		}
		watch.timer = setTimeout(() => {
			watch.timer = undefined;
			void this.enqueueProbe(watch, { forceHead: false, forceIndex: false, emit: true });
		}, this.env.debounceMs);
	}

	private enqueueProbe(watch: WatchedRepo, options: ProbeOptions): Promise<void> {
		const run = watch.queue.then(() => this.probe(watch, options)).catch((error: unknown) => {
			const message = error instanceof Error ? error.message : String(error);
			this.outputChannel?.appendLine(`git-cl: Watcher probe failed for ${watch.repo.root}: ${message}`);
		});
		watch.queue = run;
		return run;
	}

	private async probe(watch: WatchedRepo, options: ProbeOptions): Promise<void> {
		if (this.disposed || watch.disposed) {
			return;
		}
		const repo = watch.repo;
		const [headCommit, indexStamp] = await Promise.all([
			this.env.getHeadCommit(repo.root).catch(() => null),
			Promise.resolve(this.env.readIndexStamp(repo.gitDir)),
		]);
		if (this.disposed || watch.disposed) {
			return;
		}
		const firstProbe = !watch.initialized;
		const headChanged = !firstProbe && headCommit !== watch.headCommit;
		const indexChanged = !firstProbe && indexStamp !== watch.indexStamp;
		if (options.forceHead || headChanged) {
			this.headContentProvider.reloadRepository(repo.root);
		}
		if (options.forceIndex || indexChanged) {
			this.indexContentProvider.reloadRepository(repo.root);
		}
		watch.headCommit = headCommit;
		watch.indexStamp = indexStamp;
		watch.initialized = true;
		if (options.emit || !firstProbe) {
			this._onDidChange.fire(repo.root);
		}
	}
}
