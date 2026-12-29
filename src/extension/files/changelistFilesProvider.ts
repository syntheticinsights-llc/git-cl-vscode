import * as vscode from 'vscode';
import * as path from 'path';
import { dirname } from '../../core/fileTree';
import { changelistFileContextValue, formatStagingProgress } from '../../core/git/stagingState';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';
import { ChangelistWorkspaces, WorkspaceDataEvent } from '../workspace/changelistWorkspaces';
import { FileViewCache } from './fileViewCache';
import { TreeExpansionStore } from '../tree/treeExpansion';
import {
	ChangelistFileNode,
	expandFolderNodes,
	FILE_DRAG_MIME,
	fileNodeIdentity,
	folderContextValue,
	formatArchiveFileDescription,
	formatGroupDescription,
	formatLineStats,
	groupLabel,
	importOnlyGroupItemId,
	importOnlyGroupKey,
	isContainerFileNode,
	renameDescription,
} from '../tree/treeNodes';

/**
 * Displays the files belonging to the currently selected group in its repository.
 * Files and folders can be dragged onto any group in [ChangelistListProvider].
 */
export class ChangelistFilesProvider
	implements vscode.TreeDataProvider<ChangelistFileNode>, vscode.TreeDragAndDropController<ChangelistFileNode>, vscode.Disposable
{
	readonly dragMimeTypes: readonly string[] = [FILE_DRAG_MIME];
	readonly dropMimeTypes: readonly string[] = [];

	private readonly _onDidChangeTreeData = new vscode.EventEmitter<ChangelistFileNode | undefined | void>();
	readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
	private readonly subscriptions: vscode.Disposable[];
	private readonly cache = new FileViewCache();

	constructor(
		private readonly workspaces: ChangelistWorkspaces,
		private readonly expansion: TreeExpansionStore
	) {
		this.subscriptions = [
			workspaces.onDidChangeData(event => this.handleWorkspaceData(event)),
			workspaces.onDidChangeSelection(() => this.refreshModel(true)),
		];
		this.refreshModel(false);
	}

	rememberExpansion(element: ChangelistFileNode, expanded: boolean): void {
		if (element.type === 'folder') {
			this.expansion.setExpanded(fileNodeIdentity(element), expanded);
		} else if (element.type === 'importOnlyGroup') {
			this.expansion.setExpanded(importOnlyGroupKey(element.owner), expanded);
		}
	}

	/** Keeps the Files view header and empty-state message aligned with the active selection. */
	syncViewChrome(treeView: vscode.TreeView<ChangelistFileNode>): void {
		const selected = this.workspaces.getSelectedGroup();
		const workspace = selected ? this.workspaces.getWorkspace(selected.repoRoot) : undefined;
		if (!selected || !workspace) {
			treeView.title = 'Files';
			treeView.description = undefined;
			treeView.message = 'No changes in this repository.';
			this.syncTitleActions(false, false);
			return;
		}
		const visibleCount = workspace.getVisibleFiles(selected).length;
		const stats = workspace.getGroupLineStats(selected);
		const repoLabel = this.workspaces.isMultiRepo()
			? this.workspaces.getRepoLabel(selected.repoRoot)
			: undefined;
		if (selected.type === 'archive') {
			const entry = workspace.getArchive(selected.name);
			const detail = formatGroupDescription(visibleCount, stats, entry?.syncState);
			treeView.title = groupLabel(selected);
			treeView.description = [repoLabel, detail].filter((part): part is string => Boolean(part)).join(' · ');
			treeView.message = visibleCount === 0 ? 'This archive has no files.' : undefined;
			this.syncTitleActions(false, false);
			return;
		}
		const summary = selected.type === 'changelist' ? workspace.getGroupStagingSummary(selected) : undefined;
		const detail = summary && visibleCount > 0
			? [formatStagingProgress(summary), formatLineStats(stats)]
				.filter((part): part is string => Boolean(part))
				.join(' · ')
			: formatGroupDescription(visibleCount, stats);
		treeView.title = groupLabel(selected);
		treeView.description = [repoLabel, detail]
			.filter((part): part is string => Boolean(part))
			.join(' · ');
		treeView.message = visibleCount === 0 ? 'This changelist has no files.' : undefined;
		const activeSummary = selected.type === 'changelist' ? summary : undefined;
		this.syncTitleActions(
			activeSummary !== undefined && (activeSummary.unstaged > 0 || activeSummary.partial > 0),
			activeSummary !== undefined && (activeSummary.staged > 0 || activeSummary.partial > 0)
		);
	}

	private syncTitleActions(canStage: boolean, canUnstage: boolean): void {
		void vscode.commands.executeCommand('setContext', 'git-cl:filesCanStage', canStage);
		void vscode.commands.executeCommand('setContext', 'git-cl:filesCanUnstage', canUnstage);
	}

	getChildren(element?: ChangelistFileNode): ChangelistFileNode[] {
		if (!element) {
			return [...this.cache.getRootNodes()];
		}
		if (isContainerFileNode(element)) {
			return [...this.cache.getChildren(element)];
		}
		return [];
	}

	getTreeItem(element: ChangelistFileNode): vscode.TreeItem {
		const repoRoot = element.repoRoot;
		const workspace = this.workspaces.getWorkspace(repoRoot);

		switch (element.type) {
			case 'changelistFile': {
				const uri = vscode.Uri.file(path.join(repoRoot, element.filePath));
				const item = new vscode.TreeItem(uri);
				item.id = fileNodeIdentity(element);
				item.contextValue = changelistFileContextValue(
					workspace?.getFileStagingState(element.filePath, element.renamedFrom) ?? 'none'
				);
				item.description = this.fileDescription(workspace, element.filePath, element.renamedFrom, true);
				item.command = this.openDiffCommand(element);
				item.resourceUri = uri;
				this.applyFileDecorations(item, workspace, element.filePath, element.renamedFrom);
				return item;
			}
			case 'unassignedFile': {
				const uri = vscode.Uri.file(path.join(repoRoot, element.filePath));
				const item = new vscode.TreeItem(uri);
				item.id = fileNodeIdentity(element);
				item.contextValue = 'unassignedFile';
				item.description = this.fileDescription(workspace, element.filePath, element.renamedFrom, true);
				item.command = this.openDiffCommand(element);
				item.resourceUri = uri;
				this.applyFileDecorations(item, workspace, element.filePath, element.renamedFrom);
				return item;
			}
			case 'archiveFile': {
				const archiveFile = workspace?.getArchiveFile(element.archiveName, element.filePath);
				const item = new vscode.TreeItem(path.posix.basename(element.filePath), vscode.TreeItemCollapsibleState.None);
				item.id = fileNodeIdentity(element);
				item.contextValue = 'archiveFile';
				item.description = archiveFile
					? formatArchiveFileDescription(
						element.filePath,
						archiveFile.status,
						archiveFile.lineStats,
						archiveFile.renamedFrom,
						workspace?.getViewMode() === 'list' ? dirname(element.filePath) : undefined
					)
					: undefined;
				item.tooltip = archiveFile
					? `${element.filePath} [${archiveFile.status}]${archiveFile.renamedFrom ? ` from ${archiveFile.renamedFrom}` : ''}`
					: element.filePath;
				item.command = this.openDiffCommand(element);
				return item;
			}
			case 'folder': {
				const uri = vscode.Uri.file(path.join(repoRoot, element.folder.path));
				const state = this.expansion.isCollapsed(fileNodeIdentity(element))
					? vscode.TreeItemCollapsibleState.Collapsed
					: vscode.TreeItemCollapsibleState.Expanded;
				const item = new vscode.TreeItem(uri, state);
				item.label = element.folder.label;
				item.id = fileNodeIdentity(element);
				item.contextValue = folderContextValue(element.owner);
				item.iconPath = vscode.ThemeIcon.Folder;
				item.tooltip = element.folder.path;
				return item;
			}
			case 'importOnlyGroup': {
				const defaultExpanded = this.isImportOnlyGroupDefaultExpanded(workspace, element);
				const expanded = this.expansion.isExpanded(importOnlyGroupKey(element.owner), defaultExpanded);
				const item = new vscode.TreeItem(
					'Import-only changes',
					expanded
						? vscode.TreeItemCollapsibleState.Expanded
						: vscode.TreeItemCollapsibleState.Collapsed
				);
				item.id = importOnlyGroupItemId(element.owner, defaultExpanded);
				item.contextValue = this.importOnlyGroupContextValue(element, workspace);
				item.description = formatGroupDescription(element.files.length);
				item.iconPath = new vscode.ThemeIcon('package', new vscode.ThemeColor('charts.purple'));
				item.tooltip = 'Files whose only changes are import statements';
				return item;
			}
		}
	}

	handleDrag(source: readonly ChangelistFileNode[], dataTransfer: vscode.DataTransfer): void {
		const draggable = expandFolderNodes(source).filter(
			(node): node is ChangelistFileNode => node.type === 'changelistFile' || node.type === 'unassignedFile'
		);
		if (draggable.length > 0) {
			dataTransfer.set(FILE_DRAG_MIME, new vscode.DataTransferItem(draggable));
		}
	}

	handleDrop(): void {
		// Files are dropped onto groups in ChangelistListProvider.
	}

	dispose(): void {
		for (const sub of this.subscriptions) {
			sub.dispose();
		}
		this._onDidChangeTreeData.dispose();
	}

	private handleWorkspaceData(event: WorkspaceDataEvent): void {
		const selected = this.workspaces.getSelectedGroup();
		if (!selected || event.repoRoot !== selected.repoRoot || !event.change.filesDataChanged) {
			return;
		}
		this.refreshModel(true);
	}

	private refreshModel(notify: boolean): void {
		const selected = this.workspaces.getSelectedGroup();
		const workspace = selected ? this.workspaces.getWorkspace(selected.repoRoot) : undefined;
		const plan = this.cache.refresh(selected, workspace, node => this.getTreeItem(node));
		if (!notify) {
			return;
		}
		if (plan.rootRefresh) {
			this._onDidChangeTreeData.fire(undefined);
			return;
		}
		for (const node of plan.nodes) {
			this._onDidChangeTreeData.fire(node);
		}
	}

	private isImportOnlyGroupDefaultExpanded(
		workspace: ChangelistWorkspace | undefined,
		element: Extract<ChangelistFileNode, { type: 'importOnlyGroup' }>
	): boolean {
		if (!workspace) {
			return false;
		}
		const visible = workspace.getVisibleFiles(element.owner);
		return visible.length > 0 && visible.length === element.files.length;
	}

	private importOnlyGroupContextValue(
		element: Extract<ChangelistFileNode, { type: 'importOnlyGroup' }>,
		workspace: ChangelistWorkspace | undefined
	): string {
		if (element.owner.type === 'unassigned') {
			return 'unassignedImportOnlyGroup';
		}
		if (element.owner.type !== 'changelist' || !workspace) {
			return 'changelistImportOnlyGroup';
		}
		const summary = workspace.getFilesStagingSummary(element.files);
		const canStage = summary.unstaged > 0 || summary.partial > 0;
		const canUnstage = summary.staged > 0 || summary.partial > 0;
		if (canStage && canUnstage) {
			return 'changelistImportOnlyGroupStageUnstage';
		}
		if (canUnstage) {
			return 'changelistImportOnlyGroupUnstage';
		}
		if (canStage) {
			return 'changelistImportOnlyGroupStage';
		}
		return 'changelistImportOnlyGroup';
	}

	private fileDescription(
		workspace: ChangelistWorkspace | undefined,
		filePath: string,
		renamedFrom: string | undefined,
		includeStats: boolean
	): string | undefined {
		const folderHint = workspace?.getViewMode() === 'list' ? dirname(filePath) : undefined;
		const renameHint = renamedFrom ? renameDescription(filePath, renamedFrom) : undefined;
		const statsHint = includeStats ? formatLineStats(workspace?.getFileLineStats(filePath)) : undefined;
		const parts = [folderHint, renameHint, statsHint].filter((p): p is string => Boolean(p));
		return parts.join(' · ') || undefined;
	}

	private openDiffCommand(node: ChangelistFileNode): vscode.Command {
		return {
			title: 'Open Diff',
			command: node.type === 'archiveFile' ? 'git-cl.openArchiveFileDiff' : 'git-cl.openFileDiff',
			arguments: [node, { preview: true }],
		};
	}

	private applyFileDecorations(
		item: vscode.TreeItem,
		workspace: ChangelistWorkspace | undefined,
		filePath: string,
		renamedFrom?: string
	): void {
		if (workspace?.isFileMissing(filePath)) {
			item.tooltip = `${filePath} [missing from disk]`;
			item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
			return;
		}
		const status = workspace?.getFileStatus(filePath) ?? '  ';
		item.tooltip = renamedFrom
			? `${renamedFrom} → ${filePath} [renamed]`
			: `${filePath} [${status.trim() || 'clean'}]`;
	}
}
