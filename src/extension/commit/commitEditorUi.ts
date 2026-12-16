import * as vscode from 'vscode';
import { buildStagedFilesComment, findCommitCommentStart } from '../../core/staging/commitDocument';
import { StagedSnapshot } from '../../core/staging/stagedCommit';
import { CommitEditorSession } from './commitEditorSession';

/**
 * Replaces only the trailing comment block, leaving the user's message and
 * cursor above it untouched. Returns false when the edit was not applied or
 * the marker is missing, so callers never assume a stale list was updated.
 */
export async function applySnapshotToSession(
	session: CommitEditorSession,
	snapshot: StagedSnapshot
): Promise<boolean> {
	if (session.presentedFingerprint === snapshot.fingerprint) {
		session.presentedFiles = snapshot.files;
		return true;
	}
	const document = session.document;
	if (document.isClosed) {
		return false;
	}
	const text = document.getText();
	const start = findCommitCommentStart(text);
	if (start < 0) {
		return false;
	}
	const block = buildStagedFilesComment(snapshot.files);
	if (text.slice(start) !== block) {
		const edit = new vscode.WorkspaceEdit();
		edit.replace(
			document.uri,
			new vscode.Range(document.positionAt(start), document.positionAt(text.length)),
			block
		);
		const applied = await vscode.workspace.applyEdit(edit);
		if (!applied) {
			return false;
		}
	}
	session.presentedFingerprint = snapshot.fingerprint;
	session.presentedFiles = snapshot.files;
	return true;
}

export function sanitizeTitleLabel(label: string): string {
	const cleaned = label.replace(/[\\/:*?"<>|\r\n]/g, '-').trim();
	return cleaned.length > 0 ? cleaned.slice(0, 48) : 'repository';
}

/** Closes every split copy of this commit document URI. */
export async function closeCommitDocument(uri: vscode.Uri): Promise<void> {
	const key = uri.toString();
	const tabs: vscode.Tab[] = [];
	for (const group of vscode.window.tabGroups.all) {
		for (const tab of group.tabs) {
			if (tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === key) {
				tabs.push(tab);
			}
		}
	}
	if (tabs.length > 0) {
		await vscode.window.tabGroups.close(tabs);
	}
}
