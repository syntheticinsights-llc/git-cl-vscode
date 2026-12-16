import * as vscode from 'vscode';
import * as path from 'path';
import { getGitStatus, getHeadFiles, revertFilesToHead } from '../../core/git/gitUtils';
import { HEAD_SCHEME } from '../diff/headContentProvider';
import { ChangelistWorkspaces } from '../workspace/changelistWorkspaces';
import {
	changelistTargetFromArg,
	pickChangelistTarget,
} from '../commandArgs';

export function registerGitCommands(workspaces: ChangelistWorkspaces): vscode.Disposable[] {
	return [
		vscode.commands.registerCommand(
			'git-cl.diffChangelist',
			async (...args: unknown[]) => {
				const target = changelistTargetFromArg(workspaces, args) ??
					await pickChangelistTarget(workspaces, 'diff');
				if (!target) {
					return;
				}
				const { workspace, name } = target;
				const gitRoot = workspace.getGitRoot();

				const store = workspace.getChangelistStore();
				store.load();
				const files = store.getFiles(name);
				if (files.length === 0) {
					vscode.window.showInformationMessage(`git-cl: Changelist "${name}" is empty.`);
					return;
				}

				let gitStatusMap: Map<string, string>;
				try {
					gitStatusMap = await getGitStatus(gitRoot);
				} catch {
					vscode.window.showErrorMessage('git-cl: Failed to read git status.');
					return;
				}

				let opened = 0;
				for (const filePath of files) {
					const status = gitStatusMap.get(filePath);
					const fileUri = vscode.Uri.file(path.join(gitRoot, filePath));
					const isUntracked = status === '??';
					const isDeleted = status !== undefined &&
						(status[1] === 'D' || (status[0] === 'D' && status[1] === ' '));

					if (isUntracked) {
						await vscode.commands.executeCommand('vscode.open', fileUri, {
							preview: false,
						});
					} else if (isDeleted) {
						const headUri = vscode.Uri.from({
							scheme: HEAD_SCHEME,
							path: `/${filePath}`,
							query: encodeURIComponent(gitRoot),
						});
						await vscode.commands.executeCommand('vscode.open', headUri, {
							preview: false,
						});
					} else if (status) {
						const headUri = vscode.Uri.from({
							scheme: HEAD_SCHEME,
							path: `/${filePath}`,
							query: encodeURIComponent(gitRoot),
						});
						await vscode.commands.executeCommand('vscode.diff',
							headUri,
							fileUri,
							`${path.basename(filePath)} (Working Tree)`,
							{ preview: false }
						);
					}

					opened++;
				}

				if (opened === 0) {
					vscode.window.showInformationMessage(
						`git-cl: No changed files to diff in changelist "${name}".`
					);
				}
			}
		),
		vscode.commands.registerCommand(
			'git-cl.checkoutChangelist',
			async (...args: unknown[]) => {
				const target = changelistTargetFromArg(workspaces, args) ??
					await pickChangelistTarget(workspaces, 'revert');
				if (!target) {
					return;
				}
				const { workspace, name } = target;
				const gitRoot = workspace.getGitRoot();

				const store = workspace.getChangelistStore();
				store.load();
				const files = store.getFiles(name);
				if (files.length === 0) {
					vscode.window.showInformationMessage(`git-cl: Changelist "${name}" is empty.`);
					return;
				}

				let gitStatusMap: Map<string, string>;
				try {
					gitStatusMap = await getGitStatus(gitRoot);
				} catch {
					vscode.window.showErrorMessage('git-cl: Failed to read git status.');
					return;
				}

				const changedFiles = files.filter(f => gitStatusMap.has(f));
				if (changedFiles.length === 0) {
					vscode.window.showInformationMessage(`git-cl: No changed files to revert in changelist "${name}".`);
					return;
				}

				const headFiles = await getHeadFiles(changedFiles, gitRoot);
				const newFileCount = changedFiles.filter(f => !headFiles.has(f)).length;
				const warningMessage = revertWarningMessage(name, changedFiles.length, newFileCount);

				const answer = await vscode.window.showWarningMessage(
					warningMessage,
					{ modal: true },
					'Revert',
					'Revert & Delete Changelist'
				);

				if (!answer) {
					return;
				}

				try {
					await revertFilesToHead(changedFiles, gitRoot, headFiles);
				} catch (e: unknown) {
					const msg = e instanceof Error ? e.message : String(e);
					vscode.window.showErrorMessage(`git-cl: Revert failed: ${msg}`);
					return;
				}

				if (answer === 'Revert & Delete Changelist') {
					try {
						await store.update(s => s.deleteChangelist(name));
					} catch (e: unknown) {
						const saveMsg = e instanceof Error ? e.message : String(e);
						vscode.window.showWarningMessage(`git-cl: Revert succeeded but failed to update changelist data: ${saveMsg}`);
					}
				}

				await workspace.refresh();
				vscode.window.showInformationMessage(
					`git-cl: Reverted ${changedFiles.length} file(s) in "${name}" to HEAD.`
				);
			}
		),
	];
}

function revertWarningMessage(name: string, totalCount: number, newFileCount: number): string {
	if (newFileCount === totalCount) {
		return `Delete ${newFileCount} new file(s) in changelist "${name}"? This cannot be undone.`;
	}
	if (newFileCount > 0) {
		return `Revert ${totalCount} file(s) in changelist "${name}" to HEAD (${newFileCount} new file(s) will be deleted)? This will discard all uncommitted changes and cannot be undone.`;
	}
	return `Revert ${totalCount} file(s) in changelist "${name}" to HEAD? This will discard all uncommitted changes and cannot be undone.`;
}
