import * as vscode from 'vscode';
import { validateChangelistName } from '../../core/changelists/changelistStore';
import { messageOf } from '../../core/errors';
import type { ArchiveEntry } from '../../core/changelists/archiveStore';
import { archiveNameExists, suggestArchiveName } from '../../core/changelists/archiveStore';
import {
	ArchiveDeleteScope,
	ArchiveEmptyChangelistError,
	ArchiveEmptySnapshotError,
	ArchiveNameConflictError,
	ArchiveNoChangesError,
	archiveChangelist,
	deleteArchive,
	fetchArchives,
	pushArchive,
	validateArchiveName,
} from '../../core/changelists/archiveOperations';
import {
	ArchiveRestoreConflictError,
	findRestoreRisks,
	restoreArchive,
} from '../../core/changelists/archiveRestore';
import { ArchiveStagedChangesError, ArchiveWorkspace } from '../../core/changelists/archivePaths';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';
import { ChangelistWorkspaces } from '../workspace/changelistWorkspaces';

function archiveWorkspace(workspace: ChangelistWorkspace): ArchiveWorkspace {
	return {
		changelistStore: workspace.getChangelistStore(),
		gitRoot: workspace.getGitRoot(),
	};
}

export async function archiveSingleChangelist(workspace: ChangelistWorkspace, name: string): Promise<boolean> {
	const gitRoot = workspace.getGitRoot();
	try {
		let archiveName = name;
		if (await archiveNameExists(gitRoot, archiveName)) {
			const renamed = await promptForArchiveName(workspace, name);
			if (!renamed) {
				return false;
			}
			archiveName = renamed;
		}
		await archiveChangelist(archiveWorkspace(workspace), name, archiveName);
		await workspace.refresh();
		return true;
	} catch (error: unknown) {
		if (error instanceof ArchiveEmptyChangelistError || error instanceof ArchiveNoChangesError) {
			vscode.window.showInformationMessage(`git-cl: ${error.message}`);
		} else if (error instanceof ArchiveNameConflictError || error instanceof ArchiveStagedChangesError || error instanceof ArchiveEmptySnapshotError) {
			vscode.window.showErrorMessage(`git-cl: ${error.message}`);
		} else {
			vscode.window.showErrorMessage(`git-cl: Failed to archive changelist: ${messageOf(error)}`);
		}
		return false;
	}
}

async function promptForArchiveName(workspace: ChangelistWorkspace, baseName: string): Promise<string | undefined> {
	const gitRoot = workspace.getGitRoot();
	const suggestion = await suggestArchiveName(gitRoot, baseName);
	const value = await vscode.window.showInputBox({
		prompt: `Archive branch "git-cl/${baseName}" already exists. Enter a new archive name`,
		value: suggestion,
		validateInput: async input => {
			const trimmed = input.trim();
			if (!trimmed) {
				return 'Archive name cannot be empty';
			}
			try {
				const validation = await validateArchiveName(trimmed, gitRoot);
				if (validation) {
					return validation;
				}
				return await archiveNameExists(gitRoot, trimmed)
					? `Archive "${trimmed}" already exists`
					: null;
			} catch (error: unknown) {
				return messageOf(error);
			}
		},
	});
	return value?.trim() || undefined;
}

export async function restoreArchivedEntry(
	workspaces: ChangelistWorkspaces,
	workspace: ChangelistWorkspace,
	entry: ArchiveEntry
): Promise<boolean> {
	try {
		const targetName = await chooseRestoreTargetName(workspace, entry);
		if (!targetName) {
			return false;
		}
		if (!await confirmRestoreRisks(workspace, entry)) {
			return false;
		}
		await restoreArchive(archiveWorkspace(workspace), entry, targetName);
		await workspace.refresh();
		workspaces.selectGroup({ repoRoot: workspace.getGitRoot(), type: 'changelist', name: targetName });
		vscode.window.showInformationMessage(`git-cl: Restored archive "${entry.name}" into changelist "${targetName}".`);
		return true;
	} catch (error: unknown) {
		if (error instanceof ArchiveRestoreConflictError) {
			const list = error.conflicts.slice(0, 10).join(', ');
			vscode.window.showErrorMessage(
				`git-cl: Restore cancelled; ${error.conflicts.length} conflicting file(s): ${list}${error.conflicts.length > 10 ? '…' : ''}`
			);
		} else if (error instanceof ArchiveStagedChangesError) {
			vscode.window.showErrorMessage(`git-cl: ${error.message}`);
		} else {
			vscode.window.showErrorMessage(`git-cl: Failed to restore archive: ${messageOf(error)}`);
		}
		return false;
	}
}

async function chooseRestoreTargetName(
	workspace: ChangelistWorkspace,
	entry: ArchiveEntry
): Promise<string | undefined> {
	const store = workspace.getChangelistStore();
	store.load();
	if (!store.getNames().includes(entry.name)) {
		return entry.name;
	}
	const choice = await vscode.window.showQuickPick([
		{ label: 'Merge into Existing Changelist', action: 'merge' as const, description: `Merge into "${entry.name}"` },
		{ label: 'Use New Changelist Name…', action: 'new' as const, description: 'Choose a different active changelist name' },
	], { placeHolder: `Changelist "${entry.name}" already exists` });
	if (!choice) {
		return undefined;
	}
	if (choice.action === 'merge') {
		return entry.name;
	}
	const suggestion = await suggestNewChangelistName(workspace, entry.name);
	const value = await vscode.window.showInputBox({
		prompt: 'Enter a new changelist name for the restored files',
		value: suggestion,
		validateInput: value => {
			const trimmed = value.trim();
			const nameError = validateChangelistName(trimmed);
			if (nameError) {
				return nameError;
			}
			store.load();
			return store.getNames().includes(trimmed) ? `Changelist "${trimmed}" already exists` : null;
		},
	});
	return value?.trim() || undefined;
}

