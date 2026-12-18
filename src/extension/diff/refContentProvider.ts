import * as vscode from 'vscode';
import { execFile } from 'child_process';

export const GIT_CL_REF_SCHEME = 'git-cl-ref';

interface RefQuery {
	repo: string;
	sha: string;
}

export function archiveRefUri(gitRoot: string, sha: string, filePath: string): vscode.Uri {
	const query: RefQuery = { repo: gitRoot, sha };
	return vscode.Uri.from({
		scheme: GIT_CL_REF_SCHEME,
		path: `/${filePath}`,
		query: encodeURIComponent(JSON.stringify(query)),
	});
}

export function emptyArchiveUri(filePath: string): vscode.Uri {
	return vscode.Uri.from({
		scheme: GIT_CL_REF_SCHEME,
		path: `/${filePath}`,
		query: '',
		fragment: 'empty',
	});
}

/** Read-only content provider for files at an archived commit (git show <sha>:<path>). */
export class ArchiveRefContentProvider implements vscode.TextDocumentContentProvider {
	private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
	readonly onDidChange = this.changeEmitter.event;
	private readonly cache = new Map<string, string>();

	constructor(private readonly outputChannel?: vscode.OutputChannel) {}

	provideTextDocumentContent(uri: vscode.Uri, token?: vscode.CancellationToken): Promise<string> {
		if (token?.isCancellationRequested) {
			return Promise.reject(new vscode.CancellationError());
		}
		const relativePath = uri.path.startsWith('/') ? uri.path.slice(1) : uri.path;
		if (uri.fragment === 'empty') {
			return Promise.resolve('');
		}
		const query = parseQuery(uri.query);
		if (!query) {
			return Promise.reject(new Error('Archive content URI is missing its repository and commit.'));
		}
		const key = `${query.repo}\u0000${query.sha}\u0000${relativePath}`;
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
				['show', `${query.sha}:${relativePath}`],
				{ cwd: query.repo, maxBuffer: 50 * 1024 * 1024, timeout: 10_000, signal: abort.signal },
				(error, stdout) => {
					subscription?.dispose();
					const elapsed = Date.now() - startedAt;
					if (abort.signal.aborted || token?.isCancellationRequested) {
						this.log(`archive [cancelled] ${relativePath} (${elapsed}ms)`);
						reject(new vscode.CancellationError());
						return;
					}
					if (error) {
						const message = error instanceof Error ? error.message : String(error);
						this.log(`archive [error] ${relativePath} (${elapsed}ms): ${message}`);
						reject(new Error(`Failed to read archived content for ${relativePath}: ${message}`));
						return;
					}
					this.remember(key, stdout);
					this.log(`archive [git-show] ${relativePath} (${stdout.length} chars, ${elapsed}ms)`);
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

function parseQuery(raw: string): RefQuery | undefined {
	if (!raw) {
		return undefined;
	}
	try {
		const parsed = JSON.parse(decodeURIComponent(raw)) as Partial<RefQuery>;
		return typeof parsed.repo === 'string' && typeof parsed.sha === 'string'
			? { repo: parsed.repo, sha: parsed.sha }
			: undefined;
	} catch {
		return undefined;
	}
}
