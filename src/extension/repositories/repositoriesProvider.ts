import * as vscode from 'vscode';
import { RepoRef } from '../workspace/workspaceRepos';
import { ChangelistWorkspaces } from '../workspace/changelistWorkspaces';
import { RepoFavorites } from './repoFavorites';
import { compareRepositoryRows, describeRepositoryRow, RepositoryRowInfo } from './repositoryRows';
import { captureRowSnapshot, planRowRefresh, RowSnapshot } from '../tree/treeRowRefresh';

export interface RepositoryNode {
	repo: RepoRef;
}

/**
 * Repository navigation column. Rows are layered favorites, changelists, changed
 * files, and clean repositories, each ordered by name. Only changed rows or an
 * actual order change refresh the tree.
 */
export class RepositoriesProvider
	implements vscode.TreeDataProvider<RepositoryNode>, vscode.Disposable
{
	private readonly _onDidChangeTreeData = new vscode.EventEmitter<RepositoryNode | undefined | void>();
	readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
	private readonly subscriptions: vscode.Disposable[];

	private nodesByRoot = new Map<string, RepositoryNode>();
	private nodes: RepositoryNode[] = [];
	private snapshot: RowSnapshot<RepositoryNode> | undefined;

	constructor(
		private readonly workspaces: ChangelistWorkspaces,
		private readonly favorites: RepoFavorites
	) {
		this.subscriptions = [
			workspaces.onDidChangeRepositories(() => this.refresh(true)),
			workspaces.onDidChangeData(event => {
				if (event.change.repoSummaryChanged) {
					this.refresh(true);
				}
			}),
			favorites.onDidChange(() => this.refresh(true)),
		];
		this.refresh(false);
	}

	getNodeForRoot(root: string): RepositoryNode | undefined {
		return this.nodesByRoot.get(root);
	}

	/** Root rows have no parent; required by VS Code for `TreeView.reveal`. */
	getParent(): RepositoryNode | undefined {
		return undefined;
	}

	getChildren(element?: RepositoryNode): RepositoryNode[] {
		return element ? [] : [...this.nodes];
	}

	getTreeItem(element: RepositoryNode): vscode.TreeItem {
		const { repo } = element;
		const favorite = this.favorites.isFavorite(repo.root);
		const row = this.rowInfo(repo, favorite);
		const item = new vscode.TreeItem(repo.label, vscode.TreeItemCollapsibleState.None);
		item.id = `repoNav:${repo.root}`;
		item.contextValue = favorite ? 'favoriteRepository' : 'repository';
		item.iconPath = favorite
			? new vscode.ThemeIcon('star-full', new vscode.ThemeColor('charts.yellow'))
			: new vscode.ThemeIcon('repo');
		item.description = row.description;
		item.tooltip = row.tooltip;
		item.command = {
			title: 'Switch Repository',
			command: 'git-cl.selectRepository',
			arguments: [repo.root],
		};
		return item;
	}

	dispose(): void {
		for (const subscription of this.subscriptions) {
			subscription.dispose();
		}
		this._onDidChangeTreeData.dispose();
	}

	private refresh(notify: boolean): void {
		const nextByRoot = new Map<string, RepositoryNode>();
		const entries = [];
		for (const repo of this.workspaces.getRepos()) {
			let node = this.nodesByRoot.get(repo.root);
			if (node) {
				node.repo = repo;
			} else {
				node = { repo };
			}
			nextByRoot.set(repo.root, node);
			const favorite = this.favorites.isFavorite(repo.root);
			entries.push({ repo, row: this.rowInfo(repo, favorite) });
		}
		entries.sort(compareRepositoryRows);
		this.nodesByRoot = nextByRoot;
		this.nodes = entries.map(entry => nextByRoot.get(entry.repo.root)!);
		const nextSnapshot = captureRowSnapshot({
			roots: this.nodes,
			childrenOf: () => [],
			keyOf: node => node.repo.root,
			render: node => this.getTreeItem(node),
		});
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

	private rowInfo(repo: RepoRef, favorite: boolean): RepositoryRowInfo {
		return describeRepositoryRow(
			repo,
			this.workspaces.getWorkspace(repo.root),
			favorite
		);
	}
}

/** Resolves the repository root from a repository menu argument. */
export function repositoryRootFromArg(arg: unknown): string | undefined {
	if (typeof arg === 'string') {
		return arg;
	}
	if (arg && typeof arg === 'object' && 'repo' in arg) {
		const repo = (arg as { repo?: unknown }).repo;
		if (repo && typeof repo === 'object' && 'root' in repo) {
			const root = (repo as { root?: unknown }).root;
			return typeof root === 'string' ? root : undefined;
		}
	}
	return undefined;
}
