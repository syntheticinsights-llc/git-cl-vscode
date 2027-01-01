import * as path from 'path';
import * as vscode from 'vscode';
import { createPanelHost, type PanelFetchRequest, type PanelFetchResult, type PanelHostController } from 'vscode-panel-kit/host';
import { findArchiveEntry } from '../../core/changelists/archiveStore';
import { DEFAULT_REVIEW_TEMPLATE_FILE, readReviewTemplateFile } from '../../core/changelists/reviewPrompt';
import { ApiError, ApiHost, ApiRequest, ApiResponse, dispatchApi, type SettingsPatch } from '../../server/api';
import { ConfigStore, type WebConfig } from '../../server/config';
import { summarizeRepos } from '../../server/repos';
import { openArchiveFileDiff } from '../diff/archiveDiff';
import { openChangeDiff } from '../diff/changesDiff';
import { openWorkingTreeDiff } from '../diff/workingTreeDiff';
import type { RepoFavorites } from '../workspace/repoFavorites';
import type { RepoWatcher } from '../workspace/repoWatcher';
import { resolveKnownRepo } from './hostRepos';
import { handleHostAction, type WebviewHostActions } from './webviewProtocol';

export const OPEN_IN_EDITOR_COMMAND = 'git-cl.openInEditor';
export const OPEN_DETACHED_WINDOW_COMMAND = 'git-cl.openDetachedWindow';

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
	'/api/push',
	'/api/archive/create',
	'/api/archive/push',
	'/api/archive/fetch',
	'/api/archive/restore',
	'/api/archive/delete',
]);

const REFRESH_DEBOUNCE_MS = 200;

interface PanelNavigationOpener {
	openInEditor(): Promise<unknown>;
	openDetachedWindow(): Promise<unknown>;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function jsonResult(status: number, body: unknown): PanelFetchResult {
	return {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8' },
		body: JSON.stringify(body),
	};
}

/**
 * Hosts the shared workbench panel in the bottom WebviewView and an optional singleton detached
 * window, reusing the same API dispatcher as the HTTP server, routing file clicks to native VS Code
 * diffs, and broadcasting workspace changes to every open target.
 */
export class WorkbenchPanelHost implements vscode.WebviewViewProvider, vscode.Disposable {
	private readonly panelHost: PanelHostController;
	private readonly subscriptions: vscode.Disposable[] = [];
	private refreshTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		private readonly watcher: RepoWatcher,
		private readonly favorites: RepoFavorites,
		private readonly extensionUri: vscode.Uri,
		private readonly outputChannel?: vscode.OutputChannel
	) {
		this.panelHost = createPanelHost({
			viewId: 'git-cl.workbenchView',
			panelType: 'git-cl.workbenchPanel',
			title: 'Changelists',
			iconPath: vscode.Uri.joinPath(extensionUri, 'resources', 'changelists.svg'),
			panelFile: () => path.join(this.extensionUri.fsPath, 'dist', 'panel.html'),
			missingBuildHint: '请在 git-cl-vscode 目录执行 npm run build:panel，然后重新加载窗口。',
			fetchHandler: request => this.handlePanelFetch(request),
			getInitPayload: () => ({ activeRepo: this.watcher.getActiveRepoRoot() ?? null }),
			onCustomMessage: (name, payload) => handleHostAction(name, payload, this.hostActions()),
			onError: message => this.outputChannel?.appendLine(message),
		});
		this.subscriptions.push(
			watcher.onDidChange(() => this.scheduleRefresh()),
			watcher.onDidChangeRepos(() => this.scheduleRefresh()),
			favorites.onDidChange(() => this.scheduleRefresh())
		);
	}

	get viewId(): string {
		return this.panelHost.viewId;
	}

	get panelType(): string {
		return this.panelHost.panelType;
	}

	resolveWebviewView(view: vscode.WebviewView): Promise<void> {
		return this.panelHost.resolveWebviewView(view);
	}

