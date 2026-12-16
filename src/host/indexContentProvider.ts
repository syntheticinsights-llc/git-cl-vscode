import * as vscode from 'vscode';
import { execFile } from 'child_process';

export const INDEX_SCHEME = 'git-cl-index';

/**
 * TextDocumentContentProvider for the staged (index) side of a diff.
 * Content is read from stage 0 of the index, never from the working tree.
 */
export class IndexContentProvider implements vscode.TextDocumentContentProvider {
	private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
	readonly onDidChange = this.changeEmitter.event;
	/** Index content per repository path; cleared whenever the index may have changed. */
	private readonly cache = new Map<string, string>();

	constructor(private readonly outputChannel?: vscode.OutputChannel) {}

	/** VS Code caches provided content, so open index documents must be told when the index moves. */
	reloadRepository(gitRoot: string): void {
		const cachePrefix = `${gitRoot}\u0000`;
		for (const key of [...this.cache.keys()]) {
			if (key.startsWith(cachePrefix)) {
				this.cache.delete(key);
			}
		}
		for (const document of vscode.workspace.textDocuments) {
			if (document.uri.scheme === INDEX_SCHEME && decodeURIComponent(document.uri.query) === gitRoot) {
				this.changeEmitter.fire(document.uri);
			}
		}
	}

	provideTextDocumentContent(uri: vscode.Uri, token?: vscode.CancellationToken): Promise<string> {
		if (token?.isCancellationRequested) {
			return Promise.reject(new vscode.CancellationError());
		}
		const relativePath = uri.path.startsWith('/') ? uri.path.slice(1) : uri.path;
		const gitRoot = uri.query ? decodeURIComponent(uri.query) : '';
		if (!gitRoot) {
			return Promise.reject(new Error('Index content URI is missing its repository.'));
		}
		const key = `${gitRoot}\u0000${relativePath}`;
		const cached = this.cache.get(key);
		if (cached !== undefined) {
			return Promise.resolve(cached);
		}

		const startedAt = Date.now();
		const abort = new AbortController();
		const subscription = token?.onCancellationRequested(() => abort.abort());
		return new Promise((resolve, reject) => {
			execFile(
				'git',
				['show', `:0:${relativePath}`],
				{ cwd: gitRoot, maxBuffer: 10 * 1024 * 1024, timeout: 10_000, signal: abort.signal },
				(error, stdout, stderr) => {
					subscription?.dispose();
					const elapsed = Date.now() - startedAt;
					if (abort.signal.aborted || token?.isCancellationRequested) {
						this.log(`index [cancelled] ${relativePath} (${elapsed}ms)`);
						reject(new vscode.CancellationError());
						return;
					}
					if (error) {
						const detail = stderr.trim() || error.message;
						this.log(`index [error] ${relativePath} (${elapsed}ms): ${detail}`);
						reject(new Error(`git show :0:${relativePath} failed: ${detail}`));
						return;
					}
					this.remember(key, stdout);
					this.log(`index [git-show] ${relativePath} (${stdout.length} chars, ${elapsed}ms)`);
					resolve(stdout);
				}
			);
		});
	}

	private log(message: string): void {
		this.outputChannel?.appendLine(`[${new Date().toISOString()}] git-cl: ${message}`);
	}

	private remember(key: string, content: string): void {
		if (this.cache.size >= 200) {
			const oldest = this.cache.keys().next();
			if (!oldest.done) {
				this.cache.delete(oldest.value);
			}
		}
		this.cache.set(key, content);
	}
}
