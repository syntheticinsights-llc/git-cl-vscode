import * as path from 'path';
import * as vscode from 'vscode';
import { ArchiveFileEntry, EMPTY_TREE_SHA, getArchiveBaseCommit } from '../../core/changelists/archiveFiles';
import type { ArchiveEntry } from '../../core/changelists/archiveStore';
import { archiveRefUri, emptyArchiveUri } from './refContentProvider';

export interface OpenArchiveDiffOptions {
	viewColumn?: vscode.ViewColumn;
	preview?: boolean;
	preserveFocus?: boolean;
}

/** Opens a read-only diff between an archive commit and its parent. */
export async function openArchiveFileDiff(
	gitRoot: string,
	entry: ArchiveEntry,
	file: ArchiveFileEntry,
	{ viewColumn, preview = false, preserveFocus = false }: OpenArchiveDiffOptions = {}
): Promise<void> {
	const parent = await getArchiveBaseCommit(gitRoot, entry.commitSha);
	const showOptions: vscode.TextDocumentShowOptions = { viewColumn, preview, preserveFocus };
	const oldPath = file.renamedFrom ?? file.path;
	const left = file.status === 'A'
		? emptyArchiveUri(file.path)
		: parent === EMPTY_TREE_SHA
			? emptyArchiveUri(oldPath)
			: archiveRefUri(gitRoot, parent, oldPath);
	const right = file.status === 'D'
		? emptyArchiveUri(file.path)
		: archiveRefUri(gitRoot, entry.commitSha, file.path);
	const title = file.renamedFrom
		? `${path.basename(file.renamedFrom)} → ${path.basename(file.path)} (Archived)`
		: `${path.basename(file.path)} (Archived)`;
	await vscode.commands.executeCommand('vscode.diff', left, right, title, showOptions);
}
