import * as path from 'path';
import * as vscode from 'vscode';
import { buildCommitDocument, extractCommitMessage } from '../../core/staging/commitDocument';
import { getGitDir } from '../../core/git/gitUtils';
import { StagedSnapshot } from '../../core/staging/stagedCommit';
import { COMMIT_DOCUMENT_SCHEME, CommitDocumentProvider } from './commitDocumentProvider';
import { CommitDrafts } from './commitDrafts';
import { CommitEditorSession } from './commitEditorSession';
import { closeCommitDocument, sanitizeTitleLabel } from './commitEditorUi';

/** Registry and document lifecycle for open commit message editors. */
export class CommitEditorSessions implements vscode.Disposable {
	private readonly provider = new CommitDocumentProvider();
	private readonly sessions = new Map<string, CommitEditorSession>();
	private readonly openByRepo = new Map<string, CommitEditorSession>();
	private readonly busyRepos = new Set<string>();
	private readonly pendingUris = new Set<string>();
	private readonly indexWatchers = new Map<string, vscode.Disposable>();
	private readonly _onDidChangeIndex = new vscode.EventEmitter<string>();
	readonly onDidChangeIndex = this._onDidChangeIndex.event;
	private readonly activationId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	private nextDocumentId = 0;
	private disposed = false;

	constructor(private readonly drafts: CommitDrafts) {}

	registerFileSystem(): vscode.Disposable {
		return vscode.workspace.registerFileSystemProvider(COMMIT_DOCUMENT_SCHEME, this.provider, {
			isCaseSensitive: false,
			isReadonly: false,
		});
	}

	find(uri: vscode.Uri): CommitEditorSession | undefined {
		return this.sessions.get(uri.toString());
	}

	isKnown(uri: vscode.Uri): boolean {
		const key = uri.toString();
		return this.sessions.has(key) || this.pendingUris.has(key);
	}

	closeStaleDocument(document: vscode.TextDocument): void {
		if (document.uri.scheme !== COMMIT_DOCUMENT_SCHEME || this.isKnown(document.uri)) {
			return;
		}
		const uri = document.uri;
		setTimeout(() => {
			if (this.isKnown(uri)) {
				return;
			}
			void closeCommitDocument(uri)
				.then(() => this.removeDocument(uri))
				.catch(() => undefined);
		}, 0);
	}

	findForRepo(repoRoot: string): CommitEditorSession | undefined {
		return this.openByRepo.get(repoRoot);
	}

	tryMarkBusy(repoRoot: string): boolean {
		if (this.busyRepos.has(repoRoot)) {
			return false;
		}
		this.busyRepos.add(repoRoot);
		return true;
	}

	clearBusy(repoRoot: string): void {
		this.busyRepos.delete(repoRoot);
	}

	async open(
		repoRoot: string,
		label: string,
		snapshot: StagedSnapshot,
		message: string
	): Promise<CommitEditorSession> {
		this.nextDocumentId++;
		const id = `${this.activationId}-${this.nextDocumentId}`;
		const uri = vscode.Uri.from({
			scheme: COMMIT_DOCUMENT_SCHEME,
			path: `/COMMIT_EDITMSG (${sanitizeTitleLabel(label)})`,
			query: `repo=${encodeURIComponent(repoRoot)}&session=${encodeURIComponent(id)}`,
		});
		const key = uri.toString();
		this.pendingUris.add(key);
		this.provider.register(uri, buildCommitDocument(message, snapshot.files));
		try {
			const document = await vscode.workspace.openTextDocument(uri);
			const session = new CommitEditorSession(
				document,
				repoRoot,
				label,
				snapshot,
				id
			);
			this.sessions.set(key, session);
			this.openByRepo.set(repoRoot, session);
			this.saveDraft(session);
			void this.watchIndex(repoRoot);
			await this.reveal(session);
			return session;
		} catch (error: unknown) {
			if (!this.sessions.has(key)) {
				this.provider.remove(uri);
			}
			throw error;
		} finally {
			this.pendingUris.delete(key);
		}
	}

	/** Watches this worktree's index so same-path content edits still refresh the editor list. */
	private async watchIndex(repoRoot: string): Promise<void> {
		if (this.indexWatchers.has(repoRoot)) {
			return;
		}
		let gitDir: string;
		try {
			gitDir = await getGitDir(repoRoot);
		} catch {
			gitDir = path.join(repoRoot, '.git');
		}
		if (this.disposed || !this.openByRepo.has(repoRoot) || this.indexWatchers.has(repoRoot)) {
			return;
		}
		const watcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(vscode.Uri.file(gitDir), 'index')
		);
		const notify = () => this._onDidChangeIndex.fire(repoRoot);
		watcher.onDidChange(notify);
		watcher.onDidCreate(notify);
		watcher.onDidDelete(notify);
		this.indexWatchers.set(repoRoot, watcher);
	}

	async reveal(session: CommitEditorSession): Promise<void> {
		await vscode.window.showTextDocument(session.document, { preview: false, preserveFocus: false });
	}

	saveDraft(session: CommitEditorSession): void {
		this.drafts.save(session.repoRoot, {
			message: extractCommitMessage(session.document.getText()),
			ownerId: session.id,
		});
	}

	async saveDocument(session: CommitEditorSession): Promise<void> {
		if (!session.document.isDirty || session.document.isClosed) {
			return;
		}
		try {
			await session.document.save();
		} catch {
			// The in-memory document provider cannot reject a normal save.
		}
	}

	removeDocument(uri: vscode.Uri): void {
		if (uri.scheme === COMMIT_DOCUMENT_SCHEME) {
			this.provider.remove(uri);
		}
	}

	detach(session: CommitEditorSession): void {
		this.sessions.delete(session.document.uri.toString());
		if (this.openByRepo.get(session.repoRoot) === session) {
			this.openByRepo.delete(session.repoRoot);
			this.indexWatchers.get(session.repoRoot)?.dispose();
			this.indexWatchers.delete(session.repoRoot);
		}
	}

	dispose(): void {
		this.disposed = true;
		for (const watcher of this.indexWatchers.values()) {
			watcher.dispose();
		}
		this.indexWatchers.clear();
		this._onDidChangeIndex.dispose();
		this.provider.dispose();
	}
}
