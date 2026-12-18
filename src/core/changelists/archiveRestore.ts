import { validateChangelistName } from './changelistStore';
import { withLock } from '../lock';
import {
	detectSpecialGitState,
	getCurrentBranch,
	getGitStatusSnapshot,
	getHeadCommit,
} from '../git/gitUtils';
import { isConflictedStatus } from '../git/stagingState';
import { archiveRestoredPaths, getArchiveBaseCommit } from './archiveFiles';
import { ArchiveEntry } from './archiveStore';
import {
	captureArchiveBackup,
	disposeArchiveBackup,
	restoreArchiveBackup,
	WorkingTreeBackup,
	writeArchiveRecoveryManifest,
} from './archiveBackup';
import {
	ArchiveStagedChangesError,
	ArchiveWorkspace,
	assertSafeArchivePaths,
	errorMessage,
	hasAnyStagedChange,
} from './archivePaths';
import {
	captureWorkspaceFingerprint,
	clearIndexToHead,
	createOursCommit,
	ensureMergeWithinScope,
	mergeArchiveTree,
	writeMergedTree,
} from './archiveMerge';

export {
	ArchiveGitVersionError,
	ArchiveRestoreConflictError,
	createMergeTreeError,
	ensureMergeWithinScope,
} from './archiveMerge';

export interface RestoreBranchMismatch {
	readonly sourceBranch: string;
	readonly currentBranch: string;
}

export interface RestoreRisks {
	readonly conflicts: string[];
	readonly branchMismatch?: RestoreBranchMismatch;
}

export async function findRestoreRisks(workspace: ArchiveWorkspace, entry: ArchiveEntry): Promise<RestoreRisks> {
	const status = await getGitStatusSnapshot(workspace.gitRoot);
	const conflicts = archiveRestoredPaths(entry.files).filter(file => status.status.has(file));
	const currentBranch = (await getCurrentBranch(workspace.gitRoot)) ?? 'HEAD';
	const branchMismatch = entry.sourceBranch && entry.sourceBranch !== 'HEAD' && currentBranch !== entry.sourceBranch
		? { sourceBranch: entry.sourceBranch, currentBranch }
		: undefined;
	return { conflicts, ...(branchMismatch ? { branchMismatch } : {}) };
}

export function restoreArchive(
	workspace: ArchiveWorkspace,
	entry: ArchiveEntry,
	targetChangelistName?: string
): Promise<void> {
	return withLock(workspace.changelistStore.getGitCommonDir(), () =>
		restoreArchiveLocked(workspace, entry, targetChangelistName ?? entry.name)
	);
}

async function restoreArchiveLocked(
	workspace: ArchiveWorkspace,
	entry: ArchiveEntry,
	targetChangelistName: string
): Promise<void> {
	const { changelistStore: store, gitRoot } = workspace;
	const nameError = validateChangelistName(targetChangelistName);
	if (nameError) {
		throw new Error(nameError);
	}
	const specialState = await detectSpecialGitState(gitRoot);
	if (specialState) {
		throw new Error(`Cannot restore an archive while a ${specialState} is in progress.`);
	}
	const head = await getHeadCommit(gitRoot);
	if (!head) {
		throw new Error('Cannot restore an archive because the repository has no HEAD commit yet.');
	}
	const status = await getGitStatusSnapshot(gitRoot);
	for (const code of status.status.values()) {
		if (isConflictedStatus(code)) {
			throw new Error('Cannot restore an archive while there are unresolved conflicts.');
		}
	}
	const affectedPaths = archiveRestoredPaths(entry.files);
	const staged = affectedPaths.filter(file => hasAnyStagedChange(status.status.get(file)));
	if (staged.length > 0) {
		throw new ArchiveStagedChangesError(staged, 'restore');
	}
	assertSafeArchivePaths(gitRoot, affectedPaths);

	const baseCommit = await getArchiveBaseCommit(gitRoot, entry.commitSha);
	const fingerprint = await captureWorkspaceFingerprint(gitRoot, head, affectedPaths);
	const ours = await createOursCommit(gitRoot, head, affectedPaths);
	const mergedTree = await mergeArchiveTree(gitRoot, baseCommit, ours.commit, entry.commitSha);
	await ensureMergeWithinScope(gitRoot, ours.tree, mergedTree, affectedPaths);
	if (await captureWorkspaceFingerprint(gitRoot, head, affectedPaths) !== fingerprint) {
		throw new Error('The working tree or index changed while restoring the archive. Retry the restore.');
	}

	const captured = await captureArchiveBackup(gitRoot, affectedPaths);
	let backup: WorkingTreeBackup | undefined = captured.backup;
	const indexEntries = captured.indexEntries;
	let backupPreserved = false;
	try {
		await writeMergedTree(gitRoot, mergedTree, affectedPaths);
		await clearIndexToHead(gitRoot, affectedPaths);
		store.load();
		store.addFiles(targetChangelistName, affectedPaths);
		store.save();
		disposeArchiveBackup(backup);
		backup = undefined;
	} catch (error: unknown) {
		if (backup) {
			const activeBackup = backup;
			try {
				await restoreArchiveBackup(gitRoot, affectedPaths, activeBackup, indexEntries);
				disposeArchiveBackup(activeBackup);
				backup = undefined;
			} catch (rollbackError: unknown) {
				const failures = [`rollback failed: ${errorMessage(rollbackError)}`];
				try {
					writeArchiveRecoveryManifest(activeBackup, { gitRoot, files: affectedPaths, indexEntries });
				} catch (manifestError: unknown) {
					failures.push(`manifest: ${errorMessage(manifestError)}`);
				}
				backupPreserved = true;
				failures.push(`backup preserved at ${activeBackup.directory}`);
				throw new Error(`${errorMessage(error)} (${failures.join('; ')})`);
			}
		}
		throw error;
	} finally {
		if (backup && !backupPreserved) {
			disposeArchiveBackup(backup);
		}
	}
}
