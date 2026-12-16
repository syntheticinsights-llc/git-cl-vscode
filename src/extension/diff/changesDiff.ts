import * as path from 'path';
import * as vscode from 'vscode';
import { ChangeArea, ChangeEntry } from '../../core/git/changeStatus';
import { HEAD_SCHEME } from './headContentProvider';
import { INDEX_SCHEME } from './indexContentProvider';

export interface OpenChangeDiffOptions {
	viewColumn?: vscode.ViewColumn;
	preview?: boolean;
	preserveFocus?: boolean;
}

/**
 * Opens the diff for one side of the index:
 * staged compares HEAD with the index; unstaged compares the index with the
 * working tree. Conflicted files have no safe index blob to diff, so they open
 * the working copy for resolution instead.
 */
export async function openChangeDiff(
	gitRoot: string,
	entry: ChangeEntry,
	area: ChangeArea,
	{ viewColumn, preview = false, preserveFocus = false }: OpenChangeDiffOptions = {}
): Promise<void> {
	const showOptions: vscode.TextDocumentShowOptions = { viewColumn, preview, preserveFocus };
	const workingUri = vscode.Uri.file(path.join(gitRoot, entry.path));
	if (entry.kind === 'conflicted') {
		await vscode.commands.executeCommand('vscode.open', workingUri, showOptions);
		return;
	}

	const title = diffTitle(entry, area);
	const usesOrigin = entry.origPath !== undefined && (entry.kind === 'renamed' || entry.kind === 'copied');
	const originPath = entry.origPath ?? entry.path;
	let left: vscode.Uri;
	let right: vscode.Uri;

	if (area === 'staged') {
		left = entry.kind === 'added' || entry.kind === 'copied'
			? emptyUri(gitRoot, entry.path)
			: gitUri(HEAD_SCHEME, gitRoot, originPath);
		right = entry.kind === 'deleted'
			? emptyUri(gitRoot, entry.path)
			: gitUri(INDEX_SCHEME, gitRoot, entry.path);
	} else {
		if (entry.kind === 'untracked') {
			left = emptyUri(gitRoot, entry.path);
		} else {
			left = gitUri(INDEX_SCHEME, gitRoot, usesOrigin ? originPath : entry.path);
		}
		right = entry.kind === 'deleted'
			? emptyUri(gitRoot, entry.path)
			: workingUri;
	}

	await vscode.commands.executeCommand('vscode.diff', left, right, title, showOptions);
}

function gitUri(scheme: string, gitRoot: string, filePath: string): vscode.Uri {
	return vscode.Uri.from({
		scheme,
		path: `/${filePath}`,
		query: encodeURIComponent(gitRoot),
	});
}

function emptyUri(gitRoot: string, filePath: string): vscode.Uri {
	return vscode.Uri.from({
		scheme: HEAD_SCHEME,
		path: `/${filePath}`,
		query: encodeURIComponent(gitRoot),
		fragment: 'empty',
	});
}

function diffTitle(entry: ChangeEntry, area: ChangeArea): string {
	const side = area === 'staged' ? 'Staged' : 'Unstaged';
	const usesOrigin = entry.origPath !== undefined && (entry.kind === 'renamed' || entry.kind === 'copied');
	const name = usesOrigin
		? `${path.basename(entry.origPath!)} → ${path.basename(entry.path)}`
		: path.basename(entry.path);
	return `${name} (${side})`;
}
