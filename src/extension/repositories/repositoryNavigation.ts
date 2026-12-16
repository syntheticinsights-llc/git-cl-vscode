import * as vscode from 'vscode';
import { ChangelistWorkspaces } from '../workspace/changelistWorkspaces';
import { RepoFavorites } from './repoFavorites';
import { RepositoriesProvider, RepositoryNode, repositoryRootFromArg } from './repositoriesProvider';

/**
 * Wires the repository navigation column to the shared workspaces state:
 * switching rows, starring repositories, and keeping the active row revealed.
 */
export class RepositoryNavigation implements vscode.Disposable {
	private readonly favorites: RepoFavorites;
	private readonly provider: RepositoriesProvider;
	private readonly treeView: vscode.TreeView<RepositoryNode>;
	private readonly subscriptions: vscode.Disposable[];

	constructor(
		private readonly workspaces: ChangelistWorkspaces,
		context: vscode.ExtensionContext
	) {
		this.favorites = new RepoFavorites(context.globalState);
		this.provider = new RepositoriesProvider(workspaces, this.favorites);
		this.treeView = vscode.window.createTreeView('git-cl.repositories', {
			treeDataProvider: this.provider,
			canSelectMany: false,
		});
		this.subscriptions = [
			this.provider,
			this.favorites,
			this.treeView,
			workspaces.onDidChangeActiveRepository(() => this.syncSelection()),
			workspaces.onDidChangeRepositories(() => this.syncSelection()),
			this.favorites.onDidChange(() => this.syncSelection()),
			this.treeView.onDidChangeSelection(event => {
				const selected = event.selection[0];
				if (selected) {
					this.workspaces.selectRepository(selected.repo.root);
				}
			}),
			this.treeView.onDidChangeVisibility(event => {
				if (event.visible) {
					this.syncSelection();
				}
			}),
			vscode.commands.registerCommand('git-cl.selectRepository', (arg: unknown) => {
				const root = typeof arg === 'string' ? arg : repositoryRootFromArg(arg);
				if (root) {
					this.workspaces.selectRepository(root);
				}
			}),
			vscode.commands.registerCommand('git-cl.favoriteRepository', (arg: unknown) => {
				const root = repositoryRootFromArg(arg);
				if (root) {
					this.favorites.setFavorite(root, true);
				}
			}),
			vscode.commands.registerCommand('git-cl.unfavoriteRepository', (arg: unknown) => {
				const root = repositoryRootFromArg(arg);
				if (root) {
					this.favorites.setFavorite(root, false);
				}
			}),
		];
		this.syncSelection();
	}

	dispose(): void {
		for (const subscription of this.subscriptions) {
			subscription.dispose();
		}
	}

	private syncSelection(): void {
		if (!this.treeView.visible) {
			return;
		}
		const activeRoot = this.workspaces.getActiveRepoRoot();
		if (!activeRoot) {
			return;
		}
		if (this.treeView.selection[0]?.repo.root === activeRoot) {
			return;
		}
		const node = this.provider.getNodeForRoot(activeRoot);
		if (!node) {
			return;
		}
		void Promise.resolve(this.treeView.reveal(node, { select: true, focus: false })).catch(() => {
			// Ignore races when repository refreshes reorder the navigation list.
		});
	}
}
