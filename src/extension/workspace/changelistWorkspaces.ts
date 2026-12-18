import * as vscode from 'vscode';
import { HeadContentProvider, HEAD_SCHEME } from '../diff/headContentProvider';
import { IndexContentProvider, INDEX_SCHEME } from '../diff/indexContentProvider';
import { ArchiveRefContentProvider, GIT_CL_REF_SCHEME } from '../diff/refContentProvider';
import { detectRepos, findRepoForPath, onDidChangeRepos, RepoRef } from './workspaceRepos';
import { ChangelistWorkspace, WorkspaceDataChange } from './changelistWorkspace';
import { ChangelistViewSettings, ViewSettingsChange } from './changelistViewSettings';
import { GroupSelection } from './groupSelection';
import { GroupRef } from '../tree/treeNodes';

export interface WorkspaceDataEvent {
	readonly repoRoot: string;
	readonly change: WorkspaceDataChange;
}

export interface ActiveRepositoryChange {
	readonly previousRoot: string | undefined;
	readonly activeRoot: string;
}

/**
 * Owns one [ChangelistWorkspace] per detected repository. Only the active
 * repository is surfaced in the Changelists and Files views; the Repositories
 * view lists every repository and switches the active one.
 */
export class ChangelistWorkspaces implements vscode.Disposable {
	private readonly _onDidChangeData = new vscode.EventEmitter<WorkspaceDataEvent>();
	readonly onDidChangeData = this._onDidChangeData.event;

	private readonly _onDidChangeActiveRepository = new vscode.EventEmitter<ActiveRepositoryChange>();
	readonly onDidChangeActiveRepository = this._onDidChangeActiveRepository.event;

	private readonly _onDidChangeRepositories = new vscode.EventEmitter<void>();
	readonly onDidChangeRepositories = this._onDidChangeRepositories.event;

	private readonly _onDidChangeSelection = new vscode.EventEmitter<GroupRef | undefined>();
	readonly onDidChangeSelection = this._onDidChangeSelection.event;

	private reposByRoot = new Map<string, RepoRef>();
	private readonly workspaces = new Map<string, ChangelistWorkspace>();
	private readonly workspaceListeners = new Map<string, vscode.Disposable>();
	private readonly subscriptions: vscode.Disposable[] = [];
	private readonly headContentProvider: HeadContentProvider;
	private readonly indexContentProvider: IndexContentProvider;
	private readonly archiveRefContentProvider: ArchiveRefContentProvider;
	private readonly selection: GroupSelection;
	private readonly settings: ChangelistViewSettings;
	private syncTimer: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;

	constructor(
		context: vscode.ExtensionContext,
		initialRepos: readonly RepoRef[],
		preferredRepoRoot: string,
		private readonly outputChannel?: vscode.OutputChannel
	) {
		for (const repo of initialRepos) {
			this.reposByRoot.set(repo.root, repo);
		}
		const initialPreferredRoot = this.reposByRoot.has(preferredRepoRoot)
			? preferredRepoRoot
			: (initialRepos[0]?.root ?? preferredRepoRoot);
		this.selection = new GroupSelection(context, initialPreferredRoot);
		this.settings = new ChangelistViewSettings();
		this.headContentProvider = new HeadContentProvider(outputChannel);
		this.indexContentProvider = new IndexContentProvider(outputChannel);
		this.archiveRefContentProvider = new ArchiveRefContentProvider(outputChannel);
		this.subscriptions.push(
			this._onDidChangeData,
			this._onDidChangeActiveRepository,
			this._onDidChangeRepositories,
			this._onDidChangeSelection,
			this.settings,
			this.settings.onDidChange(change => this.handleSettingsChange(change)),
			vscode.workspace.registerTextDocumentContentProvider(HEAD_SCHEME, this.headContentProvider),
			vscode.workspace.registerTextDocumentContentProvider(INDEX_SCHEME, this.indexContentProvider),
			vscode.workspace.registerTextDocumentContentProvider(GIT_CL_REF_SCHEME, this.archiveRefContentProvider),
			onDidChangeRepos(() => this.scheduleSyncRepos())
		);
		for (const repo of initialRepos) {
			if (!this.workspaces.has(repo.root)) {
				this.addWorkspace(repo);
			}
		}
	}

	selectGroup(group: GroupRef | undefined): void {
		const previousActive = this.selection.getActiveRepoRoot();
		if (this.selection.select(group)) {
			if (previousActive !== this.selection.getActiveRepoRoot()) {
				this.emitActiveRepository(previousActive);
			}
			this._onDidChangeSelection.fire(group);
		}
	}

	selectRepository(repoRoot: string): void {
		if (!this.reposByRoot.has(repoRoot)) {
			return;
		}
		const previousRoot = this.selection.getActiveRepoRoot();
		if (!this.selection.setActiveRepository(repoRoot)) {
			return;
		}
		this.selection.resolve(this);
		this.emitActiveRepository(previousRoot);
		this._onDidChangeSelection.fire(this.selection.getSelected());
	}

	getActiveRepoRoot(): string {
		return this.selection.getActiveRepoRoot();
	}

	getActiveRepo(): RepoRef | undefined {
		return this.reposByRoot.get(this.selection.getActiveRepoRoot());
	}

