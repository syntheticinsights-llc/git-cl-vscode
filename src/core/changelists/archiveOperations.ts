import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { validateChangelistName } from './changelistStore';
import { withLock } from '../lock';
import {
	detectSpecialGitState,
	getCurrentBranch,
	getGitStatusSnapshot,
	getHeadCommit,
	getHeadFiles,
	revertFilesToHead,
	runGit,
	runGitProcess,
	runGitWithEnv,
} from '../git/gitUtils';
import { isConflictedStatus } from '../git/stagingState';
import { ARCHIVE_BRANCH_PREFIX, archiveNameExists, readArchiveRefSet, resolveArchiveRemoteFromList } from './archiveStore';
import {
	batches,
	captureArchiveBackup,
	disposeArchiveBackup,
	restoreArchiveBackup,
	WorkingTreeBackup,
	writeArchiveRecoveryManifest,
} from './archiveBackup';
import {
	ArchiveWorkspace,
	ArchiveStagedChangesError,
	assertSafeArchivePaths,
	errorMessage,
	hasArchiveStagedLoss,
} from './archivePaths';

export class ArchiveEmptyChangelistError extends Error {
	constructor(name: string) {
		super(`Changelist "${name}" is empty.`);
		this.name = 'ArchiveEmptyChangelistError';
	}
}

export class ArchiveNoChangesError extends Error {
	constructor(name: string) {
		super(`No changed files to archive in changelist "${name}".`);
		this.name = 'ArchiveNoChangesError';
	}
}

export class ArchiveNameConflictError extends Error {
	constructor(name: string) {
		super(`Archive "${name}" already exists locally or on a remote.`);
		this.name = 'ArchiveNameConflictError';
	}
}

export class ArchiveEmptySnapshotError extends Error {
	constructor(name: string) {
		super(`Changelist "${name}" has no content different from HEAD to archive.`);
		this.name = 'ArchiveEmptySnapshotError';
	}
}

/** Validates a name for both changelist ownership and a Git branch ref under git-cl/. */
export async function validateArchiveName(name: string, gitRoot: string): Promise<string | null> {
	const basic = validateChangelistName(name);
	if (basic) {
		return basic;
	}
	const result = await runGitProcess(gitRoot, ['check-ref-format', `refs/heads/${ARCHIVE_BRANCH_PREFIX}${name}`]);
	return result.code === 0 ? null : 'Archive name is not a valid git branch name';
}

export function archiveChangelist(
	workspace: ArchiveWorkspace,
	changelistName: string,
	archiveName: string
): Promise<void> {
	return withLock(workspace.changelistStore.getGitCommonDir(), () =>
		archiveChangelistLocked(workspace, changelistName, archiveName)
	);
}

