import * as vscode from 'vscode';
import { ChangeArea, ChangesSnapshot, emptyChangesSnapshot } from '../../core/git/changeStatus';
import {
	buildChangeFileNodes,
	CHANGE_SECTIONS,
	changeFileItem,
	changeFileKey,
	changesSectionNode,
	changeSectionItem,
	changeSectionKey,
	ChangesNode,
	ChangesSectionNode,
	ChangeFileNode,
	reconcileChangeFileNodes,
} from './changeNodes';
import { ChangesExpansionStore } from './changesExpansion';
import { ChangelistWorkspaces, WorkspaceDataEvent } from '../workspace/changelistWorkspaces';
import { captureRowSnapshot, planRowRefresh, RowSnapshot } from '../tree/treeRowRefresh';

/**
 * Native Changes column for the active repository's real index, independent of
 * changelist selection. Staged Changes lists HEAD→index entries and Changes
 * lists index→working-tree entries (including conflicts), so a partially staged
 * file appears in both sections.
 */
export class ChangesProvider implements vscode.TreeDataProvider<ChangesNode>, vscode.Disposable {
	private readonly _onDidChangeTreeData = new vscode.EventEmitter<ChangesNode | undefined | void>();
	readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
	private readonly subscriptions: vscode.Disposable[];
	private sectionNodes: ChangesSectionNode[] = [];
	private fileNodes: Record<ChangeArea, ChangeFileNode[]> = { staged: [], unstaged: [] };
	private snapshot: RowSnapshot<ChangesNode> | undefined;
	private loadError: string | undefined;

	constructor(
		private readonly workspaces: ChangelistWorkspaces,
		private readonly expansion: ChangesExpansionStore
	) {
		this.subscriptions = [
			workspaces.onDidChangeData(event => this.handleWorkspaceData(event)),
			workspaces.onDidChangeActiveRepository(() => this.refresh(true)),
			workspaces.onDidChangeRepositories(() => this.refresh(true)),
		];
		this.refresh(false);
	}

	rememberExpansion(element: ChangesNode, expanded: boolean): void {
		if (element.type === 'changesSection') {
			this.expansion.setExpanded(changeSectionKey(element), expanded);
		}
	}

	/** Shows a retryable error in the view body instead of pretending the repository is clean. */
	syncViewChrome(treeView: vscode.TreeView<ChangesNode>): void {
		treeView.message = this.loadError
			? `Failed to read git status: ${this.loadError}. Use the refresh button to retry.`
			: undefined;
	}

	getParent(element: ChangesNode): ChangesNode | undefined {
		if (element.type !== 'changeFile') {
			return undefined;
		}
		return this.sectionNodes.find(
			section => section.area === element.area && section.repoRoot === element.repoRoot
		);
	}

	getChildren(element?: ChangesNode): ChangesNode[] {
		if (!element) {
			return [...this.sectionNodes];
		}
		return element.type === 'changesSection' ? [...this.fileNodes[element.area]] : [];
	}

	getTreeItem(element: ChangesNode): vscode.TreeItem {
		if (element.type === 'changeFile') {
			return changeFileItem(element);
		}
		const spec = CHANGE_SECTIONS.find(candidate => candidate.area === element.area)!;
		const expanded = this.expansion.isExpanded(changeSectionKey(element), spec.defaultExpanded);
		return changeSectionItem(element, this.fileNodes[element.area].length, expanded);
	}

	dispose(): void {
		for (const subscription of this.subscriptions) {
			subscription.dispose();
		}
		this._onDidChangeTreeData.dispose();
	}

	private handleWorkspaceData(event: WorkspaceDataEvent): void {
		if (event.repoRoot !== this.workspaces.getActiveRepoRoot() || !event.change.changesDataChanged) {
			return;
		}
		this.refresh(true);
	}

	private refresh(notify: boolean): void {
		const activeRoot = this.workspaces.getActiveRepoRoot();
		const workspace = this.workspaces.getActiveWorkspace();
		const error = workspace?.getChangesError();
		const snapshot = workspace?.getChanges() ?? emptyChangesSnapshot();
		this.loadError = error;
		if (error !== undefined) {
			this.sectionNodes = [];
			this.fileNodes = { staged: [], unstaged: [] };
		} else {
			this.updateNodes(activeRoot, snapshot);
		}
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

	private updateNodes(activeRoot: string, snapshot: ChangesSnapshot): void {
		if (this.sectionNodes.length === 0 || this.sectionNodes[0].repoRoot !== activeRoot) {
			this.sectionNodes = CHANGE_SECTIONS.map(spec => changesSectionNode(activeRoot, spec.area));
			this.fileNodes = {
				staged: buildChangeFileNodes(activeRoot, 'staged', snapshot.staged),
				unstaged: buildChangeFileNodes(activeRoot, 'unstaged', snapshot.unstaged),
			};
			return;
		}
		const previousByKey = new Map<string, ChangeFileNode>();
		const areas: readonly ChangeArea[] = ['staged', 'unstaged'];
		for (const area of areas) {
			for (const node of this.fileNodes[area]) {
				previousByKey.set(changeFileKey(node), node);
			}
		}
		this.fileNodes = {
			staged: reconcileChangeFileNodes(activeRoot, 'staged', snapshot.staged, previousByKey),
			unstaged: reconcileChangeFileNodes(activeRoot, 'unstaged', snapshot.unstaged, previousByKey),
		};
	}

	private captureSnapshot(): RowSnapshot<ChangesNode> {
		const roots: ChangesNode[] = this.sectionNodes;
		return captureRowSnapshot<ChangesNode>({
			roots,
			childrenOf: node => node.type === 'changesSection' ? this.fileNodes[node.area] : [],
			keyOf: node => node.type === 'changesSection' ? changeSectionKey(node) : changeFileKey(node),
			render: node => this.getTreeItem(node),
		});
	}
}