	deserializeWebviewPanel(panel: vscode.WebviewPanel, state: unknown): Promise<void> {
		return this.panelHost.deserializeWebviewPanel(panel, state);
	}

	openInEditor(): Promise<vscode.WebviewPanel> {
		return this.panelHost.openInEditor();
	}

	openDetachedWindow(): Promise<vscode.WebviewPanel> {
		return this.panelHost.openDetachedWindow();
	}

	dispose(): void {
		if (this.refreshTimer) {
			clearTimeout(this.refreshTimer);
			this.refreshTimer = undefined;
		}
		this.panelHost.dispose();
		for (const subscription of this.subscriptions) {
			subscription.dispose();
		}
		this.subscriptions.length = 0;
	}

	private scheduleRefresh(): void {
		if (this.refreshTimer) {
			clearTimeout(this.refreshTimer);
		}
		this.refreshTimer = setTimeout(() => {
			this.refreshTimer = undefined;
			this.panelHost.broadcastRefresh();
		}, REFRESH_DEBOUNCE_MS);
	}

	private async handlePanelFetch(request: PanelFetchRequest): Promise<PanelFetchResult> {
		if (typeof request.method !== 'string' || request.method.trim().length === 0) {
			return jsonResult(400, { error: 'Invalid API request.' });
		}
		let url: URL;
		try {
			url = new URL(request.path, 'http://git-cl.localhost');
		} catch {
			return jsonResult(400, { error: 'Invalid request path.' });
		}
		let body: unknown;
		if (request.body !== undefined && request.body.length > 0) {
			if (request.bodyIsBase64 === true) {
				return jsonResult(400, { error: 'Invalid request body.' });
			}
			try {
				body = JSON.parse(request.body);
			} catch {
				return jsonResult(400, { error: 'Invalid JSON body.' });
			}
		}
		const apiRequest: ApiRequest = {
			method: request.method.toUpperCase(),
			pathname: url.pathname,
			query: url.searchParams,
			...(body !== undefined ? { body } : {}),
		};
		try {
			const response = await dispatchApi(apiRequest, this.createApiHost());
			if (response.status >= 200 && response.status < 300) {
				await this.notifyWatcherAfterWrite(apiRequest);
			}
			return jsonResult(response.status, response.body);
		} catch (error: unknown) {
			return jsonResult(500, { error: errorText(error) });
		}
	}

	private currentSettings(): WebConfig {
		return {
			editorUrlTemplate: '',
			scanRoots: [],
			favorites: this.favorites.getFavorites(),
			openInCurrentWindow: true,
			commitMessageCommand: new ConfigStore().read().commitMessageCommand,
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
			readReviewTemplate: repo => {
				const configured = vscode.workspace
					.getConfiguration('git-cl', vscode.Uri.file(repo))
					.get<string>('review.templateFile', DEFAULT_REVIEW_TEMPLATE_FILE);
				return readReviewTemplateFile(repo, configured || DEFAULT_REVIEW_TEMPLATE_FILE);
			},
		};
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
			this.outputChannel?.appendLine(`git-cl: watcher refresh after panel write failed: ${errorText(error)}`);
		}
	}

	private hostActions(): WebviewHostActions {
		return {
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
			copyText: async text => {
				await vscode.env.clipboard.writeText(text);
			},
			reportError: message => this.outputChannel?.appendLine(message),
		};
	}
}

export function registerPanelNavigationCommands(opener: PanelNavigationOpener): vscode.Disposable[] {
	return [
		vscode.commands.registerCommand(OPEN_IN_EDITOR_COMMAND, () => opener.openInEditor()),
		vscode.commands.registerCommand(OPEN_DETACHED_WINDOW_COMMAND, () => opener.openDetachedWindow()),
	];
}

async function openFileUri(uri: vscode.Uri, line: number): Promise<void> {
	const selection = new vscode.Range(line - 1, 0, line - 1, 0);
	await vscode.commands.executeCommand('vscode.open', uri, { preview: true, selection });
}
