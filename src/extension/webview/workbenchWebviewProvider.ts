import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { findArchiveEntry } from '../../core/changelists/archiveStore';
import { ApiError, ApiHost, ApiRequest, ApiResponse, dispatchApi, type SettingsPatch } from '../../server/api';
import type { WebConfig } from '../../server/config';
import { summarizeRepos } from '../../server/repos';
import { openArchiveFileDiff } from '../diff/archiveDiff';
import { openChangeDiff } from '../diff/changesDiff';
import { openWorkingTreeDiff } from '../diff/workingTreeDiff';
import { RepoFavorites } from '../workspace/repoFavorites';
import { RepoWatcher } from '../workspace/repoWatcher';
import { resolveKnownRepo } from './hostRepos';
import { handleWebviewMessage, type HostToWebviewMessage, type WebviewHostActions } from './webviewProtocol';
import { buildMissingPanelHtml, buildWebviewHtml, createCspNonce } from './webviewHtml';

const REPO_MUTATION_PATHS: ReadonlySet<string> = new Set([
	'/api/changelist/add',
	'/api/changelist/remove',
	'/api/changelist/delete',
	'/api/changelist/prune',
	'/api/changelist/revert',
	'/api/stage',
	'/api/unstage',
	'/api/unstage-all',
	'/api/commit',
	'/api/archive/create',
	'/api/archive/push',
	'/api/archive/fetch',
	'/api/archive/restore',
	'/api/archive/delete',
]);

const REFRESH_DEBOUNCE_MS = 200;

/**
 * Bottom-panel WebviewView hosting the shared workbench panel. It reuses the same API dispatcher as
 * the HTTP server, routes file clicks to native VS Code diffs, and mirrors workspace changes back.
 */
