import { buildFileTree, FileTreeFolder } from '../../core/fileTree';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';
import {
	ChangelistFileNode,
	FileScope,
	fileNodeFor,
	fileNodeIdentity,
	GroupRef,
	isContainerFileNode,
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
	const importOnlyFiles = selected.type === 'archive'
		? []
		: visible.filter(filePath => workspace.isImportOnlyFile(filePath));
	const normalFiles = importOnlyFiles.length === 0
		? visible
		: visible.filter(filePath => !workspace.isImportOnlyFile(filePath));

	const compact = workspace.getCompactFolders();
	const listMode = workspace.getViewMode() === 'list';
	const normalNodes = listMode
		? listChildren(selected, normalFiles, renames)
		: folderChildren(selected, buildFileTree(normalFiles, compact), renames);
	if (importOnlyFiles.length === 0) {
		return normalNodes;
	}
	const groupChildren = listMode
		? listChildren(selected, importOnlyFiles, renames, 'importOnly')
		: folderChildren(selected, buildFileTree(importOnlyFiles, compact), renames, 'importOnly');
	return [
		...normalNodes,
		{
			node: importOnlyGroupNode(selected, importOnlyFiles, renames),
			children: groupChildren,
		},
	];
}

function listChildren(
	owner: GroupRef,
	files: readonly string[],
	renames: ReadonlyMap<string, string>,
	scope?: FileScope
): DesiredFileNode[] {
	return [...files]
		.sort((a, b) => pathCollator.compare(a, b))
		.map(filePath => ({
			node: fileNodeFor(owner, filePath, renames.get(filePath), scope),
			children: [],
		}));
}

function importOnlyGroupNode(
	owner: GroupRef,
	files: readonly string[],
	renames: ReadonlyMap<string, string>
): ChangelistFileNode {
	return {
		type: 'importOnlyGroup',
		repoRoot: owner.repoRoot,
		owner,
		files: [...files],
		renames,
	};
}

export function folderChildren(
	owner: GroupRef,
	folder: FileTreeFolder,
	renames: ReadonlyMap<string, string>,
	scope?: FileScope
): DesiredFileNode[] {
	return [
		...folder.folders.map(child => ({
			node: {
				type: 'folder' as const,
				repoRoot: owner.repoRoot,
				owner,
				folder: child,
				renames,
				scope,
			},
			children: folderChildren(owner, child, renames, scope),
		})),
		...folder.files.map(filePath => ({
			node: fileNodeFor(owner, filePath, renames.get(filePath), scope),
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
		if (isContainerFileNode(node)) {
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
		oldNode.scope = freshNode.scope;
	} else if (oldNode.type === 'importOnlyGroup' && freshNode.type === 'importOnlyGroup') {
		oldNode.owner = freshNode.owner;
		oldNode.files = freshNode.files;
		oldNode.renames = freshNode.renames;
	} else if (oldNode.type === 'changelistFile' && freshNode.type === 'changelistFile') {
		oldNode.renamedFrom = freshNode.renamedFrom;
	} else if (oldNode.type === 'unassignedFile' && freshNode.type === 'unassignedFile') {
		oldNode.renamedFrom = freshNode.renamedFrom;
	} else if (oldNode.type === 'archiveFile' && freshNode.type === 'archiveFile') {
		oldNode.renamedFrom = freshNode.renamedFrom;
	}
}
