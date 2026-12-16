import * as fs from 'fs';
import * as path from 'path';
import { actionPathsFor, ChangeEntry } from '../git/changeStatus';
import { detectSpecialGitState, getGitStatus, GitStatusMap, runGit } from '../git/gitUtils';
import { readStagedSnapshot } from './stagedCommit';
import {
	isConflictedStatus,
	statusHasStagedChanges,
	statusHasUnstagedChanges,
} from '../git/stagingState';

const PATH_BATCH_SIZE = 200;

type IndexAction = 'stage' | 'unstage' | 'unstage all';

/**
 * Stages only the candidate paths that still have unstaged changes.
 * Paths are literal, so spaces, brackets, stars, newlines and leading dashes
 * never expand; a directory replacing a deleted file is refused instead of
 * being added recursively. Returns the paths actually passed to git.
 */
export async function stageStagingPaths(
	gitRoot: string,
	candidatePaths: readonly string[]
): Promise<string[]> {
	const targets = uniquePaths(candidatePaths);
	if (targets.length === 0) {
		return [];
	}
	const status = await getGitStatus(gitRoot);
	await assertIndexOperationAllowed(gitRoot, status, 'stage');
	const toStage = targets.filter(filePath => statusHasUnstagedChanges(status.get(filePath)));
	if (toStage.length === 0) {
		return [];
	}
	for (const filePath of toStage) {
		rejectDirectoryPath(gitRoot, filePath);
	}
	for (const batch of batches(toStage)) {
		await runGit(gitRoot, ['--literal-pathspecs', 'add', '-A', '--', ...batch]);
	}
	return toStage;
}

/**
 * Unstages only the candidate paths that have staged changes, leaving the
 * working tree and other changelists untouched.
 */
export async function unstageStagingPaths(
	gitRoot: string,
	candidatePaths: readonly string[]
): Promise<string[]> {
	const targets = uniquePaths(candidatePaths);
	if (targets.length === 0) {
		return [];
	}
	const status = await getGitStatus(gitRoot);
	await assertIndexOperationAllowed(gitRoot, status, 'unstage');
	const toUnstage = targets.filter(filePath => statusHasStagedChanges(status.get(filePath)));
	if (toUnstage.length === 0) {
		return [];
	}
	for (const batch of batches(toUnstage)) {
		await runGit(gitRoot, ['--literal-pathspecs', 'reset', 'HEAD', '--', ...batch]);
	}
	return toUnstage;
}

/** Stages one entry shown in the Changes view, keeping git's rename pairs together. */
export async function stageChangeEntry(gitRoot: string, entry: ChangeEntry): Promise<void> {
	await assertIndexOperationAllowed(gitRoot, await getGitStatus(gitRoot), 'stage');
	const paths = actionPathsFor(entry);
	if (entry.kind === 'untracked' || entry.kind === 'copied') {
		for (const filePath of paths) {
			rejectDirectoryPath(gitRoot, filePath);
		}
		await runGit(gitRoot, ['--literal-pathspecs', 'add', '--', ...paths]);
		return;
	}
	await runGit(gitRoot, ['--literal-pathspecs', 'add', '-u', '--', ...paths]);
}

/** Unstages one entry shown in the Changes view, keeping git's rename pairs together. */
export async function unstageChangeEntry(gitRoot: string, entry: ChangeEntry): Promise<void> {
	await assertIndexOperationAllowed(gitRoot, await getGitStatus(gitRoot), 'unstage');
	await runGit(gitRoot, ['--literal-pathspecs', 'reset', 'HEAD', '--', ...actionPathsFor(entry)]);
}

/** Unstages every staged path in the index without touching the working tree. */
export async function unstageAllStaged(gitRoot: string): Promise<void> {
	await assertIndexOperationAllowed(gitRoot, await getGitStatus(gitRoot), 'unstage all');
	const snapshot = await readStagedSnapshot(gitRoot);
	if (!snapshot.hasStaged) {
		return;
	}
	for (const batch of batches(snapshot.paths)) {
		await runGit(gitRoot, ['--literal-pathspecs', 'reset', 'HEAD', '--', ...batch]);
	}
}

async function assertIndexOperationAllowed(
	gitRoot: string,
	status: GitStatusMap,
	action: IndexAction
): Promise<void> {
	const state = await detectSpecialGitState(gitRoot);
	if (state) {
		throw new Error(`Cannot ${action} files while a ${state} is in progress.`);
	}
	for (const code of status.values()) {
		if (isConflictedStatus(code)) {
			throw new Error(`Cannot ${action} files while there are unresolved conflicts.`);
		}
	}
}

function rejectDirectoryPath(gitRoot: string, filePath: string): void {
	const fullPath = path.join(gitRoot, filePath);
	let stats: fs.Stats;
	try {
		stats = fs.lstatSync(fullPath);
	} catch {
		return;
	}
	if (stats.isDirectory()) {
		throw new Error(`"${filePath}" is now a directory; refresh before staging its files.`);
	}
}

function uniquePaths(paths: readonly string[]): string[] {
	const seen = new Set<string>();
	const unique: string[] = [];
	for (const filePath of paths) {
		if (!filePath || seen.has(filePath)) {
			continue;
		}
		seen.add(filePath);
		unique.push(filePath);
	}
	return unique;
}

function* batches(paths: readonly string[]): Generator<string[]> {
	for (let index = 0; index < paths.length; index += PATH_BATCH_SIZE) {
		yield paths.slice(index, index + PATH_BATCH_SIZE);
	}
}
