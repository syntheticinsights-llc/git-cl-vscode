import * as vscode from 'vscode';

const FAVORITE_REPOS_KEY = 'git-cl.favoriteRepos';

/** Persists starred repositories by root path across workspaces and reloads. */
export class RepoFavorites implements vscode.Disposable {
	private readonly _onDidChange = new vscode.EventEmitter<void>();
	readonly onDidChange = this._onDidChange.event;

	private readonly roots: Set<string>;

	constructor(private readonly state: vscode.Memento) {
		this.roots = new Set(state.get<string[]>(FAVORITE_REPOS_KEY, []));
	}

	isFavorite(root: string): boolean {
		return this.roots.has(root);
	}

	getFavorites(): string[] {
		return [...this.roots];
	}

	setFavorite(root: string, favorite: boolean): void {
		if (favorite === this.roots.has(root)) {
			return;
		}
		if (favorite) {
			this.roots.add(root);
		} else {
			this.roots.delete(root);
		}
		void this.state.update(FAVORITE_REPOS_KEY, [...this.roots]);
		this._onDidChange.fire();
	}

	dispose(): void {
		this._onDidChange.dispose();
	}
}
