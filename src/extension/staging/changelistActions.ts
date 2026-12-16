import * as vscode from 'vscode';
import { ChangelistStore } from '../../core/changelists/changelistStore';
import { messageOf } from '../../core/errors';
import { stageStagingPaths, unstageStagingPaths } from '../../core/staging/stagingOperations';

/** One repository store plus a callback to redraw after staging changes. */
export interface ChangelistStagingTarget {
	gitRoot: string;
	store: ChangelistStore;
	/** Lets the caller redraw whatever it shows after data or the index changed. */
	onChanged?: () => Promise<void> | void;
}

/**
 * Stages every unstaged file change in a changelist, including untracked and
 * both sides of merged renames, without touching other paths. Refuses during
 * merge/rebase-style states or unresolved conflicts.
 */
export async function stageChangelist(target: ChangelistStagingTarget, name: string): Promise<boolean> {
	target.store.load();
	const files = target.store.getFiles(name);
	if (files.length === 0) {
		vscode.window.showInformationMessage(`git-cl: Changelist "${name}" is empty.`);
		return false;
	}
	try {
		const staged = await stageStagingPaths(target.gitRoot, files);
		if (staged.length === 0) {
			vscode.window.showInformationMessage(
				`git-cl: No unstaged changes to stage in changelist "${name}".`
			);
			return false;
		}
		await target.onChanged?.();
		return true;
	} catch (error: unknown) {
		vscode.window.showErrorMessage(`git-cl: Failed to stage files: ${messageOf(error)}`);
		return false;
	}
}

/** Unstages only the staged changes of files in a changelist, keeping the working tree intact. */
export async function unstageChangelist(target: ChangelistStagingTarget, name: string): Promise<boolean> {
	target.store.load();
	const files = target.store.getFiles(name);
	if (files.length === 0) {
		vscode.window.showInformationMessage(`git-cl: Changelist "${name}" is empty.`);
		return false;
	}
	try {
		const unstaged = await unstageStagingPaths(target.gitRoot, files);
		if (unstaged.length === 0) {
			vscode.window.showInformationMessage(
				`git-cl: No staged changes to unstage in changelist "${name}".`
			);
			return false;
		}
		await target.onChanged?.();
		return true;
	} catch (error: unknown) {
		vscode.window.showErrorMessage(`git-cl: Failed to unstage files: ${messageOf(error)}`);
		return false;
	}
}
