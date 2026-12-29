import { sameChangesSnapshot, ChangesSnapshot } from '../../core/git/changeStatus';
import { GitStatusMap } from '../../core/git/gitUtils';
import type { ArchiveEntry } from '../../core/changelists/archiveStore';
import { LineStats } from '../../core/git/untrackedStats';

/** Snapshot of the cached data behind one repository's visible rows and files. */
export interface WorkspaceCaches {
	readonly gitStatus: GitStatusMap;
	readonly changes: ChangesSnapshot;
	readonly changesError: string | undefined;
	readonly changelists: Record<string, string[]>;
	readonly archives: readonly ArchiveEntry[];
	readonly renames: ReadonlyMap<string, string>;
	readonly unassigned: readonly string[];
	readonly lineStats: ReadonlyMap<string, LineStats>;
	readonly importOnly: ReadonlySet<string>;
}

/** Compares visible cache inputs so display-identical refreshes can stay silent. */
export function compareWorkspaceCaches(
	before: WorkspaceCaches,
	after: WorkspaceCaches
): { listDataChanged: boolean; filesDataChanged: boolean; changesDataChanged: boolean } {
	const changelistsChanged = !sameFileGroups(before.changelists, after.changelists);
	const archivesChanged = !sameArchives(before.archives, after.archives);
	const renamesChanged = !sameStringMap(before.renames, after.renames);
	const lineStatsChanged = !sameLineStats(before.lineStats, after.lineStats);
	const unassignedChanged = !sameStringArray(before.unassigned, after.unassigned);
	const statusChanged = !sameStringMap(before.gitStatus, after.gitStatus);
	const importOnlyChanged = !sameStringSet(before.importOnly, after.importOnly);
	const listDataChanged =
		changelistsChanged || archivesChanged || renamesChanged || lineStatsChanged || unassignedChanged;
	return {
		listDataChanged,
		filesDataChanged: listDataChanged || statusChanged || importOnlyChanged,
		changesDataChanged: before.changesError !== after.changesError ||
			!sameChangesSnapshot(before.changes, after.changes),
	};
}

function sameFileGroups(
	before: Record<string, string[]>,
	after: Record<string, string[]>
): boolean {
	const beforeKeys = Object.keys(before);
	const afterKeys = Object.keys(after);
	if (beforeKeys.length !== afterKeys.length) {
		return false;
	}
	for (let i = 0; i < beforeKeys.length; i++) {
		const key = beforeKeys[i];
		if (key !== afterKeys[i] || !sameStringArray(before[key], after[key])) {
			return false;
		}
	}
	return true;
}

function sameArchives(before: readonly ArchiveEntry[], after: readonly ArchiveEntry[]): boolean {
	if (before.length !== after.length) {
		return false;
	}
	for (let i = 0; i < before.length; i++) {
		const oldEntry = before[i];
		const newEntry = after[i];
		if (
			oldEntry.name !== newEntry.name ||
			oldEntry.syncState !== newEntry.syncState ||
			oldEntry.commitSha !== newEntry.commitSha ||
			oldEntry.sourceBranch !== newEntry.sourceBranch ||
			oldEntry.timestamp !== newEntry.timestamp ||
			oldEntry.remote !== newEntry.remote ||
			!sameArchiveFiles(oldEntry.files, newEntry.files)
		) {
			return false;
		}
	}
	return true;
}

function sameArchiveFiles(
	before: readonly ArchiveEntry['files'][number][],
	after: readonly ArchiveEntry['files'][number][]
): boolean {
	if (before.length !== after.length) {
		return false;
	}
	for (let i = 0; i < before.length; i++) {
		const a = before[i];
		const b = after[i];
		if (
			a.path !== b.path ||
			a.status !== b.status ||
			a.renamedFrom !== b.renamedFrom ||
			a.lineStats?.additions !== b.lineStats?.additions ||
			a.lineStats?.deletions !== b.lineStats?.deletions
		) {
			return false;
		}
	}
	return true;
}

function sameStringArray(before: readonly string[], after: readonly string[]): boolean {
	if (before.length !== after.length) {
		return false;
	}
	for (let i = 0; i < before.length; i++) {
		if (before[i] !== after[i]) {
			return false;
		}
	}
	return true;
}

function sameStringMap(
	before: ReadonlyMap<string, string>,
	after: ReadonlyMap<string, string>
): boolean {
	if (before.size !== after.size) {
		return false;
	}
	for (const [key, value] of before) {
		if (after.get(key) !== value) {
			return false;
		}
	}
	return true;
}

function sameLineStats(
	before: ReadonlyMap<string, LineStats>,
	after: ReadonlyMap<string, LineStats>
): boolean {
	if (before.size !== after.size) {
		return false;
	}
	for (const [key, value] of before) {
		const other = after.get(key);
		if (!other || other.additions !== value.additions || other.deletions !== value.deletions) {
			return false;
		}
	}
	return true;
}

function sameStringSet(before: ReadonlySet<string>, after: ReadonlySet<string>): boolean {
	if (before.size !== after.size) {
		return false;
	}
	for (const value of before) {
		if (!after.has(value)) {
			return false;
		}
	}
	return true;
}
