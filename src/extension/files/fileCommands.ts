import * as vscode from 'vscode';
import { openWorkingTreeDiff } from '../diff/workingTreeDiff';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';
import { ChangelistWorkspaces } from '../workspace/changelistWorkspaces';
import {
	pickChangelist,
	pickWorkspace,
	resolveFilePathFromArg,
	resolveFilePaths,
	resolveFilePathsFromChangelists,
	treeNodeRepoRootFromArgs,
} from '../commandArgs';

export function registerFileCommands(workspaces: ChangelistWorkspaces): vscode.Disposable[] {
	return [
		vscode.commands.registerCommand(
			'git-cl.addToChangelist',
			async (...args: unknown[]) => {
				const workspace = await resolveAddWorkspace(workspaces, args);
				if (!workspace) {
					return;
				}
				const gitRoot = workspace.getGitRoot();
				const filePaths = await resolveFilePaths(gitRoot, args);
				if (!filePaths || filePaths.length === 0) {
					return;
				}

				const changelistName = await pickChangelist(workspace);
				if (!changelistName) {
					return;
				}

				await workspace.assignFiles(changelistName, filePaths);
			}
		),
		vscode.commands.registerCommand(
			'git-cl.removeFromChangelist',
			async (...args: unknown[]) => {
				const repoRoot = treeNodeRepoRootFromArgs(args);
				const workspace = repoRoot
					? workspaces.getWorkspace(repoRoot)
					: await pickWorkspace(workspaces, 'Select repository to remove files from');
				if (!workspace) {
					return;
				}
				const filePaths = await resolveFilePathsFromChangelists(workspace, args);
				if (!filePaths || filePaths.length === 0) {
					return;
				}

				try {
					await workspace.removeFiles(filePaths);
				} catch (e: unknown) {
					const msg = e instanceof Error ? e.message : String(e);
					vscode.window.showErrorMessage(`git-cl: ${msg}`);
				}
			}
		),
		vscode.commands.registerCommand(
			'git-cl.openFileDiff',
			async (...args: unknown[]) => {
				const repoRoot = treeNodeRepoRootFromArgs(args);
				const workspace = repoRoot ? workspaces.getWorkspace(repoRoot) : undefined;
				if (!workspace) {
					return;
				}
				const gitRoot = workspace.getGitRoot();
				const filePath = resolveFilePathFromArg(gitRoot, args[0]);
				if (!filePath) {
					return;
				}

				const renamedFrom = (args[0] as { renamedFrom?: string } | undefined)?.renamedFrom;
				const preview = Boolean((args[1] as { preview?: boolean } | undefined)?.preview);
				const state = workspace.getFileDiffState(filePath, renamedFrom);
				try {
					await openWorkingTreeDiff(gitRoot, filePath, renamedFrom, { preview, state });
				} catch (e: unknown) {
					const msg = e instanceof Error ? e.message : String(e);
					vscode.window.showErrorMessage(`git-cl: Failed to open diff: ${msg}`);
				}
			}
		),
	];
}

/** Resolves the repository owning the file(s) being added, or prompts when invoked from the palette. */
async function resolveAddWorkspace(
	workspaces: ChangelistWorkspaces,
	args: unknown[]
): Promise<ChangelistWorkspace | undefined> {
	const resourceUri = firstResourceUri(args);
	if (resourceUri) {
		return workspaces.resolveWorkspaceForPath(resourceUri.fsPath);
	}
	const repoRoot = treeNodeRepoRootFromArgs(args);
	if (repoRoot) {
		return workspaces.getWorkspace(repoRoot);
	}
	return pickWorkspace(workspaces, 'Select repository to add files from');
}

function firstResourceUri(args: unknown[]): vscode.Uri | undefined {
	const candidate = args.length >= 2 && Array.isArray(args[1]) ? args[1][0] : args[0];
	if (candidate && typeof candidate === 'object' && 'resourceUri' in candidate) {
		return (candidate as vscode.SourceControlResourceState).resourceUri;
	}
	return undefined;
}