async function suggestNewChangelistName(workspace: ChangelistWorkspace, base: string): Promise<string> {
	const store = workspace.getChangelistStore();
	let suffix = 2;
	for (;;) {
		store.load();
		const candidate = `${base}-${suffix}`;
		if (!store.getNames().includes(candidate)) {
			return candidate;
		}
		suffix++;
	}
}

async function confirmRestoreRisks(workspace: ChangelistWorkspace, entry: ArchiveEntry): Promise<boolean> {
	const warnings: string[] = [];
	try {
		const risks = await findRestoreRisks(archiveWorkspace(workspace), entry);
		if (risks.branchMismatch) {
			warnings.push(
				`Archive "${entry.name}" was created from branch "${risks.branchMismatch.sourceBranch}", but you are on "${risks.branchMismatch.currentBranch}".`
			);
		}
		if (risks.conflicts.length > 0) {
			const shown = risks.conflicts.slice(0, 8).join(', ');
			warnings.push(
				`${risks.conflicts.length} file(s) in archive "${entry.name}" have uncommitted changes in the working tree or index:\n${shown}${risks.conflicts.length > 8 ? '…' : ''}`
			);
		}
	} catch (error: unknown) {
		vscode.window.showErrorMessage(`git-cl: Failed to check restore risks: ${messageOf(error)}`);
		return false;
	}
	if (warnings.length === 0) {
		return true;
	}
	const answer = await vscode.window.showWarningMessage(
		`${warnings.join('\n\n')}\n\nRestoring may merge with local changes and will stop atomically on conflicts.`,
		{ modal: true },
		'Restore Anyway',
		'Cancel'
	);
	return answer === 'Restore Anyway';
}

export async function pushArchivedBranch(workspace: ChangelistWorkspace, name: string): Promise<boolean> {
	try {
		await pushArchive(workspace.getGitRoot(), name);
		await workspace.refresh();
		vscode.window.showInformationMessage(`git-cl: Pushed archive branch "git-cl/${name}".`);
		return true;
	} catch (error: unknown) {
		vscode.window.showErrorMessage(`git-cl: Failed to push archive: ${messageOf(error)}`);
		return false;
	}
}

export async function fetchArchivedBranches(workspace: ChangelistWorkspace): Promise<boolean> {
	try {
		await fetchArchives(workspace.getGitRoot());
		await workspace.refresh();
		vscode.window.showInformationMessage('git-cl: Fetched archive branches.');
		return true;
	} catch (error: unknown) {
		vscode.window.showErrorMessage(`git-cl: Failed to fetch archives: ${messageOf(error)}`);
		return false;
	}
}

export async function deleteArchivedBranch(workspace: ChangelistWorkspace, entry: ArchiveEntry): Promise<boolean> {
	const scope = await chooseDeleteScope(entry);
	if (!scope) {
		return false;
	}
	try {
		const remoteTarget = entry.remote && entry.remoteSha
			? { name: entry.remote, sha: entry.remoteSha }
			: undefined;
		await deleteArchive(workspace.getGitRoot(), entry.name, scope, remoteTarget);
		await workspace.refresh();
		const deletedRemote = scope === 'local' ? undefined : remoteTarget;
		vscode.window.showInformationMessage(
			deletedRemote
				? `git-cl: Deleted archive branch "${entry.name}" on "${deletedRemote.name}"${scope === 'both' ? ' and locally' : ''}.`
				: `git-cl: Deleted local archive branch "${entry.name}".`
		);
		return true;
	} catch (error: unknown) {
		vscode.window.showErrorMessage(`git-cl: Failed to delete archive: ${messageOf(error)}`);
		return false;
	}
}

async function chooseDeleteScope(entry: ArchiveEntry): Promise<ArchiveDeleteScope | undefined> {
	const branch = `git-cl/${entry.name}`;
	if (entry.syncState === 'local') {
		const answer = await vscode.window.showWarningMessage(
			`Delete local archive branch "${branch}"? This cannot be undone.`,
			{ modal: true },
			'Delete',
			'Cancel'
		);
		return answer === 'Delete' ? 'local' : undefined;
	}
	if (entry.syncState === 'remote') {
		const answer = await vscode.window.showWarningMessage(
			`Delete remote archive branch "${branch}"${entry.remote ? ` on "${entry.remote}"` : ''}? This cannot be undone.`,
			{ modal: true },
			'Delete',
			'Cancel'
		);
		return answer === 'Delete' ? 'remote' : undefined;
	}
	const divergedNote = entry.syncState === 'diverged'
		? ' The local and remote archive branches point to different commits.'
		: '';
	const answer = await vscode.window.showWarningMessage(
		`Delete archive branch "${branch}"?${divergedNote}`,
		{ modal: true },
		'Delete Local Only',
		'Delete Local and Remote',
		'Cancel'
	);
	if (answer === 'Delete Local Only') {
		return 'local';
	}
	if (answer === 'Delete Local and Remote') {
		return 'both';
	}
	return undefined;
}

export async function copyArchivedBranchName(name: string): Promise<void> {
	await vscode.env.clipboard.writeText(`git-cl/${name}`);
	vscode.window.showInformationMessage(`git-cl: Copied branch name "git-cl/${name}".`);
}
