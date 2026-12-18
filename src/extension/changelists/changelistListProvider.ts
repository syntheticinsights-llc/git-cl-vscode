import * as vscode from 'vscode';
import {
	ARCHIVED_SECTION_ICON,
	archiveSyncIcon,
	ChangelistIcon,
	changelistIcon,
	PREFIX_GROUP_ICON,
} from './changelistIcons';
import { buildChangelistGroupNodes, formatArchiveTooltip, reconcileGroupNodes } from './changelistListModel';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';
import { ChangelistWorkspaces, WorkspaceDataEvent } from '../workspace/changelistWorkspaces';
import { listNodeExpansionKey, TreeExpansionStore } from '../tree/treeExpansion';
import {
	captureRowSnapshot,
	planRowRefresh,
	RowSnapshot,
} from '../tree/treeRowRefresh';
import {
	ArchiveRowNode,
	ArchivedSectionNode,
	ChangelistEntryNode,
	ChangelistFileNode,
	ChangelistGroupNode,
	ChangelistPrefixGroupNode,
	FILE_DRAG_MIME,
	GroupRef,
	entriesOf,
	formatGroupDescription,
	formatPrefixGroupDescription,
	groupRefKey,
	groupRefOf,
	listNodeKey,
	nodeFilePaths,
	prefixGroupChildLabel,
	sameGroupRef,
} from '../tree/treeNodes';

/**
 * Active changelists, Unassigned and the collapsible Archived section for the
 * active repository; prefix groups stay intact and repository headers live in
 * the Repositories column instead. Selecting a row drives the companion
 * [ChangelistFilesProvider].
 */
