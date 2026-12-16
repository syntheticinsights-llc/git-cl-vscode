import * as vscode from 'vscode';
import { getGitStatus } from '../../core/git/gitUtils';
import { renderReviewPrompt } from '../../core/changelists/reviewPrompt';
import { editReviewTemplate, readReviewTemplate } from './reviewTemplate';
import { unstashSingleChangelist } from '../hiding/stashActions';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';
import { ChangelistWorkspaces } from '../workspace/changelistWorkspaces';
import {
	changelistOrStashTargetFromArg,
	changelistTargetFromArg,
	pickChangelistTarget,
} from '../commandArgs';

export function registerChangelistCommands(workspaces: ChangelistWorkspaces): vscode.Disposable[] {
	return [
		vscode.commands.registerCommand(
			'git-cl.deleteChangelist',
			async (...args: unknown[]) => {
				const target = changelistOrStashTargetFromArg(workspaces, args) ??
					await pickChangelistTarget(workspaces, 'disband');
				if (target) {
					await disbandChangelistWithConfirmation(
						target.workspace,
						target.workspace.getGitRoot(),
						target.name
					);
				}
			}
		),
		vscode.commands.registerCommand(
			'git-cl.deleteAllChangelists',
			async () => {
				const workspace = workspaces.getActiveWorkspace();
				if (workspace) {
					await disbandAllChangelists(workspace);
				}
			}
		),
		vscode.commands.registerCommand('git-cl.pruneChangelist', async (...args: unknown[]) => {
			const target = changelistTargetFromArg(workspaces, args) ??
				await pickChangelistTarget(workspaces, 'prune');
			if (!target) {
				return;
			}
			const prunedCount = await pruneWorkspace(target.workspace, [target.name]);
			if (prunedCount === undefined) {
				return;
			}
			if (prunedCount === 0) {
				vscode.window.showInformationMessage('git-cl: No unchanged files to prune.');
			} else {
				vscode.window.showInformationMessage(`git-cl: Pruned ${prunedCount} unchanged file(s).`);
			}
		}),
		vscode.commands.registerCommand('git-cl.pruneAllChangelists', async () => {
			const workspace = workspaces.getActiveWorkspace();
			if (!workspace) {
				return;
			}
			const prunedTotal = await pruneWorkspace(workspace);
			if (prunedTotal === undefined) {
				return;
			}
			if (prunedTotal === 0) {
				vscode.window.showInformationMessage('git-cl: No unchanged files to prune.');
			} else {
				vscode.window.showInformationMessage(`git-cl: Pruned ${prunedTotal} unchanged file(s).`);
			}
		}),
		vscode.commands.registerCommand('git-cl.copyFromChangelist', async (...args: unknown[]) => {
			const target = changelistTargetFromArg(workspaces, args) ??
				await pickChangelistTarget(workspaces, 'copy from');
			if (target) {
				await pickAndCopyFromChangelist(
					target.workspace,
					target.workspace.getGitRoot(),
					target.name
				);
			}
		}),
		vscode.commands.registerCommand('git-cl.editReviewTemplate', async () => {
			const workspace = workspaces.getActiveWorkspace();
			if (workspace) {
				await editReviewTemplate(workspace.getGitRoot());
			}
		}),
	];
}

/** Returns the number of pruned files, or undefined when git status could not be read. */
async function pruneWorkspace(
	workspace: ChangelistWorkspace,
	names?: string[]
): Promise<number | undefined> {
	const gitRoot = workspace.getGitRoot();
	let gitStatusMap: Map<string, string>;
	try {
		gitStatusMap = await getGitStatus(gitRoot);
	} catch {
		vscode.window.showErrorMessage('git-cl: Failed to read git status.');
		return undefined;
	}

	const prunedCount = await workspace.getChangelistStore().update(store => {
		const unchanged = store.findUnchangedFiles(gitStatusMap, names);
		let count = 0;
		for (const [name, files] of unchanged) {
			store.removeFiles(name, [...files]);
			count += files.length;
		}
		return count;
	});

	if (prunedCount > 0) {
		await workspace.refresh();
	}
	return prunedCount;
}