export class WorkbenchWebviewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
	private view: vscode.WebviewView | undefined;
	private viewListeners: vscode.Disposable[] = [];
	private readonly subscriptions: vscode.Disposable[] = [];
	private refreshTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		private readonly watcher: RepoWatcher,
		private readonly favorites: RepoFavorites,
		private readonly extensionUri: vscode.Uri,
		private readonly outputChannel?: vscode.OutputChannel
	) {
		this.subscriptions.push(
			watcher.onDidChange(() => this.scheduleRefresh()),
			favorites.onDidChange(() => this.scheduleRefresh())
		);
	}

	async resolveWebviewView(view: vscode.WebviewView): Promise<void> {
		this.releaseView();
		this.view = view;
		view.webview.options = { enableScripts: true };
		this.viewListeners.push(
			view.webview.onDidReceiveMessage(message => {
				void handleWebviewMessage(message, this.hostActions());
			}),
			view.onDidDispose(() => this.releaseView())
		);
		const panelFile = path.join(this.extensionUri.fsPath, 'dist', 'panel.html');
		let html: string;
		try {
			const raw = await fs.promises.readFile(panelFile, 'utf-8');
			html = buildWebviewHtml(raw, createCspNonce());
		} catch {
			html = buildMissingPanelHtml(panelFile);
		}
		if (this.view === view) {
			view.webview.html = html;
		}
	}

	dispose(): void {
		if (this.refreshTimer) {
			clearTimeout(this.refreshTimer);
			this.refreshTimer = undefined;
		}
		this.releaseView();
		for (const subscription of this.subscriptions) {
			subscription.dispose();
		}
		this.subscriptions.length = 0;
	}

	private releaseView(): void {
		for (const listener of this.viewListeners) {
			listener.dispose();
		}
		this.viewListeners = [];
		this.view = undefined;
	}

	private scheduleRefresh(): void {
		if (!this.view) {
			return;
		}
		if (this.refreshTimer) {
			clearTimeout(this.refreshTimer);
		}
		this.refreshTimer = setTimeout(() => {
			this.refreshTimer = undefined;
			this.post({ type: 'refresh' });
		}, REFRESH_DEBOUNCE_MS);
	}

	private post(message: HostToWebviewMessage): void {
		const view = this.view;
		if (!view) {
			return;
		}
		void Promise.resolve(view.webview.postMessage(message)).catch(() => undefined);
	}

	private currentSettings(): WebConfig {
		return {
			editorUrlTemplate: '',
			scanRoots: [],
			favorites: this.favorites.getFavorites(),
			openInCurrentWindow: true,
		};
	}

	private createApiHost(): ApiHost {
		return {
			listRepos: () => summarizeRepos(this.watcher.getRepos().map(repo => ({
				root: repo.root,
				name: repo.label || path.basename(repo.root),
				favorite: this.favorites.isFavorite(repo.root),
			}))),
			resolveRepo: async input => resolveKnownRepo(this.watcher.getRepos(), input),
			setFavorite: (repo, favorite) => {
				this.favorites.setFavorite(repo, favorite);
				return { favorites: this.favorites.getFavorites() };
			},
			readSettings: () => this.currentSettings(),
			updateSettings: (_patch: SettingsPatch) => {
				throw new ApiError(400, 'VS Code 面板中不支持修改 Web 设置。');
			},
			openFile: async ({ filePath, line }) => {
				await openFileUri(vscode.Uri.file(filePath), line);
				return { opened: true };
			},
		};
	}

	private async dispatchRequest(request: ApiRequest): Promise<ApiResponse> {
		const response = await dispatchApi(request, this.createApiHost());
		if (response.status >= 200 && response.status < 300) {
			await this.notifyWatcherAfterWrite(request);
		}
		return response;
	}

	/** Invalidates native diffs and refreshes the panel after a successful panel write. */
	private async notifyWatcherAfterWrite(request: ApiRequest): Promise<void> {
		if (request.method.toUpperCase() !== 'POST' || !REPO_MUTATION_PATHS.has(request.pathname)) {
			return;
		}
		const body = request.body;
		if (typeof body !== 'object' || body === null || Array.isArray(body)) {
			return;
		}
		let repoRoot: string;
		try {
			repoRoot = resolveKnownRepo(this.watcher.getRepos(), (body as Record<string, unknown>).repo);
		} catch {
			return;
		}
		try {
			await this.watcher.notifyMutation(repoRoot);
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : String(error);
			this.outputChannel?.appendLine(`git-cl: watcher refresh after panel write failed: ${message}`);
		}
	}

	private hostActions(): WebviewHostActions {
		return {
			postMessage: message => this.post(message),
			dispatch: request => this.dispatchRequest(request),
			getActiveRepoRoot: () => this.watcher.getActiveRepoRoot() ?? null,
			selectRepository: repoRoot => this.watcher.selectRepository(repoRoot),
			resolveRepo: async input => resolveKnownRepo(this.watcher.getRepos(), input),
			openWorkingDiff: async (repo, filePath, renameFrom) => {
				await openWorkingTreeDiff(repo, filePath, renameFrom, { preview: true });
			},
			openChangeDiff: async (repo, entry, area) => {
				await openChangeDiff(repo, entry, area, { preview: true });
			},
			openArchiveDiff: async (repo, archive, archivePath) => {
				const entry = await findArchiveEntry(repo, archive);
				const file = entry?.files.find(item => item.path === archivePath);
				if (!entry || !file) {
					throw new Error(`归档 ${archive} 中找不到文件 ${archivePath}`);
				}
				await openArchiveFileDiff(repo, entry, file, { preview: true });
			},
			openSourceFile: async (repo, filePath, line) => {
				await openFileUri(vscode.Uri.file(path.join(repo, filePath)), line);
			},
			reportError: message => this.outputChannel?.appendLine(message),
		};
	}
}

async function openFileUri(uri: vscode.Uri, line: number): Promise<void> {
	const selection = new vscode.Range(line - 1, 0, line - 1, 0);
	await vscode.commands.executeCommand('vscode.open', uri, { preview: true, selection });
}