async function archiveChangelistLocked(
	workspace: ArchiveWorkspace,
	changelistName: string,
	archiveName: string
): Promise<void> {
	const { changelistStore: store, gitRoot } = workspace;
	const nameError = await validateArchiveName(archiveName, gitRoot);
	if (nameError) {
		throw new Error(nameError);
	}
	const head = await getHeadCommit(gitRoot);
	if (!head) {
		throw new Error('Cannot archive without a HEAD commit.');
	}
	const specialState = await detectSpecialGitState(gitRoot);
	if (specialState) {
		throw new Error(`Cannot archive while a ${specialState} is in progress.`);
	}
	const snapshot = await getGitStatusSnapshot(gitRoot);
	for (const code of snapshot.status.values()) {
		if (isConflictedStatus(code)) {
			throw new Error('Cannot archive while there are unresolved conflicts.');
		}
	}

	store.load();
	const files = store.getFiles(changelistName);
	if (files.length === 0) {
		throw new ArchiveEmptyChangelistError(changelistName);
	}
	const changed = files.filter(file => snapshot.status.has(file));
	if (changed.length === 0) {
		throw new ArchiveNoChangesError(changelistName);
	}
	const stagedLoss = changed.filter(file => hasArchiveStagedLoss(snapshot.status.get(file)));
	if (stagedLoss.length > 0) {
		throw new ArchiveStagedChangesError(stagedLoss, 'archive');
	}
	if (await archiveNameExists(gitRoot, archiveName)) {
		throw new ArchiveNameConflictError(archiveName);
	}
	assertSafeArchivePaths(gitRoot, changed);

	const refName = `refs/heads/${ARCHIVE_BRANCH_PREFIX}${archiveName}`;
	const sourceBranch = (await getCurrentBranch(gitRoot)) ?? 'HEAD';
	let tempDir: string | undefined;
	let createdCommit: string | undefined;
	let backup: WorkingTreeBackup | undefined;
	let indexEntries: Buffer | undefined;
	let backupPreserved = false;

	try {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-cl-archive-index-'));
		const env = { GIT_INDEX_FILE: path.join(tempDir, 'index') };
		await runGitWithEnv(gitRoot, ['read-tree', 'HEAD'], env);

		const existing: string[] = [];
		const absent: string[] = [];
		for (const filePath of changed) {
			let stats: fs.Stats;
			try {
				stats = fs.lstatSync(path.join(gitRoot, filePath));
			} catch {
				absent.push(filePath);
				continue;
			}
			if (!stats.isFile() && !stats.isSymbolicLink()) {
				throw new Error(`"${filePath}" is not a regular file or symbolic link.`);
			}
			existing.push(filePath);
		}
		for (const batch of batches(existing)) {
			await runGitWithEnv(gitRoot, ['--literal-pathspecs', 'add', '--', ...batch], env);
		}
		for (const batch of batches(absent)) {
			await runGitWithEnv(gitRoot, ['--literal-pathspecs', 'rm', '--cached', '-f', '--ignore-unmatch', '-q', '--', ...batch], env);
		}
		const tree = (await runGitWithEnv(gitRoot, ['write-tree'], env)).trim();
		const headTree = (await runGit(gitRoot, ['rev-parse', `${head}^{tree}`])).trim();
		if (tree === headTree) {
			throw new ArchiveEmptySnapshotError(changelistName);
		}
		const message = `git-cl archive: ${archiveName}\n\nSource-Branch: ${sourceBranch}`;
		const commit = (await runGit(gitRoot, ['commit-tree', tree, '-p', head, '-m', message])).trim();
		await runGit(gitRoot, ['update-ref', refName, commit, '0'.repeat(commit.length)]);
		createdCommit = commit;

		const captured = await captureArchiveBackup(gitRoot, changed);
		backup = captured.backup;
		indexEntries = captured.indexEntries;
		const headFiles = await getHeadFiles(changed, gitRoot);
		await revertFilesToHead(changed, gitRoot, headFiles);
		store.load();
		store.deleteChangelist(changelistName);
		store.save();
		disposeArchiveBackup(backup);
		backup = undefined;
	} catch (error: unknown) {
		const failures: string[] = [];
		if (backup && indexEntries) {
			const activeBackup = backup;
			try {
				await restoreArchiveBackup(gitRoot, changed, activeBackup, indexEntries);
				disposeArchiveBackup(activeBackup);
				backup = undefined;
			} catch (rollbackError: unknown) {
				failures.push(`workspace/index: ${errorMessage(rollbackError)}`);
				try {
					writeArchiveRecoveryManifest(activeBackup, {
						gitRoot,
						files: changed,
						indexEntries,
						...(createdCommit ? { preservedRef: refName } : {}),
					});
				} catch (manifestError: unknown) {
					failures.push(`manifest: ${errorMessage(manifestError)}`);
				}
				backupPreserved = true;
				failures.push(`backup preserved at ${activeBackup.directory}`);
			}
		}
		if (createdCommit) {
			if (backupPreserved) {
				failures.push(`archive ref ${refName} kept`);
			} else {
				try {
					await runGit(gitRoot, ['update-ref', '-d', refName, createdCommit]);
				} catch (rollbackError: unknown) {
					failures.push(`ref ${refName}: ${errorMessage(rollbackError)}; archive ref ${refName} kept`);
				}
			}
		}
		if (failures.length === 0 && error instanceof ArchiveEmptySnapshotError) {
			throw error;
		}
		const detail = failures.length > 0 ? ` (rollback failed: ${failures.join('; ')})` : '';
		throw new Error(`Failed to archive changelist "${changelistName}": ${errorMessage(error)}${detail}`);
	} finally {
		if (tempDir) {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
		if (backup && !backupPreserved) {
			disposeArchiveBackup(backup);
		}
	}
}

export async function pushArchive(gitRoot: string, archiveName: string): Promise<void> {
	const refs = await readArchiveRefSet(gitRoot);
	const local = refs.local.get(archiveName);
	if (!local) {
		throw new Error(`No local archive branch "${archiveName}" to push.`);
	}
	const remote = resolveArchiveRemoteFromList(refs.remotes);
	if (!remote) {
		throw new Error(noRemoteMessage(refs.remotes));
	}
	const branch = `${ARCHIVE_BRANCH_PREFIX}${archiveName}`;
	const ref = `refs/heads/${branch}`;
	const remoteHead = await runGit(gitRoot, ['ls-remote', '--heads', remote, ref]);
	if (remoteHead.trim()) {
		throw new Error(`Remote archive branch "${branch}" already exists on "${remote}".`);
	}
	try {
		await runGit(gitRoot, ['push', `--force-with-lease=${ref}:`, remote, `${ref}:${ref}`]);
	} catch (error: unknown) {
		const message = errorMessage(error);
		if (/stale info|rejected|fetch first/i.test(message)) {
			throw new Error(`Remote archive branch "${branch}" already exists or changed on "${remote}": ${message}`);
		}
		throw error;
	}
}

export async function fetchArchives(gitRoot: string): Promise<void> {
	const refs = await readArchiveRefSet(gitRoot);
	const remote = resolveArchiveRemoteFromList(refs.remotes);
	if (!remote) {
		throw new Error(noRemoteMessage(refs.remotes));
	}
	await runGit(gitRoot, ['fetch', remote, '--prune']);
}

export type ArchiveDeleteScope = 'local' | 'remote' | 'both';

export interface ArchiveRemoteTarget {
	readonly name: string;
	readonly sha: string;
}

export async function deleteArchive(
	gitRoot: string,
	archiveName: string,
	scope: ArchiveDeleteScope,
	remoteTarget?: ArchiveRemoteTarget
): Promise<void> {
	const refs = await readArchiveRefSet(gitRoot);
	const resolvedRemote = resolveArchiveRemoteFromList(refs.remotes);
	const local = refs.local.get(archiveName);
	const remoteRefs = resolvedRemote ? refs.remote.get(resolvedRemote) : undefined;
	const remote = resolvedRemote ? remoteRefs?.get(archiveName) : undefined;
	const branch = `${ARCHIVE_BRANCH_PREFIX}${archiveName}`;
	const ref = `refs/heads/${branch}`;
	const needsLocal = scope === 'local' || scope === 'both';
	const needsRemote = scope === 'remote' || scope === 'both';
	if (needsLocal && !local) {
		throw new Error(`No local archive branch "${archiveName}" to delete.`);
	}
	if (needsRemote) {
		if (!remote || !resolvedRemote) {
			throw new Error(`No remote archive branch "${archiveName}" to delete.`);
		}
		if (!remoteTarget) {
			throw new Error(`Refusing to delete remote archive branch "${branch}" without the confirmed remote name and commit.`);
		}
		if (remoteTarget.name !== resolvedRemote) {
			throw new Error(`Remote archive branch "${branch}" was confirmed on "${remoteTarget.name}", but the repository remote is "${resolvedRemote}".`);
		}
	}
	if (needsRemote && remoteTarget) {
		try {
			await runGit(gitRoot, ['push', `--force-with-lease=${ref}:${remoteTarget.sha}`, remoteTarget.name, `:${ref}`]);
		} catch (error: unknown) {
			throw new Error(
				`Failed to delete remote archive branch "${branch}" on "${remoteTarget.name}"; local archive branch was kept: ${errorMessage(error)}`
			);
		}
		try {
			await runGit(gitRoot, ['update-ref', '-d', `refs/remotes/${remoteTarget.name}/${branch}`]);
		} catch {
			// The push already updated or deleted the tracking ref on most Git versions.
		}
	}
	if (needsLocal) {
		try {
			await runGit(gitRoot, ['branch', '-D', branch]);
		} catch (error: unknown) {
			if (needsRemote && remoteTarget) {
				throw new Error(
					`Deleted remote archive branch "${branch}" on "${remoteTarget.name}", but deleting the local branch failed: ${errorMessage(error)}`
				);
			}
			throw error;
		}
	}
}

function noRemoteMessage(remotes: readonly string[]): string {
	if (remotes.length === 0) {
		return 'No Git remote configured for archive branches.';
	}
	return 'Multiple Git remotes exist without "origin"; configure origin before pushing or fetching archives.';
}
