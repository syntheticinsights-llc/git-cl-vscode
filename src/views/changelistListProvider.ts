import * as vscode from 'vscode';
import {
	ChangelistIcon,
	changelistIcon,
	PREFIX_GROUP_ICON,
	STASHED_CHANGELIST_ICON,
} from './changelistIcons';
import { ChangelistWorkspace } from './changelistWorkspace';
import {
	ChangelistEntryNode,
	ChangelistFileNode,
	ChangelistGroupNode,
	ChangelistPrefixGroupNode,
	FILE_DRAG_MIME,
	entriesOf,
	formatGroupDescription,
	formatPrefixGroupDescription,
	groupRefKey,
	groupRefOf,
	nodeFilePaths,
	prefixGroupChildLabel,
	sameGroupRef,
} from './treeNodes';

/**
 * Changelists, hidden changelists, and Unassigned. Changelists sharing a name
 * prefix may fold under a group header. Selecting a row drives the companion
 * [ChangelistFilesProvider].
 */
export class ChangelistListProvider
	implements vscode.TreeDataProvider<ChangelistGroupNode>, vscode.TreeDragAndDropController<ChangelistGroupNode>, vscode.Disposable
{
	readonly dragMimeTypes: readonly string[] = [];
	readonly dropMimeTypes: readonly string[] = [FILE_DRAG_MIME];

	private readonly _onDidChangeTreeData = new vscode.EventEmitter<ChangelistGroupNode | undefined | void>();
	readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
	private readonly subscription: vscode.Disposable;

	constructor(private readonly workspace: ChangelistWorkspace) {
		this.subscription = workspace.onDidChangeData(() => this._onDidChangeTreeData.fire(undefined));
	}

	/** Keeps the view title badge in step with how many changelists the list holds. */
	syncViewChrome(treeView: vscode.TreeView<ChangelistGroupNode>): void {
		const changelists = this.workspace
			.getEntries()
			.filter(node => node.type === 'changelist' || node.type === 'stashedChangelist').length;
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
		return findParentGroup(this.workspace.getGroupNodes(), candidate =>
			candidate.members.some(member => sameNode(member, element))
		);
	}

	getChildren(element?: ChangelistGroupNode): ChangelistGroupNode[] {
		if (!element) {
			return this.workspace.getGroupNodes();
		}
		return element.type === 'prefixGroup' ? [...element.members] : [];
	}

	getTreeItem(element: ChangelistGroupNode): vscode.TreeItem {
		const repoPrefix = `${this.workspace.getGitRoot()}:`;
		if (element.type === 'prefixGroup') {
			return this.prefixGroupItem(repoPrefix, element);
		}
		const ref = groupRefOf(element);
		const fileCount = this.workspace.getVisibleFiles(ref).length;
		const stats = this.workspace.getGroupLineStats(ref);

		switch (element.type) {
			case 'changelist': {
				const label = element.prefix
					? prefixGroupChildLabel(element.prefix, element.name)
					: element.name;
				const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
				item.id = `${repoPrefix}${groupRefKey(ref)}`;
				item.contextValue = 'changelist';
				item.iconPath = themeIcon(changelistIcon(element.name));
				item.description = formatGroupDescription(fileCount, stats);
				if (element.prefix) {
					item.tooltip = element.name;
				}
				return item;
			}
			case 'stashedChangelist': {
				const item = new vscode.TreeItem(element.name, vscode.TreeItemCollapsibleState.None);
				item.id = `${repoPrefix}${groupRefKey(ref)}`;
				item.contextValue = 'stashedChangelist';
				item.iconPath = themeIcon(STASHED_CHANGELIST_ICON);
				item.description = formatGroupDescription(element.metadata.files.length, undefined, 'hidden');
				item.tooltip = `Hidden changelist (stashed from ${element.metadata.source_branch})`;
				return item;
			}
			case 'unassignedSection': {
				const item = new vscode.TreeItem('Unassigned', vscode.TreeItemCollapsibleState.None);
				item.id = `${repoPrefix}${groupRefKey(ref)}`;
				item.contextValue = 'unassignedSection';
				item.iconPath = new vscode.ThemeIcon('circle-outline');
				item.description = formatGroupDescription(fileCount, stats);
				return item;
			}
		}
	}

	private prefixGroupItem(
		repoPrefix: string,
		group: ChangelistPrefixGroupNode
	): vscode.TreeItem {
		const entries = entriesOf(group);
		const { fileCount, stats } = this.summarizeMembers(entries);
		const parent = findParentGroup(this.workspace.getGroupNodes(), candidate =>
			candidate.members.some(member => sameNode(member, group))
		);
		const label = parent ? prefixGroupChildLabel(parent.prefix, group.prefix) : group.prefix;
		const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Expanded);
		item.id = `${repoPrefix}group:${group.prefix}`;
		item.contextValue = 'changelistPrefixGroup';
		item.iconPath = themeIcon(PREFIX_GROUP_ICON);
		item.description = formatPrefixGroupDescription(entries.length, fileCount, stats);
		item.tooltip = `${entries.length} changelists share the prefix "${group.prefix}"`;
		return item;
	}

	private summarizeMembers(
		members: readonly ChangelistEntryNode[]
	): { fileCount: number; stats?: { additions: number; deletions: number } } {
		let fileCount = 0;
		let additions = 0;
		let deletions = 0;
		for (const member of members) {
			const ref = groupRefOf(member);
			fileCount += this.workspace.getVisibleFiles(ref).length;
			const stats = this.workspace.getGroupLineStats(ref);
			additions += stats?.additions ?? 0;
			deletions += stats?.deletions ?? 0;
		}
		return {
			fileCount,
			stats: additions > 0 || deletions > 0 ? { additions, deletions } : undefined,
		};
	}

	handleDrag(): void {
		// Groups themselves are drop targets, not draggable.
	}

	async handleDrop(
		target: ChangelistGroupNode | undefined,
		dataTransfer: vscode.DataTransfer
	): Promise<void> {
		if (!target) {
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

		if (target.type === 'changelist') {
			await this.workspace.assignFiles(target.name, draggedNodes.flatMap(nodeFilePaths));
			return;
		}
		if (target.type === 'unassignedSection') {
			const filePaths = draggedNodes
				.filter(node => node.type === 'changelistFile')
				.flatMap(nodeFilePaths);
			await this.workspace.removeFiles(filePaths);
		}
	}

	dispose(): void {
		this.subscription.dispose();
		this._onDidChangeTreeData.dispose();
	}
}

function themeIcon(icon: ChangelistIcon): vscode.ThemeIcon {
	return new vscode.ThemeIcon(
		icon.codicon,
		icon.color ? new vscode.ThemeColor(icon.color) : undefined
	);
}

/** The nearest header a node sits under, matched by value so a stale snapshot still resolves. */
function findParentGroup(
	nodes: readonly ChangelistGroupNode[],
	contains: (group: ChangelistPrefixGroupNode) => boolean
): ChangelistPrefixGroupNode | undefined {
	for (const node of nodes) {
		if (node.type !== 'prefixGroup') {
			continue;
		}
		if (contains(node)) {
			return node;
		}
		const nested = findParentGroup(node.members, contains);
		if (nested) {
			return nested;
		}
	}
	return undefined;
}

function sameNode(a: ChangelistGroupNode, b: ChangelistGroupNode): boolean {
	if (a.type === 'prefixGroup' || b.type === 'prefixGroup') {
		return a.type === 'prefixGroup' && b.type === 'prefixGroup' && a.prefix === b.prefix;
	}
	return sameGroupRef(groupRefOf(a), groupRefOf(b));
}
