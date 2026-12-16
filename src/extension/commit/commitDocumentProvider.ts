import * as vscode from 'vscode';

export const COMMIT_DOCUMENT_SCHEME = 'git-cl-commit';

interface StoredDocument {
	content: string;
	mtime: number;
}

/**
 * Backs editable commit message documents in memory. Saving never fires a
 * change event and never touches disk; unknown URIs (for example restored from
 * a previous window) read as empty files so they can be closed cleanly.
 */
export class CommitDocumentProvider implements vscode.FileSystemProvider, vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
	readonly onDidChangeFile = this.emitter.event;
	private readonly documents = new Map<string, StoredDocument>();
	private clock = 0;

	register(uri: vscode.Uri, content: string): void {
		this.documents.set(uri.toString(), { content, mtime: ++this.clock });
	}

	remove(uri: vscode.Uri): void {
		this.documents.delete(uri.toString());
	}

	stat(uri: vscode.Uri): vscode.FileStat {
		const document = this.documents.get(uri.toString());
		return {
			type: vscode.FileType.File,
			ctime: document?.mtime ?? 0,
			mtime: document?.mtime ?? 0,
			size: document ? Buffer.byteLength(document.content, 'utf8') : 0,
		};
	}

	readFile(uri: vscode.Uri): Uint8Array {
		return Buffer.from(this.documents.get(uri.toString())?.content ?? '', 'utf8');
	}

	writeFile(uri: vscode.Uri, content: Uint8Array): void {
		const document = this.documents.get(uri.toString());
		if (!document) {
			throw vscode.FileSystemError.FileNotFound(uri);
		}
		document.content = Buffer.from(content).toString('utf8');
		document.mtime = ++this.clock;
	}

	watch(): vscode.Disposable {
		return new vscode.Disposable(() => undefined);
	}

	readDirectory(): never {
		throw vscode.FileSystemError.Unavailable('Commit message documents have no directory entries.');
	}

	createDirectory(): never {
		throw vscode.FileSystemError.Unavailable('Commit message documents cannot create directories.');
	}

	delete(): never {
		throw vscode.FileSystemError.NoPermissions('Commit message documents are discarded, not deleted.');
	}

	rename(): never {
		throw vscode.FileSystemError.NoPermissions('Commit message documents cannot be renamed.');
	}

	dispose(): void {
		this.emitter.dispose();
	}
}
