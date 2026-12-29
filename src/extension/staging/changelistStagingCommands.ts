import * as vscode from 'vscode';
import {
	ChangelistStagingTarget,
	stageChangelist,
	unstageChangelist,
} from './changelistActions';
import { messageOf } from '../../core/errors';
import { stageStagingPaths, unstageStagingPaths } from '../../core/staging/stagingOperations';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';
import { ChangelistWorkspaces } from '../workspace/changelistWorkspaces';
import { ChangelistFileNode, GroupRef } from '../tree/treeNodes';
import { ChangelistTarget, changelistTargetFromArg } from '../commandArgs';
import { applyToImportOnlyGroup } from './importOnlyGroupStaging';

type StagingAction = 'stage' | 'unstage';

type ChangelistFileEntry = Extract<ChangelistFileNode, { type: 'changelistFile' }>;

interface FileRowTarget {
	readonly workspace: ChangelistWorkspace;
	readonly name: string;
	readonly node: ChangelistFileEntry;
}

export function registerChangelistStagingCommands(
	workspaces: ChangelistWorkspaces
): vscode.Disposable[] {
	return [
		vscode.commands.registerCommand('git-cl.stageChangelist', (...args: unknown[]) =>
			applyChangelistAction(workspaces, args, 'stage')
		),
		vscode.commands.registerCommand('git-cl.unstageChangelist', (...args: unknown[]) =>
			applyChangelistAction(workspaces, args, 'unstage')
		),
		// VS Code passes the focused file or folder to title actions, even for whole-list commands.
		vscode.commands.registerCommand('git-cl.stageSelectedChangelist', () =>
			applyChangelistAction(workspaces, [], 'stage')
		),
		vscode.commands.registerCommand('git-cl.unstageSelectedChangelist', () =>
			applyChangelistAction(workspaces, [], 'unstage')
		),
		vscode.commands.registerCommand('git-cl.stageChangelistFile', (row: unknown) =>
			applyToChangelistFile(workspaces, row, 'stage')
		),
		vscode.commands.registerCommand('git-cl.unstageChangelistFile', (row: unknown) =>
			applyToChangelistFile(workspaces, row, 'unstage')
		),
		vscode.commands.registerCommand('git-cl.stageImportOnlyGroup', (row: unknown) =>
			applyToImportOnlyGroup(workspaces, row, 'stage')
		),
		vscode.commands.registerCommand('git-cl.unstageImportOnlyGroup', (row: unknown) =>
			applyToImportOnlyGroup(workspaces, row, 'unstage')
		),
	];
}

async function applyChangelistAction(
	workspaces: ChangelistWorkspaces,
	args: unknown[],
	action: StagingAction
): Promise<void> {
	const target = resolveChangelistTarget(workspaces, args);
	if (!target) {
		return;
	}
	const stagingTarget: ChangelistStagingTarget = {
		gitRoot: target.workspace.getGitRoot(),
		store: target.workspace.getChangelistStore(),
		onChanged: () => target.workspace.refresh(),
	};
	await (action === 'stage'
		? stageChangelist(stagingTarget, target.name)
		: unstageChangelist(stagingTarget, target.name));
}

/** A row argument targets that row; without one the selected changelist of the active repository is used. */
function resolveChangelistTarget(
	workspaces: ChangelistWorkspaces,
	args: unknown[]
): ChangelistTarget | undefined {
	if (args[0] !== undefined) {
		return changelistTargetFromArg(workspaces, args);
	}
	const workspace = workspaces.getActiveWorkspace();
	const selected = workspaces.getSelectedGroup();
	if (
		!workspace ||
		!selected ||
		selected.type !== 'changelist' ||
		selected.repoRoot !== workspace.getGitRoot()
	) {
		return undefined;
	}
	return { workspace, name: selected.name };
}

async function applyToChangelistFile(
	workspaces: ChangelistWorkspaces,
	row: unknown,
	action: StagingAction
): Promise<void> {
	const target = resolveFileRowTarget(workspaces, row);
	if (!target) {
		return;
	}
	const store = target.workspace.getChangelistStore();
	store.load();
	const files = store.getFiles(target.name);
	if (!files.includes(target.node.filePath)) {
		vscode.window.showErrorMessage(
			`git-cl: A file is no longer in changelist "${target.name}". Refresh and try again.`
		);
		return;
	}

	const group = changelistRef(target.workspace.getGitRoot(), target.name);
	const renames = target.workspace.getGroupRenames(group);
	const paths = [target.node.filePath];
	const origin = renames.get(target.node.filePath);
	if (origin && files.includes(origin)) {
		paths.push(origin);
	}

	try {
		const changed = action === 'stage'
			? await stageStagingPaths(target.workspace.getGitRoot(), paths)
			: await unstageStagingPaths(target.workspace.getGitRoot(), paths);
		if (changed.length === 0) {
			vscode.window.showInformationMessage(action === 'stage'
				? 'git-cl: No unstaged changes to stage for this file.'
				: 'git-cl: No staged changes to unstage for this file.');
			return;
		}
		await target.workspace.refresh();
	} catch (error: unknown) {
		const verb = action === 'stage' ? 'stage' : 'unstage';
		vscode.window.showErrorMessage(`git-cl: Failed to ${verb} file: ${messageOf(error)}`);
	}
}

function resolveFileRowTarget(
	workspaces: ChangelistWorkspaces,
	value: unknown
): FileRowTarget | undefined {
	const node = asChangelistFileNode(value);
	if (!node) {
		return undefined;
	}
	const workspace = workspaces.getWorkspace(node.repoRoot);
	return workspace ? { workspace, name: node.changelistName, node } : undefined;
}

function asChangelistFileNode(value: unknown): ChangelistFileEntry | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const node = value as Partial<ChangelistFileEntry>;
	if (
		node.type !== 'changelistFile' ||
		typeof node.repoRoot !== 'string' ||
		typeof node.filePath !== 'string' ||
		typeof node.changelistName !== 'string'
	) {
		return undefined;
	}
	return node as ChangelistFileEntry;
}

function changelistRef(repoRoot: string, name: string): GroupRef {
	return { repoRoot, type: 'changelist', name };
}
