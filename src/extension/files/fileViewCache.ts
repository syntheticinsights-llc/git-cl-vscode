import * as vscode from 'vscode';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';
import { buildDesiredNodes, reconcileDesired } from './fileViewNodes';
import { captureRowSnapshot, planRowRefresh, RowRefreshPlan, RowSnapshot } from '../tree/treeRowRefresh';
import { ChangelistFileNode, fileNodeIdentity, GroupRef, isContainerFileNode } from '../tree/treeNodes';

/**
 * Keeps stable file and folder nodes for the Files view and diffs each refresh
 * against the rendered rows so unchanged rows are not reloaded.
 */
export class FileViewCache {
	private rootNodes: ChangelistFileNode[] = [];
	private childrenByParent = new Map<string, ChangelistFileNode[]>();
	private nodesById = new Map<string, ChangelistFileNode>();
	private snapshot: RowSnapshot<ChangelistFileNode> | undefined;

	getRootNodes(): readonly ChangelistFileNode[] {
		return this.rootNodes;
	}

	getChildren(element: ChangelistFileNode): readonly ChangelistFileNode[] {
		return isContainerFileNode(element)
			? (this.childrenByParent.get(fileNodeIdentity(element)) ?? [])
			: [];
	}

	refresh(
		selected: GroupRef | undefined,
		workspace: ChangelistWorkspace | undefined,
		render: (node: ChangelistFileNode) => vscode.TreeItem
	): RowRefreshPlan<ChangelistFileNode> {
		const desired = selected && workspace ? buildDesiredNodes(selected, workspace) : [];
		const reconciled = reconcileDesired(desired, this.nodesById);
		this.rootNodes = reconciled.rootNodes;
		this.childrenByParent = reconciled.childrenByParent;
		this.nodesById = reconciled.nodesById;
		const nextSnapshot = captureRowSnapshot({
			roots: reconciled.rootNodes,
			childrenOf: node => isContainerFileNode(node)
				? (reconciled.childrenByParent.get(fileNodeIdentity(node)) ?? [])
				: [],
			keyOf: fileNodeIdentity,
			render,
		});
		const plan = planRowRefresh(this.snapshot, nextSnapshot);
		this.snapshot = nextSnapshot;
		return plan;
	}
}
