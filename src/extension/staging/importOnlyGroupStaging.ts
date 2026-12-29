import * as vscode from 'vscode';
import { messageOf } from '../../core/errors';
import { stageStagingPaths, unstageStagingPaths } from '../../core/staging/stagingOperations';
import { ChangelistWorkspaces } from '../workspace/changelistWorkspaces';
import { ChangelistFileNode } from '../tree/treeNodes';

type ImportOnlyGroupEntry = Extract<ChangelistFileNode, { type: 'importOnlyGroup' }>;

export async function applyToImportOnlyGroup(
	workspaces: ChangelistWorkspaces,
	row: unknown,
	action: 'stage' | 'unstage'
): Promise<void> {
	const node = asImportOnlyGroupNode(row);
	if (!node || node.owner.type !== 'changelist') {
		return;
	}
	const workspace = workspaces.getWorkspace(node.repoRoot);
	if (!workspace || node.files.length === 0) {
		return;
	}
	const name = node.owner.name;
	const store = workspace.getChangelistStore();
	store.load();
	const currentFiles = new Set(store.getFiles(name));
	if (!node.files.every(filePath => currentFiles.has(filePath))) {
		vscode.window.showErrorMessage(
			`git-cl: Files are no longer all in changelist "${name}". Refresh and try again.`
		);
		return;
	}
	try {
		const gitRoot = workspace.getGitRoot();
		const changed = action === 'stage'
			? await stageStagingPaths(gitRoot, node.files)
			: await unstageStagingPaths(gitRoot, node.files);
		if (changed.length === 0) {
			vscode.window.showInformationMessage(action === 'stage'
				? 'git-cl: No unstaged changes to stage for these files.'
				: 'git-cl: No staged changes to unstage for these files.');
			return;
		}
		await workspace.refresh();
	} catch (error: unknown) {
		const verb = action === 'stage' ? 'stage' : 'unstage';
		vscode.window.showErrorMessage(`git-cl: Failed to ${verb} import-only files: ${messageOf(error)}`);
	}
}

function asImportOnlyGroupNode(value: unknown): ImportOnlyGroupEntry | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const node = value as Partial<ImportOnlyGroupEntry>;
	if (
		node.type !== 'importOnlyGroup' ||
		typeof node.repoRoot !== 'string' ||
		!Array.isArray(node.files) ||
		!node.files.every(filePath => typeof filePath === 'string') ||
		!node.owner ||
		typeof node.owner !== 'object' ||
		!('type' in node.owner) ||
		node.owner.type !== 'changelist' ||
		!('name' in node.owner) ||
		typeof node.owner.name !== 'string'
	) {
		return undefined;
	}
	return node as ImportOnlyGroupEntry;
}