	getActiveWorkspace(): ChangelistWorkspace | undefined {
		return this.workspaces.get(this.selection.getActiveRepoRoot());
	}

	getSelectedGroup(): GroupRef | undefined {
		return this.selection.getSelected();
	}

	getRepos(): readonly RepoRef[] {
		return [...this.reposByRoot.values()];
	}

	getWorkspace(gitRoot: string): ChangelistWorkspace | undefined {
		return this.workspaces.get(gitRoot);
	}

	getWorkspaces(): ChangelistWorkspace[] {
		return [...this.reposByRoot.keys()]
			.map(root => this.workspaces.get(root))
			.filter((workspace): workspace is ChangelistWorkspace => workspace !== undefined);
	}

	getRepoLabel(gitRoot: string): string {
		return this.reposByRoot.get(gitRoot)?.label ?? gitRoot;
	}

	isMultiRepo(): boolean {
		return this.reposByRoot.size > 1;
	}

	/** Resolves the workspace owning a path, refreshing the detected repo list once if needed. */
	async resolveWorkspaceForPath(fsPath: string): Promise<ChangelistWorkspace | undefined> {
		let owner = findRepoForPath(this.getRepos(), fsPath);
		if (!owner) {
			await this.syncReposNow();
			owner = findRepoForPath(this.getRepos(), fsPath);
		}
		return owner ? this.workspaces.get(owner.root) : undefined;
	}

	private addWorkspace(repo: RepoRef): void {
		const workspace = new ChangelistWorkspace(
			repo,
			this.settings,
			this.outputChannel,
			this.headContentProvider,
			this.indexContentProvider
		);
		this.workspaces.set(repo.root, workspace);
		this.workspaceListeners.set(
			repo.root,
			workspace.onDidChangeData(change => this.handleWorkspaceData(repo.root, change))
		);
	}

	private removeWorkspace(gitRoot: string): void {
		this.workspaceListeners.get(gitRoot)?.dispose();
		this.workspaceListeners.delete(gitRoot);
		this.workspaces.get(gitRoot)?.dispose();
		this.workspaces.delete(gitRoot);
	}

	private handleWorkspaceData(repoRoot: string, change: WorkspaceDataChange): void {
		if (repoRoot === this.selection.getActiveRepoRoot()) {
			const selectionChanged = this.selection.resolve(this);
			this._onDidChangeData.fire({ repoRoot, change });
			if (selectionChanged) {
				this._onDidChangeSelection.fire(this.selection.getSelected());
			}
			return;
		}
		this._onDidChangeData.fire({ repoRoot, change });
	}

	private handleSettingsChange(change: ViewSettingsChange): void {
		this._onDidChangeData.fire({
			repoRoot: this.selection.getActiveRepoRoot(),
			change: {
				repoSummaryChanged: false,
				listDataChanged: change.groupingChanged,
				filesDataChanged: change.presentationChanged,
				changesDataChanged: false,
			},
		});
	}

	private emitActiveRepository(previousRoot: string | undefined): void {
		this._onDidChangeActiveRepository.fire({
			previousRoot,
			activeRoot: this.selection.getActiveRepoRoot(),
		});
	}

	private scheduleSyncRepos(): void {
		if (this.syncTimer) {
			clearTimeout(this.syncTimer);
		}
		this.syncTimer = setTimeout(() => void this.syncReposNow(), 150);
	}

	private async syncReposNow(): Promise<void> {
		const detected = await detectRepos();
		if (this.disposed || detected.length === 0) {
			return;
		}
		const previousRepos = this.getRepos();
		const reposChanged = previousRepos.length !== detected.length ||
			detected.some((repo, index) => {
				const previous = previousRepos[index];
				return !previous ||
					previous.root !== repo.root ||
					previous.commonDir !== repo.commonDir ||
					previous.label !== repo.label;
			});
		const nextRoots = new Set(detected.map(repo => repo.root));
		for (const root of [...this.reposByRoot.keys()]) {
			if (!nextRoots.has(root)) {
				this.removeWorkspace(root);
			}
		}
		this.reposByRoot = new Map(detected.map(repo => [repo.root, repo]));
		for (const repo of detected) {
			if (!this.workspaces.has(repo.root)) {
				this.addWorkspace(repo);
			}
		}
		const previousActive = this.selection.getActiveRepoRoot();
		let activeChanged = false;
		if (!this.reposByRoot.has(previousActive)) {
			const fallbackRoot = this.reposByRoot.keys().next().value;
			if (fallbackRoot) {
				activeChanged = this.selection.setActiveRepository(fallbackRoot);
			}
		}
		const selectionChanged = this.selection.resolve(this);
		if (reposChanged) {
			this._onDidChangeRepositories.fire();
		}
		if (activeChanged) {
			this.emitActiveRepository(previousActive);
		}
		if (activeChanged || selectionChanged) {
			this._onDidChangeSelection.fire(this.selection.getSelected());
		}
	}

	dispose(): void {
		this.disposed = true;
		if (this.syncTimer) {
			clearTimeout(this.syncTimer);
		}
		for (const listener of this.workspaceListeners.values()) {
			listener.dispose();
		}
		this.workspaceListeners.clear();
		for (const workspace of this.workspaces.values()) {
			workspace.dispose();
		}
		this.workspaces.clear();
		for (const subscription of this.subscriptions) {
			subscription.dispose();
		}
	}
}
