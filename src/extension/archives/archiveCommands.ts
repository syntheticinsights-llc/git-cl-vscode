import * as vscode from 'vscode';
import { messageOf } from '../../core/errors';
import type { ArchiveEntry } from '../../core/changelists/archiveStore';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';
import { ChangelistWorkspaces } from '../workspace/changelistWorkspaces';
import { archiveTargetFromArg, changelistTargetFromArg, pickArchiveTarget, pickChangelistTarget, pickWorkspace } from '../commandArgs';
import { openArchiveFileDiff } from '../diff/archiveDiff';
import { ChangelistFileNode } from '../tree/treeNodes';
import {
	archiveSingleChangelist,
	copyArchivedBranchName,
	deleteArchivedBranch,
	fetchArchivedBranches,
	pushArchivedBranch,
	restoreArchivedEntry,
} from './archiveActions';

export function registerArchiveCommands(workspaces: ChangelistWorkspaces): vscode.Disposable[] {
	return [
		vscode.commands.registerCommand('git-cl.archiveChangelist', async (...args: unknown[]) => {
			const target = changelistTargetFromArg(workspaces, args) ?? await pickChangelistTarget(workspaces, 'archive');
			if (target) {
				await archiveSingleChangelist(target.workspace, target.name);
			}
		}),
		vscode.commands.registerCommand('git-cl.pushArchivedBranch', async (...args: unknown[]) => {
			const target = await resolveArchiveTarget(workspaces, args, 'push');
			if (target) {
				await pushArchivedBranch(target.workspace, target.entry.name);
			}
		}),
		vscode.commands.registerCommand('git-cl.fetchArchivedBranches', async () => {
			const workspace = workspaces.getActiveWorkspace() ??
				await pickWorkspace(workspaces, 'Select repository to fetch archive branches');
			if (workspace) {
				await fetchArchivedBranches(workspace);
			}
		}),
		vscode.commands.registerCommand('git-cl.restoreArchivedBranch', async (...args: unknown[]) => {
			const target = await resolveArchiveTarget(workspaces, args, 'restore');
			if (target) {
				await restoreArchivedEntry(workspaces, target.workspace, target.entry);
			}
		}),
		vscode.commands.registerCommand('git-cl.deleteArchivedBranch', async (...args: unknown[]) => {
			const target = await resolveArchiveTarget(workspaces, args, 'delete');
			if (target) {
				await deleteArchivedBranch(target.workspace, target.entry);
			}
		}),
		vscode.commands.registerCommand('git-cl.copyArchivedBranchName', async (...args: unknown[]) => {
			const target = await resolveArchiveTarget(workspaces, args, 'copy branch name for');
			if (target) {
				await copyArchivedBranchName(target.entry.name);
			}
		}),
		vscode.commands.registerCommand('git-cl.openArchiveFileDiff', async (...args: unknown[]) => {
			const node = args[0] as Partial<ChangelistFileNode> | undefined;
			if (!node || node.type !== 'archiveFile' || !node.repoRoot || !node.archiveName || !node.filePath) {
				return;
			}
			const workspace = workspaces.getWorkspace(node.repoRoot);
			const entry = workspace?.getArchive(node.archiveName);
			const file = entry?.files.find(candidate => candidate.path === node.filePath);
			if (!workspace || !entry || !file) {
				vscode.window.showErrorMessage('git-cl: Archived file is no longer available. Refresh and try again.');
				return;
			}
			const preview = Boolean((args[1] as { preview?: boolean } | undefined)?.preview);
			try {
				await openArchiveFileDiff(workspace.getGitRoot(), entry, file, { preview });
			} catch (error: unknown) {
				vscode.window.showErrorMessage(`git-cl: Failed to open archive diff: ${messageOf(error)}`);
			}
		}),
	];
}

async function resolveArchiveTarget(
	workspaces: ChangelistWorkspaces,
	args: unknown[],
	action: string
): Promise<{ workspace: ChangelistWorkspace; entry: ArchiveEntry } | undefined> {
	const target = archiveTargetFromArg(workspaces, args) ?? await pickArchiveTarget(workspaces, action);
	if (!target) {
		return undefined;
	}
	const entry = target.workspace.getArchive(target.name);
	if (!entry) {
		vscode.window.showErrorMessage(`git-cl: Archive "${target.name}" is no longer available. Refresh and try again.`);
		return undefined;
	}
	return { workspace: target.workspace, entry };
}
