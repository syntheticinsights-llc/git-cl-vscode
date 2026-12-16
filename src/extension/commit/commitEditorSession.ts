import * as vscode from 'vscode';
import { StagedSnapshot } from '../../core/staging/stagedCommit';

/**
 * One commit editor bound to the repository and index snapshot it was opened
 * for. Switching repositories or refreshing views never retargets a session.
 */
export class CommitEditorSession {
	/** Fingerprint of the snapshot whose file list the editor currently shows. */
	presentedFingerprint: string;
	presentedFiles: readonly string[];
	committing = false;
	finished = false;
	saveChain: Promise<void> = Promise.resolve();
	syncChain: Promise<void> = Promise.resolve();

	constructor(
		readonly document: vscode.TextDocument,
		readonly repoRoot: string,
		readonly label: string,
		snapshot: StagedSnapshot,
		readonly id: string
	) {
		this.presentedFingerprint = snapshot.fingerprint;
		this.presentedFiles = snapshot.files;
	}
}
