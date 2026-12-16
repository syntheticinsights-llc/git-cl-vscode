import * as vscode from 'vscode';
import { messageOf } from '../../core/errors';
import { readStagedDiff, readStagedSnapshot } from '../../core/staging/stagedCommit';
import { COMMIT_DOCUMENT_SCHEME } from './commitDocumentProvider';
import { describeGenerationError, generateStagedCommitMessage } from './commitMessageGenerator';
import { ChangelistWorkspaces } from '../workspace/changelistWorkspaces';
import { CommitDrafts } from './commitDrafts';
import { CommitEditorSession } from './commitEditorSession';
import { CommitEditorSessions } from './commitEditorSessions';
import { commitSession, queueSessionIndexSync } from './commitEditorSubmission';
import { closeCommitDocument } from './commitEditorUi';

/** Wires the Changes view title button, commit editor commands, and index change tracking. */
export class CommitEditorController implements vscode.Disposable {
	private readonly sessions: CommitEditorSessions;
	private readonly subscriptions: vscode.Disposable[] = [];

	constructor(
		private readonly workspaces: ChangelistWorkspaces,
		private readonly drafts: CommitDrafts,
		private readonly outputChannel?: vscode.OutputChannel
	) {
		this.sessions = new CommitEditorSessions(drafts);
		this.subscriptions.push(
			this.sessions.registerFileSystem(),
			vscode.commands.registerCommand('git-cl.generateCommitMessage', () => this.openForActiveRepository()),
			vscode.commands.registerCommand('git-cl.commitMessageEditor', (arg: unknown) => this.commitFromCommand(arg)),
			workspaces.onDidChangeData(event => {
				if (event.change.changesDataChanged) {
					this.queueRepoSync(event.repoRoot);
				}
			}),
			this.sessions.onDidChangeIndex(repoRoot => this.queueRepoSync(repoRoot)),
			vscode.workspace.onDidOpenTextDocument(document => this.sessions.closeStaleDocument(document)),
			vscode.workspace.onDidChangeTextDocument(event => this.handleDocumentChange(event)),
			vscode.workspace.onDidCloseTextDocument(document => this.handleDocumentClose(document))
		);
		for (const document of vscode.workspace.textDocuments) {
			this.sessions.closeStaleDocument(document);
		}
	}

	dispose(): void {
		for (const subscription of this.subscriptions) {
			subscription.dispose();
		}
		this.sessions.dispose();
		void this.drafts.flush();
	}

	private queueRepoSync(repoRoot: string): void {
		const session = this.sessions.findForRepo(repoRoot);
		if (session) {
			queueSessionIndexSync(session, { log: message => this.log(message) });
		}
	}

	private async openForActiveRepository(): Promise<void> {
		const repoRoot = this.workspaces.getActiveRepoRoot();
		if (!this.workspaces.getWorkspace(repoRoot)) { return; }
		const existing = this.sessions.findForRepo(repoRoot);
		if (existing) {
			await this.sessions.reveal(existing);
			return;
		}
		if (!this.sessions.tryMarkBusy(repoRoot)) {
			return;
		}
		const label = this.workspaces.getRepoLabel(repoRoot);
		try {
			const draft = this.drafts.get(repoRoot);
			if (draft && draft.message.trim().length > 0) {
				const snapshot = await readStagedSnapshot(repoRoot);
				await this.sessions.open(repoRoot, label, snapshot, draft.message);
				return;
			}
			await this.generateAndOpen(repoRoot, label);
		} catch (error: unknown) {
			vscode.window.showErrorMessage(`git-cl: Failed to open message editor: ${messageOf(error)}`);
		} finally {
			this.sessions.clearBusy(repoRoot);
		}
	}

	private async generateAndOpen(repoRoot: string, label: string): Promise<void> {
		const initial = await readStagedSnapshot(repoRoot);
		if (!initial.hasStaged) {
			vscode.window.showWarningMessage('git-cl: There are no staged changes to commit.');
			return;
		}
		let message = '';
		let generationError: string | undefined;
		try {
			const diff = await readStagedDiff(repoRoot);
			message = await vscode.window.withProgress(
				{
					location: vscode.ProgressLocation.Notification,
					title: `Generating commit message for ${label}…`,
					cancellable: true,
				},
				(_progress, token) => generateStagedCommitMessage(diff, token)
			);
		} catch (error: unknown) {
			generationError = describeGenerationError(error);
		}
		const current = await readStagedSnapshot(repoRoot);
		if (!current.hasStaged) {
			vscode.window.showWarningMessage('git-cl: There are no staged changes to commit.');
			return;
		}
		await this.sessions.open(repoRoot, label, current, message);
		if (generationError !== undefined) {
			vscode.window.showWarningMessage(
				`git-cl: Could not generate a commit message: ${generationError} Enter a message manually.`
			);
		}
		if (current.fingerprint !== initial.fingerprint) {
			vscode.window.showWarningMessage(
				`git-cl: Staged changes in "${label}" changed while generating the message. Review the file list before committing.`
			);
		}
	}

	private async commitFromCommand(arg: unknown): Promise<void> {
		const session = arg === undefined
			? this.activeEditorSession()
			: arg instanceof vscode.Uri ? this.sessions.find(arg) : undefined;
		if (!session) {
			return;
		}
		await commitSession(session, this.drafts, {
			saveDraft: target => this.sessions.saveDraft(target),
			finishSession: target => this.finishSession(target),
			log: message => this.log(message),
		});
	}

	private activeEditorSession(): CommitEditorSession | undefined {
		const editor = vscode.window.activeTextEditor;
		return editor && editor.document.uri.scheme === COMMIT_DOCUMENT_SCHEME
			? this.sessions.find(editor.document.uri)
			: undefined;
	}

	private handleDocumentChange(event: vscode.TextDocumentChangeEvent): void {
		const session = this.sessions.find(event.document.uri);
		if (!session || session.finished || session.document !== event.document) {
			return;
		}
		this.sessions.saveDraft(session);
		session.saveChain = session.saveChain
			.then(() => this.sessions.saveDocument(session))
			.catch(() => undefined);
	}

	private handleDocumentClose(document: vscode.TextDocument): void {
		const session = this.sessions.find(document.uri);
		if (session && session.document === document) {
			if (!session.finished) {
				this.sessions.saveDraft(session);
			}
			this.sessions.detach(session);
		}
		if (document.uri.scheme !== COMMIT_DOCUMENT_SCHEME) {
			return;
		}
		const uri = document.uri;
		setTimeout(() => {
			const stillOpen = vscode.workspace.textDocuments.some(
				candidate => candidate.uri.toString() === uri.toString()
			);
			if (!stillOpen) {
				this.sessions.removeDocument(uri);
			}
		}, 0);
	}

	private async finishSession(session: CommitEditorSession): Promise<void> {
		await session.saveChain.catch(() => undefined);
		await this.sessions.saveDocument(session);
		try { await closeCommitDocument(session.document.uri); } catch { /* tab already closed */ }
		this.sessions.detach(session);
	}

	private log(message: string): void {
		this.outputChannel?.appendLine(message);
	}
}
