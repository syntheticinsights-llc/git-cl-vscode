import * as vscode from 'vscode';
import { validateCommitDocument } from '../../core/staging/commitDocument';
import { StagedSnapshot } from '../../core/staging/stagedCommit';
import { CommitEditorSession } from './commitEditorSession';

export function sessionIsOpen(session: CommitEditorSession): boolean {
	return !session.finished && !session.document.isClosed;
}

/** Refuses when the editor closed or its text changed since the commit was requested. */
export function ensureDocumentUnchanged(session: CommitEditorSession, version: number): boolean {
	if (session.finished || session.document.isClosed) {
		vscode.window.showWarningMessage('git-cl: Commit cancelled because the commit editor was closed.');
		return false;
	}
	if (session.document.version !== version) {
		vscode.window.showWarningMessage(
			'git-cl: The commit message changed before the commit completed. Nothing was committed; review it and try again.'
		);
		return false;
	}
	return true;
}

/** Refuses snapshots that cannot be committed for reasons git itself would also reject. */
export function ensureSnapshotAllowsCommit(snapshot: StagedSnapshot): boolean {
	if (snapshot.hasConflicts) {
		vscode.window.showErrorMessage('git-cl: Cannot commit while there are unresolved conflicts.');
		return false;
	}
	if (!snapshot.hasStaged) {
		vscode.window.showErrorMessage('git-cl: There are no staged changes to commit.');
		return false;
	}
	return true;
}

/** Returns the message above the staged-files block, or undefined after reporting why it cannot be committed. */
export function requireCommitMessage(
	session: CommitEditorSession,
	snapshot: StagedSnapshot
): string | undefined {
	const parsed = validateCommitDocument(session.document.getText(), snapshot.files);
	if (!parsed.valid) {
		vscode.window.showErrorMessage(
			'git-cl: The staged files comment block is missing, altered, or uses changed line endings. Nothing was committed; keep the marker line and its comments intact.'
		);
		return undefined;
	}
	if (parsed.message.trim().length === 0) {
		vscode.window.showErrorMessage('git-cl: Commit message cannot be empty.');
		return undefined;
	}
	return parsed.message;
}
