import * as vscode from 'vscode';
import { messageOf } from '../../core/errors';
import { detectSpecialGitState } from '../../core/git/gitUtils';
import { commitStagedChanges, readStagedSnapshot } from '../../core/staging/stagedCommit';
import { CommitDrafts } from './commitDrafts';
import { CommitEditorSession } from './commitEditorSession';
import { applySnapshotToSession } from './commitEditorUi';
import {
	ensureDocumentUnchanged,
	ensureSnapshotAllowsCommit,
	requireCommitMessage,
	sessionIsOpen,
} from './commitEditorValidation';

export interface CommitSubmissionCallbacks {
	saveDraft(session: CommitEditorSession): void;
	finishSession(session: CommitEditorSession): Promise<void>;
	log(message: string): void;
}

export function queueSessionIndexSync(
	session: CommitEditorSession,
	callbacks: Pick<CommitSubmissionCallbacks, 'log'>
): void {
	session.syncChain = session.syncChain
		.then(() => syncSessionWithIndex(session))
		.catch(error => {
			callbacks.log(`git-cl: Commit editor sync error: ${messageOf(error)}`);
		});
}

export async function syncSessionWithIndex(session: CommitEditorSession): Promise<void> {
	if (!sessionIsOpen(session) || session.committing) {
		return;
	}
	const snapshot = await readStagedSnapshot(session.repoRoot);
	if (!sessionIsOpen(session) || session.committing) {
		return;
	}
	if (snapshot.fingerprint === session.presentedFingerprint) {
		return;
	}
	const applied = await applySnapshotToSession(session, snapshot);
	if (!sessionIsOpen(session)) {
		return;
	}
	if (applied) {
		vscode.window.showWarningMessage(
			`git-cl: Staged changes in "${session.label}" changed. The file list was updated; review it and confirm the commit again.`
		);
	} else {
		vscode.window.showWarningMessage(
			`git-cl: Staged changes in "${session.label}" changed, but the file list could not be updated. Keep the marker line intact and reopen the commit editor before committing.`
		);
	}
}

export async function commitSession(
	session: CommitEditorSession,
	drafts: CommitDrafts,
	callbacks: CommitSubmissionCallbacks
): Promise<void> {
	if (!sessionIsOpen(session) || session.committing) {
		return;
	}
	session.committing = true;
	const version = session.document.version;
	try {
		await runCommit(session, drafts, callbacks, version);
	} catch (error: unknown) {
		session.committing = false;
		if (session.finished) {
			callbacks.log(`git-cl: Commit succeeded but closing the editor failed: ${messageOf(error)}`);
			return;
		}
		vscode.window.showErrorMessage(`git-cl: Commit failed: ${messageOf(error)}`);
		if (sessionIsOpen(session)) {
			await syncSessionWithIndex(session).catch(() => undefined);
		}
	} finally {
		if (!session.finished) {
			session.committing = false;
		}
	}
}

async function runCommit(
	session: CommitEditorSession,
	drafts: CommitDrafts,
	callbacks: CommitSubmissionCallbacks,
	version: number
): Promise<void> {
	const state = await detectSpecialGitState(session.repoRoot);
	if (state) {
		vscode.window.showErrorMessage(`git-cl: Cannot commit while a ${state} is in progress.`);
		return;
	}
	const snapshot = await readStagedSnapshot(session.repoRoot);
	if (!ensureDocumentUnchanged(session, version)) {
		return;
	}
	if (snapshot.fingerprint !== session.presentedFingerprint) {
		if (!await applySnapshotToSession(session, snapshot)) {
			vscode.window.showErrorMessage(
				'git-cl: Staged changes changed, but the staged files list could not be updated. Keep the marker line intact and reopen the commit editor.'
			);
			return;
		}
		vscode.window.showWarningMessage(
			`git-cl: Staged changes in "${session.label}" changed. The file list was updated; review it and confirm the commit again.`
		);
		return;
	}
	if (!ensureSnapshotAllowsCommit(snapshot)) {
		return;
	}
	const message = requireCommitMessage(session, snapshot);
	if (message === undefined) {
		return;
	}
	await commitStagedChanges(session.repoRoot, message);
	session.finished = true;
	drafts.deleteIfOwner(session.repoRoot, session.id);
	await callbacks.finishSession(session);
	callbacks.log(`git-cl: Committed staged changes in ${session.repoRoot}.`);
	vscode.window.showInformationMessage(`git-cl: Committed staged changes in "${session.label}".`);
}
