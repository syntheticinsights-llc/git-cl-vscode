import { sameChangesSnapshot, ChangesSnapshot } from '../../core/git/changeStatus';
import { GitStatusMap } from '../../core/git/gitUtils';
import { StashMetadata } from '../../core/changelists/stashStore';
import { LineStats } from '../../core/git/untrackedStats';

/** Snapshot of the cached data behind one repository's visible rows and files. */
export interface WorkspaceCaches {
	readonly gitStatus: GitStatusMap;
	readonly changes: ChangesSnapshot;
	readonly changesError: string | undefined;
	readonly changelists: Record<string, string[]>;
	readonly stashData: Record<string, StashMetadata>;
	readonly renames: ReadonlyMap<string, string>;
	readonly unassigned: readonly string[];
	readonly lineStats: ReadonlyMap<string, LineStats>;
}

/** Compares visible cache inputs so display-identical refreshes can stay silent. */
export function compareWorkspaceCaches(
	before: WorkspaceCaches,
	after: WorkspaceCaches
): { listDataChanged: boolean; filesDataChanged: boolean; changesDataChanged: boolean } {
	const changelistsChanged = !sameFileGroups(before.changelists, after.changelists);
	const stashChanged = !sameStashData(before.stashData, after.stashData);
	const renamesChanged = !sameStringMap(before.renames, after.renames);
	const lineStatsChanged = !sameLineStats(before.lineStats, after.lineStats);
	const unassignedChanged = !sameStringArray(before.unassigned, after.unassigned);
	const statusChanged = !sameStringMap(before.gitStatus, after.gitStatus);
	const listDataChanged =
		changelistsChanged || stashChanged || renamesChanged || lineStatsChanged || unassignedChanged;
	return {
		listDataChanged,
		filesDataChanged: listDataChanged || statusChanged,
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

function sameStashData(
	before: Record<string, StashMetadata>,
	after: Record<string, StashMetadata>
): boolean {
	const beforeKeys = Object.keys(before);
	const afterKeys = Object.keys(after);
	if (beforeKeys.length !== afterKeys.length) {
		return false;
	}
	for (let i = 0; i < beforeKeys.length; i++) {
		const key = beforeKeys[i];
		const oldMeta = before[key];
		const newMeta = after[key];
		if (
			key !== afterKeys[i] ||
			!newMeta ||
			oldMeta.source_branch !== newMeta.source_branch ||
			!sameStringArray(oldMeta.files, newMeta.files)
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
