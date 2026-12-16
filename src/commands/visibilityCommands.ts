import * as vscode from 'vscode';
import { stashSingleChangelist, unstashSingleChangelist } from '../actions/stashActions';
import { ChangelistWorkspaces } from '../views/changelistWorkspaces';
import {
	changelistTargetFromArg,
	pickChangelistTarget,
	pickStashedChangelistTarget,
	stashTargetFromArg,
} from './commandArgs';

export function registerVisibilityCommands(workspaces: ChangelistWorkspaces): vscode.Disposable[] {
	return [
		vscode.commands.registerCommand('git-cl.hideChangelist', async (...args: unknown[]) => {
			const target = changelistTargetFromArg(workspaces, args) ??
				await pickChangelistTarget(workspaces, 'hide');
			if (!target) {
				return;
			}
			const { workspace, name } = target;
			if (await stashSingleChangelist(workspace, name, workspace.getGitRoot())) {
				await workspace.refresh();
			}
		}),
		vscode.commands.registerCommand('git-cl.showChangelist', async (...args: unknown[]) => {
			const target = stashTargetFromArg(workspaces, args) ??
				await pickStashedChangelistTarget(workspaces, 'show');
			if (!target) {
				return;
			}
			const { workspace, name } = target;
			if (await unstashSingleChangelist(workspace, name, workspace.getGitRoot(), false)) {
				await workspace.refresh();
			}
		}),
		vscode.commands.registerCommand(
			'git-cl.stashAllChangelists',
			async () => {
				const workspace = workspaces.getActiveWorkspace();
				if (!workspace) {
					return;
				}
				const gitRoot = workspace.getGitRoot();
				const store = workspace.getChangelistStore();
				store.load();
				const names = [...store.getNames()];

				if (names.length === 0) {
					vscode.window.showInformationMessage('git-cl: No changelists to stash.');
					return;
				}

				let stashedCount = 0;
				for (const name of names) {
					const success = await stashSingleChangelist(workspace, name, gitRoot);
					if (success) {
						stashedCount++;
					}
				}

				await workspace.refresh();
				if (stashedCount > 0) {
					vscode.window.showInformationMessage(
						`git-cl: Stashed ${stashedCount} changelist(s).`
					);
				}
			}
		),
		vscode.commands.registerCommand(
			'git-cl.unstashAllChangelists',
			async () => {
				const workspace = workspaces.getActiveWorkspace();
				if (!workspace) {
					return;
				}
				const gitRoot = workspace.getGitRoot();
				const stashStore = workspace.getStashStore();
				stashStore.load();
				const names = [...stashStore.getNames()];

				if (names.length === 0) {
					vscode.window.showInformationMessage('git-cl: No stashed changelists to unstash.');
					return;
				}

				let unstashedCount = 0;
				for (const name of names) {
					const success = await unstashSingleChangelist(workspace, name, gitRoot, false);
					if (success) {
						unstashedCount++;
					}
				}

				await workspace.refresh();
				if (unstashedCount > 0) {
					vscode.window.showInformationMessage(
						`git-cl: Unstashed ${unstashedCount} changelist(s).`
					);
				}
			}
		),
	];
}