async function disbandAllChangelists(workspace: ChangelistWorkspace): Promise<void> {
	const store = workspace.getChangelistStore();
	store.load();
	const stashStore = workspace.getStashStore();
	stashStore.load();
	const names = store.getNames();
	const hiddenNames = stashStore.getNames();
	const totalNames = names.length + hiddenNames.length;
	if (totalNames === 0) {
		vscode.window.showInformationMessage('git-cl: No changelists to disband.');
		return;
	}

	const totalFiles = names.reduce((sum, name) => sum + store.getFiles(name).length, 0) +
		hiddenNames.reduce((sum, name) => sum + (stashStore.getStash(name)?.files.length ?? 0), 0);
	const hiddenNote = hiddenNames.length > 0 ? ' Hidden changes will be shown again first.' : '';
	const message = totalFiles > 0
		? `Disband all ${totalNames} changelist(s)? ${totalFiles} file(s) will be moved to Unassigned.${hiddenNote}`
		: `Disband all ${names.length} empty changelist(s)?`;

	const answer = await vscode.window.showWarningMessage(
		message,
		{ modal: true },
		'Disband All'
	);

	if (answer !== 'Disband All') {
		return;
	}

	const gitRoot = workspace.getGitRoot();
	for (const name of hiddenNames) {
		await unstashSingleChangelist(workspace, name, gitRoot, false);
	}
	try {
		await store.update(s => s.deleteAll());
	} catch (e: unknown) {
		const msg = e instanceof Error ? e.message : String(e);
		vscode.window.showErrorMessage(`git-cl: ${msg}`);
		return;
	}
	await workspace.refresh();
}

/** Lets the user pick what to copy from a changelist: its name or a review prompt for it. */
async function pickAndCopyFromChangelist(
	workspace: ChangelistWorkspace,
	gitRoot: string,
	name: string
): Promise<void> {
	const reviewPrompt = (): string => {
		const store = workspace.getChangelistStore();
		store.load();
		return renderReviewPrompt(readReviewTemplate(gitRoot), { changelist: name, files: store.getFiles(name) });
	};
	const choices = [
		{ label: '$(symbol-string) Copy Name', copied: 'Changelist name', text: () => name },
		{ label: '$(comment-discussion) Copy Review Prompt', copied: 'Review prompt', text: reviewPrompt },
	];

	const picked = await vscode.window.showQuickPick(choices, { placeHolder: `Copy from changelist "${name}"` });
	if (!picked) {
		return;
	}

	await vscode.env.clipboard.writeText(picked.text());
	vscode.window.showInformationMessage(`git-cl: ${picked.copied} copied to the clipboard.`);
}

/**
 * Disband a changelist after confirming with the user: its files move to
 * Unassigned with their changes kept. Hidden changes are shown again first.
 */
async function disbandChangelistWithConfirmation(
	workspace: ChangelistWorkspace,
	gitRoot: string,
	name: string
): Promise<void> {
	const store = workspace.getChangelistStore();
	store.load();
	const stashStore = workspace.getStashStore();
	stashStore.load();
	const hiddenFiles = stashStore.getStash(name)?.files;
	const files = hiddenFiles ?? store.getFiles(name);
	const hiddenNote = hiddenFiles ? ' Its hidden changes will be shown again first.' : '';

	const message = files.length > 0
		? `Disband changelist "${name}"? ${files.length} file(s) will be moved to Unassigned.${hiddenNote}`
		: `Disband empty changelist "${name}"?`;

	const answer = await vscode.window.showWarningMessage(
		message,
		{ modal: true },
		'Disband'
	);

	if (answer !== 'Disband') {
		return;
	}

	if (hiddenFiles && !await unstashSingleChangelist(workspace, name, gitRoot, false)) {
		return;
	}

	try {
		await store.update(s => s.deleteChangelist(name));
	} catch (e: unknown) {
		const msg = e instanceof Error ? e.message : String(e);
		vscode.window.showErrorMessage(`git-cl: ${msg}`);
		return;
	}

	await workspace.refresh();
}