export class ChangelistListProvider
	implements vscode.TreeDataProvider<ChangelistGroupNode>, vscode.TreeDragAndDropController<ChangelistGroupNode>, vscode.Disposable
{
	readonly dragMimeTypes: readonly string[] = [];
	readonly dropMimeTypes: readonly string[] = [FILE_DRAG_MIME];

	private readonly _onDidChangeTreeData = new vscode.EventEmitter<ChangelistGroupNode | undefined | void>();
	readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
	private readonly subscriptions: vscode.Disposable[];
	private readonly expansion: TreeExpansionStore;
	private roots: ChangelistGroupNode[] = [];
	private snapshot: RowSnapshot<ChangelistGroupNode> | undefined;

	constructor(
		private readonly workspaces: ChangelistWorkspaces,
		expansion: TreeExpansionStore
	) {
		this.expansion = expansion;
		this.subscriptions = [
			workspaces.onDidChangeData(event => this.handleWorkspaceData(event)),
			workspaces.onDidChangeActiveRepository(() => this.refreshAll()),
		];
		this.refreshList(false);
	}

	findEntryNode(ref: GroupRef | undefined): ChangelistEntryNode | undefined {
		if (!ref) {
			return undefined;
		}
		return this.roots
			.flatMap(entriesOf)
			.find(node => sameGroupRef(groupRefOf(node), ref));
	}

	rememberExpansion(element: ChangelistGroupNode, expanded: boolean): void {
		const key = listNodeExpansionKey(element);
		if (key) {
			this.expansion.setExpanded(key, expanded);
		}
	}

	/** Whether the node sits inside a header the user collapsed, so revealing it would reopen that header. */
	isHiddenByCollapsedAncestor(node: ChangelistGroupNode): boolean {
		let parent = this.getParent(node);
		while (parent) {
			const key = listNodeExpansionKey(parent);
			if (key && this.expansion.isCollapsed(key)) {
				return true;
			}
			parent = this.getParent(parent);
		}
		return false;
	}

	/** Keeps the view title badge in step with how many changelists the active repository holds. */
	syncViewChrome(treeView: vscode.TreeView<ChangelistGroupNode>): void {
		const changelists = this.workspaces.getActiveWorkspace()?.getChangelistCount() ?? 0;
		if (changelists === 0) {
			treeView.badge = undefined;
			return;
		}
		treeView.badge = {
			value: changelists,
			tooltip: `${changelists} ${changelists === 1 ? 'changelist' : 'changelists'}`,
		};
	}

	getParent(element: ChangelistGroupNode): ChangelistGroupNode | undefined {
		return findParentInList(this.roots, element);
	}

	getChildren(element?: ChangelistGroupNode): ChangelistGroupNode[] {
		if (!element) {
			return [...this.roots];
		}
		if (element.type === 'prefixGroup') {
			return [...element.members];
		}
		return element.type === 'archivedSection' ? [...element.archives] : [];
	}

	getTreeItem(element: ChangelistGroupNode): vscode.TreeItem {
		if (element.type === 'prefixGroup') {
			return this.prefixGroupItem(element);
		}
		if (element.type === 'archivedSection') {
			return this.archivedSectionItem(element);
		}
		const workspace = this.workspaces.getWorkspace(element.repoRoot);
		if (!workspace) {
			return new vscode.TreeItem(element.type, vscode.TreeItemCollapsibleState.None);
		}
		const ref = groupRefOf(element);
		const fileCount = workspace.getVisibleFiles(ref).length;
		const stats = workspace.getGroupLineStats(ref);

		switch (element.type) {
			case 'changelist': {
				const label = element.prefix
					? prefixGroupChildLabel(element.prefix, element.name)
					: element.name;
				const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
				item.id = groupRefKey(ref);
				item.contextValue = 'changelist';
				item.iconPath = themeIcon(changelistIcon(element.name));
				item.description = formatGroupDescription(fileCount, stats);
				if (element.prefix) {
					item.tooltip = element.name;
				}
				return item;
			}
			case 'archive': {
				const entry = element.entry;
				const item = new vscode.TreeItem(entry.name, vscode.TreeItemCollapsibleState.None);
				item.id = groupRefKey(ref);
				item.contextValue = archiveContextValue(entry.syncState);
				item.iconPath = themeIcon(archiveSyncIcon(entry.syncState));
				item.description = formatGroupDescription(entry.files.length, archiveLineStats(entry.files), entry.syncState);
				item.tooltip = formatArchiveTooltip(element.entry);
				return item;
			}
			case 'unassignedSection': {
				const item = new vscode.TreeItem('Unassigned', vscode.TreeItemCollapsibleState.None);
				item.id = groupRefKey(ref);
				item.contextValue = 'unassignedSection';
				item.iconPath = new vscode.ThemeIcon('circle-outline');
				item.description = formatGroupDescription(fileCount, stats);
				return item;
			}
		}
	}

	handleDrag(): void {
		// Groups themselves are drop targets, not draggable.
	}

	async handleDrop(
		target: ChangelistGroupNode | undefined,
		dataTransfer: vscode.DataTransfer
	): Promise<void> {
		if (!target || (target.type !== 'changelist' && target.type !== 'unassignedSection')) {
			return;
		}
		const transferItem = dataTransfer.get(FILE_DRAG_MIME);
		if (!transferItem) {
			return;
		}
		const draggedNodes = transferItem.value as ChangelistFileNode[] | undefined;
		if (!draggedNodes || draggedNodes.length === 0) {
			return;
		}
		if (draggedNodes.some(node => node.repoRoot !== target.repoRoot)) {
			vscode.window.showWarningMessage('git-cl: Files can only move between changelists in the same repository.');
			return;
		}
		const workspace = this.workspaces.getWorkspace(target.repoRoot);
		if (!workspace) {
			return;
		}

		if (target.type === 'changelist') {
			await workspace.assignFiles(target.name, draggedNodes.flatMap(nodeFilePaths));
			return;
		}
		const filePaths = draggedNodes
			.filter(node => node.type === 'changelistFile' || node.type === 'unassignedFile')
			.flatMap(nodeFilePaths);
		await workspace.removeFiles(filePaths);
	}

	dispose(): void {
		for (const subscription of this.subscriptions) {
			subscription.dispose();
		}
		this._onDidChangeTreeData.dispose();
	}

	private refreshAll(): void {
		this.rebuildRoots();
		this.snapshot = this.captureSnapshot();
		this._onDidChangeTreeData.fire(undefined);
	}

	private handleWorkspaceData(event: WorkspaceDataEvent): void {
		if (event.repoRoot !== this.workspaces.getActiveRepoRoot() || !event.change.listDataChanged) {
			return;
		}
		this.refreshList(true);
	}

	private refreshList(notify: boolean): void {
		this.rebuildRoots();
		const nextSnapshot = this.captureSnapshot();
		const plan = planRowRefresh(this.snapshot, nextSnapshot);
		this.snapshot = nextSnapshot;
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

	private rebuildRoots(): void {
		const workspace = this.workspaces.getActiveWorkspace();
		const desired = workspace
			? buildChangelistGroupNodes({
				repoRoot: workspace.getGitRoot(),
				changelistNames: workspace.getChangelistNames(),
				archives: workspace.getArchives(),
				hasUnassigned: workspace.hasUnassignedFiles(),
				groupByPrefix: workspace.isPrefixGroupingEnabled(),
			})
			: [];
		this.roots = reconcileGroupNodes(this.roots, desired);
	}

	private captureSnapshot(): RowSnapshot<ChangelistGroupNode> {
		return captureRowSnapshot({
			roots: this.roots,
			childrenOf: node => {
				if (node.type === 'prefixGroup') {
					return node.members;
				}
				return node.type === 'archivedSection' ? node.archives : [];
			},
			keyOf: listNodeKey,
			render: node => this.getTreeItem(node),
		});
	}

	private archivedSectionItem(element: ArchivedSectionNode): vscode.TreeItem {
		const count = element.archives.length;
		const item = new vscode.TreeItem('Archived', this.headerState(element));
		item.id = listNodeKey(element);
		item.contextValue = 'archivedSection';
		item.iconPath = themeIcon(ARCHIVED_SECTION_ICON);
		item.description = `${count} ${count === 1 ? 'archive' : 'archives'}`;
		item.tooltip = 'Archived branches under git-cl/*';
		return item;
	}

	private prefixGroupItem(element: ChangelistPrefixGroupNode): vscode.TreeItem {
		const workspace = this.workspaces.getWorkspace(element.repoRoot);
		if (!workspace) {
			return new vscode.TreeItem(element.prefix, vscode.TreeItemCollapsibleState.Expanded);
		}
		const entries = entriesOf(element);
		const { fileCount, stats } = summarizeMembers(workspace, entries);
		const parent = this.getParent(element);
		const parentPrefix = parent?.type === 'prefixGroup' ? parent.prefix : undefined;
		const label = parentPrefix ? prefixGroupChildLabel(parentPrefix, element.prefix) : element.prefix;
		const item = new vscode.TreeItem(label, this.headerState(element));
		item.id = listNodeKey(element);
		item.contextValue = 'changelistPrefixGroup';
		item.iconPath = themeIcon(PREFIX_GROUP_ICON);
		item.description = formatPrefixGroupDescription(entries.length, fileCount, stats);
		item.tooltip = `${entries.length} changelists share the prefix "${element.prefix}"`;
		return item;
	}

	private headerState(element: ChangelistPrefixGroupNode | ArchivedSectionNode): vscode.TreeItemCollapsibleState {
		const key = listNodeExpansionKey(element);
		return key && this.expansion.isCollapsed(key)
			? vscode.TreeItemCollapsibleState.Collapsed
			: vscode.TreeItemCollapsibleState.Expanded;
	}
}

function summarizeMembers(
	workspace: ChangelistWorkspace,
	members: readonly ChangelistEntryNode[]
): { fileCount: number; stats?: { additions: number; deletions: number } } {
	let fileCount = 0;
	let additions = 0;
	let deletions = 0;
	for (const member of members) {
		const ref = groupRefOf(member);
		fileCount += workspace.getVisibleFiles(ref).length;
		const stats = workspace.getGroupLineStats(ref);
		additions += stats?.additions ?? 0;
		deletions += stats?.deletions ?? 0;
	}
	return {
		fileCount,
		stats: additions > 0 || deletions > 0 ? { additions, deletions } : undefined,
	};
}

function themeIcon(icon: ChangelistIcon): vscode.ThemeIcon {
	return new vscode.ThemeIcon(
		icon.codicon,
		icon.color ? new vscode.ThemeColor(icon.color) : undefined
	);
}

/** The nearest container a node sits under, matched by value so a stale snapshot still resolves. */
function findParentInList(
	nodes: readonly ChangelistGroupNode[],
	target: ChangelistGroupNode
): ChangelistGroupNode | undefined {
	for (const node of nodes) {
		if (node.type === 'archivedSection') {
			if (node.archives.some(member => sameTreeNode(member, target))) {
				return node;
			}
			continue;
		}
		if (node.type !== 'prefixGroup') {
			continue;
		}
		if (node.members.some(member => sameTreeNode(member, target))) {
			return node;
		}
		const nested = findParentInList(node.members, target);
		if (nested) {
			return nested;
		}
	}
	return undefined;
}

function sameTreeNode(a: ChangelistGroupNode, b: ChangelistGroupNode): boolean {
	if (a.type === 'prefixGroup' || b.type === 'prefixGroup') {
		return a.type === 'prefixGroup' && b.type === 'prefixGroup' &&
			a.repoRoot === b.repoRoot && a.prefix === b.prefix;
	}
	if (a.type === 'archivedSection' || b.type === 'archivedSection') {
		return a.type === 'archivedSection' && b.type === 'archivedSection' &&
			a.repoRoot === b.repoRoot;
	}
	return sameGroupRef(groupRefOf(a), groupRefOf(b));
}


function archiveContextValue(syncState: ArchiveRowNode['entry']['syncState']): string {
	switch (syncState) {
		case 'local': return 'archiveLocal';
		case 'synced': return 'archiveSynced';
		case 'remote': return 'archiveRemote';
		case 'diverged': return 'archiveDiverged';
	}
}

function archiveLineStats(files: ArchiveRowNode['entry']['files']): { additions: number; deletions: number } | undefined {
	let additions = 0;
	let deletions = 0;
	for (const file of files) {
		additions += file.lineStats?.additions ?? 0;
		deletions += file.lineStats?.deletions ?? 0;
	}
	return additions > 0 || deletions > 0 ? { additions, deletions } : undefined;
}

