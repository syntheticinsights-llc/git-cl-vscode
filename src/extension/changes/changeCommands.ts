import * as vscode from 'vscode';
import { ChangeArea, ChangeEntry } from '../../core/git/changeStatus';
import { messageOf } from '../../core/errors';
import {
	stageChangeEntry,
	unstageAllStaged,
	unstageChangeEntry,
} from '../../core/staging/stagingOperations';
import { openChangeDiff } from '../diff/changesDiff';
import { ChangeFileNode } from './changeNodes';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';
import { ChangelistWorkspaces } from '../workspace/changelistWorkspaces';

interface ChangeTarget {
	workspace: ChangelistWorkspace;
	area: ChangeArea;
	entry: ChangeEntry;
}

export function registerChangeCommands(workspaces: ChangelistWorkspaces): vscode.Disposable[] {
	return [
		vscode.commands.registerCommand('git-cl.refreshChanges', async () => {
			await workspaces.getActiveWorkspace()?.refresh();
		}),
		vscode.commands.registerCommand('git-cl.openChangeDiff', async (...args: unknown[]) => {
			const target = resolveChangeTarget(workspaces, args[0]);
			if (!target) {
				return;
			}
			const preview = Boolean((args[1] as { preview?: boolean } | undefined)?.preview);
			try {
				await openChangeDiff(
					target.workspace.getGitRoot(),
					target.entry,
					target.area,
					{ preview }
				);
			} catch (error: unknown) {
				vscode.window.showErrorMessage(`git-cl: Failed to open diff: ${messageOf(error)}`);
			}
		}),
		vscode.commands.registerCommand('git-cl.stageChange', async (...args: unknown[]) => {
			const target = resolveChangeTarget(workspaces, args[0]);
			if (!target || target.area !== 'unstaged' || target.entry.kind === 'conflicted') {
				return;
			}
			try {
				await stageChangeEntry(target.workspace.getGitRoot(), target.entry);
				await target.workspace.refresh();
			} catch (error: unknown) {
				vscode.window.showErrorMessage(`git-cl: Failed to stage file: ${messageOf(error)}`);
			}
		}),
		vscode.commands.registerCommand('git-cl.unstageChange', async (...args: unknown[]) => {
			const target = resolveChangeTarget(workspaces, args[0]);
			if (!target || target.area !== 'staged' || target.entry.kind === 'conflicted') {
				return;
			}
			try {
				await unstageChangeEntry(target.workspace.getGitRoot(), target.entry);
				await target.workspace.refresh();
			} catch (error: unknown) {
				vscode.window.showErrorMessage(`git-cl: Failed to unstage file: ${messageOf(error)}`);
			}
		}),
		vscode.commands.registerCommand('git-cl.unstageAllChanges', async (...args: unknown[]) => {
			const target = resolveStagedSectionTarget(workspaces, args[0]);
			if (!target) {
				return;
			}
			try {
				await unstageAllStaged(target.getGitRoot());
				await target.refresh();
			} catch (error: unknown) {
				vscode.window.showErrorMessage(`git-cl: Failed to unstage all changes: ${messageOf(error)}`);
			}
		}),
	];
}

function resolveChangeTarget(workspaces: ChangelistWorkspaces, arg: unknown): ChangeTarget | undefined {
	if (!arg || typeof arg !== 'object') {
		return undefined;
	}
	const node = arg as Partial<ChangeFileNode>;
	if (
		node.type !== 'changeFile' ||
		typeof node.repoRoot !== 'string' ||
		(node.area !== 'staged' && node.area !== 'unstaged') ||
		!node.entry ||
		typeof node.entry.path !== 'string'
	) {
		return undefined;
	}
	const workspace = workspaces.getWorkspace(node.repoRoot);
	if (!workspace) {
		return undefined;
	}
	return { workspace, area: node.area, entry: node.entry };
}

function resolveStagedSectionTarget(
	workspaces: ChangelistWorkspaces,
	arg: unknown
): ChangelistWorkspace | undefined {
	if (!arg || typeof arg !== 'object') {
		return undefined;
	}
	const node = arg as { type?: unknown; repoRoot?: unknown; area?: unknown };
	if (node.type !== 'changesSection' || node.area !== 'staged' || typeof node.repoRoot !== 'string') {
		return undefined;
	}
	return workspaces.getWorkspace(node.repoRoot);
}
