import { buildFileTree, FileTreeFolder } from '../../core/fileTree';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';
import {
	ChangelistFileNode,
	fileNodeFor,
	fileNodeIdentity,
	GroupRef,
} from '../tree/treeNodes';

export interface DesiredFileNode {
	readonly node: ChangelistFileNode;
	readonly children: readonly DesiredFileNode[];
}

export interface ReconciledTree {
	readonly rootNodes: ChangelistFileNode[];
	readonly childrenByParent: Map<string, ChangelistFileNode[]>;
	readonly nodesById: Map<string, ChangelistFileNode>;
}

const pathCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function buildDesiredNodes(
	selected: GroupRef,
	workspace: ChangelistWorkspace
): DesiredFileNode[] {
	const renames = workspace.getGroupRenames(selected);
	const visible = workspace.getVisibleFiles(selected);
	if (workspace.getViewMode() === 'list') {
		return [...visible]
			.sort((a, b) => pathCollator.compare(a, b))
			.map(filePath => ({
				node: fileNodeFor(selected, filePath, renames.get(filePath)),
				children: [],
			}));
	}
	return folderChildren(selected, buildFileTree(visible, workspace.getCompactFolders()), renames);
}

export function folderChildren(
	owner: GroupRef,
	folder: FileTreeFolder,
	renames: ReadonlyMap<string, string>
): DesiredFileNode[] {
	return [
		...folder.folders.map(child => ({
			node: {
				type: 'folder' as const,
				repoRoot: owner.repoRoot,
				owner,
				folder: child,
				renames,
			},
			children: folderChildren(owner, child, renames),
		})),
		...folder.files.map(filePath => ({
			node: fileNodeFor(owner, filePath, renames.get(filePath)),
			children: [],
		})),
	];
}

export function reconcileDesired(
	desired: readonly DesiredFileNode[],
	previousNodes: ReadonlyMap<string, ChangelistFileNode>
): ReconciledTree {
	const childrenByParent = new Map<string, ChangelistFileNode[]>();
	const nodesById = new Map<string, ChangelistFileNode>();

	const reconcile = (entry: DesiredFileNode): ChangelistFileNode => {
		const fresh = entry.node;
		const key = fileNodeIdentity(fresh);
		const old = previousNodes.get(key);
		const node = old && old.type === fresh.type ? old : fresh;
		if (node !== fresh) {
			updateReusedNode(node, fresh);
		}
		nodesById.set(key, node);
		if (node.type === 'folder') {
			childrenByParent.set(key, entry.children.map(reconcile));
		}
		return node;
	};

	return {
		rootNodes: desired.map(reconcile),
		childrenByParent,
		nodesById,
	};
}

function updateReusedNode(
	oldNode: ChangelistFileNode,
	freshNode: ChangelistFileNode
): void {
	if (oldNode.type === 'folder' && freshNode.type === 'folder') {
		oldNode.owner = freshNode.owner;
		oldNode.folder = freshNode.folder;
		oldNode.renames = freshNode.renames;
	} else if (oldNode.type === 'changelistFile' && freshNode.type === 'changelistFile') {
		oldNode.renamedFrom = freshNode.renamedFrom;
	} else if (oldNode.type === 'unassignedFile' && freshNode.type === 'unassignedFile') {
		oldNode.renamedFrom = freshNode.renamedFrom;
	} else if (oldNode.type === 'archiveFile' && freshNode.type === 'archiveFile') {
		oldNode.renamedFrom = freshNode.renamedFrom;
	}
}
