import * as path from 'path';
import { ChangelistStore } from '../core/changelists/changelistStore';
import { groupBySharedPrefix, PrefixGroupingNode } from '../core/changelists/prefixGrouping';
import { ArchiveSummary, listArchiveSummaries } from '../core/changelists/archiveStore';
import { unassignedFiles } from '../core/changelists/unassigned';
import { buildFileTree, FileTreeFolder } from '../core/fileTree';
import { ChangesSnapshot } from '../core/git/changeStatus';
import {
	detectSpecialGitState,
	getBranchSyncStatus,
	getCurrentBranch,
	getGitCommonDir,
	getGitStatusSnapshot,
	getHeadCommit,
	getWorkingTreeLineStats,
	GitStatusMap,
} from '../core/git/gitUtils';
import { ImportOnlyDetector } from '../core/git/importOnlyFiles';
import { detectRenamePairs } from '../core/git/renamePairing';
import { groupedRenames, visibleFiles } from '../core/git/renames';
import {
	statusHasStagedChanges,
	statusHasUnstagedChanges,
} from '../core/git/stagingState';
import { LineStats, getUntrackedLineStats } from '../core/git/untrackedStats';
import { readStagedSnapshot } from '../core/staging/stagedCommit';

export interface SnapshotRepoInfo {
	root: string;
	name: string;
	branch: string | null;
	head: string | null;
	specialState: string | null;
	upstream: string | null;
	ahead: number;
	behind: number;
	defaultRemote: string | null;
}

export interface SnapshotChangelist {
	name: string;
	files: string[];
	stagedCount: number;
	unstagedCount: number;
}

export interface SnapshotFileInfo {
	code: string;
	additions: number;
	deletions: number;
	renameFrom?: string;
	importOnly: boolean;
}

export interface SnapshotStaged {
	fingerprint: string;
	hasStaged: boolean;
	hasConflicts: boolean;
	files: string[];
}

export interface ChangelistSnapshot {
	repo: SnapshotRepoInfo;
	changelists: SnapshotChangelist[];
	prefixTree: PrefixGroupingNode<string>[];
	unassigned: string[];
	fileTreeByGroup: Record<string, FileTreeFolder>;
	files: Record<string, SnapshotFileInfo>;
	changes: ChangesSnapshot;
	stagedSnapshot: SnapshotStaged;
	archives: ArchiveSummary[];
}

export const UNASSIGNED_GROUP_KEY = '__unassigned__';

const importOnlyDetectors = new Map<string, ImportOnlyDetector>();

function importOnlyDetectorFor(gitRoot: string): ImportOnlyDetector {
	let detector = importOnlyDetectors.get(gitRoot);
	if (!detector) {
		detector = new ImportOnlyDetector();
		importOnlyDetectors.set(gitRoot, detector);
	}
	return detector;
}

function countStaging(
	files: readonly string[],
	renames: ReadonlyMap<string, string>,
	status: GitStatusMap
): { stagedCount: number; unstagedCount: number } {
	const grouped = groupedRenames(renames, files);
	let stagedCount = 0;
	let unstagedCount = 0;
	for (const filePath of visibleFiles(files, grouped)) {
		const origin = grouped.get(filePath);
		const paths = origin ? [filePath, origin] : [filePath];
		if (paths.some(item => statusHasStagedChanges(status.get(item)))) {
			stagedCount++;
		}
		if (paths.some(item => statusHasUnstagedChanges(status.get(item)))) {
			unstagedCount++;
		}
	}
	return { stagedCount, unstagedCount };
}

export async function buildSnapshot(gitRoot: string): Promise<ChangelistSnapshot> {
	const commonDir = await getGitCommonDir(gitRoot);
	const store = new ChangelistStore(gitRoot, commonDir);
	store.load();
	const changelistsData = store.getAll();

	const [archives, statusSnapshot, stagedSnapshot, headCommit, branch, specialState] = await Promise.all([
		listArchiveSummaries(gitRoot).catch(() => [] as ArchiveSummary[]),
		getGitStatusSnapshot(gitRoot),
		readStagedSnapshot(gitRoot),
		getHeadCommit(gitRoot),
		getCurrentBranch(gitRoot).catch(() => null),
		detectSpecialGitState(gitRoot).catch(() => undefined),
	]);
	const { status, renames, changes } = statusSnapshot;

	const assignedFiles = new Set<string>();
	for (const files of Object.values(changelistsData)) {
		for (const filePath of files) {
			assignedFiles.add(filePath);
		}
	}
	const unassigned = unassignedFiles(status.keys(), assignedFiles);
	const allActiveFiles = [...assignedFiles, ...unassigned];
	const untracked = allActiveFiles.filter(filePath => status.get(filePath) === '??');

	const [trackedStats, untrackedStats, pairing, syncStatus] = await Promise.all([
		getWorkingTreeLineStats(gitRoot).catch(() => new Map<string, LineStats>()),
		getUntrackedLineStats(gitRoot, untracked).catch(() => new Map<string, LineStats>()),
		detectRenamePairs(status, renames, gitRoot).catch(() => ({
			renames: new Map<string, string>(),
			lineStats: new Map<string, LineStats>(),
		})),
		getBranchSyncStatus(gitRoot, branch, headCommit).catch(() => ({
			upstream: null,
			ahead: 0,
			behind: 0,
			defaultRemote: null,
		})),
	]);

	const importOnly = await importOnlyDetectorFor(gitRoot).detect(gitRoot, headCommit, {
		activeFiles: allActiveFiles,
		gitStatus: status,
		renames,
		pairingRenames: pairing.renames,
	});

	const allRenames = new Map([...renames, ...pairing.renames]);
	const allLineStats = new Map([...trackedStats, ...untrackedStats, ...pairing.lineStats]);

	const names = store.getNames();
	const changelists: SnapshotChangelist[] = names.map(name => {
		const files = [...store.getFiles(name)];
		return { name, files, ...countStaging(files, allRenames, status) };
	});

	const fileTreeByGroup: Record<string, FileTreeFolder> = {};
	for (const name of names) {
		const files = store.getFiles(name);
		const grouped = groupedRenames(allRenames, files);
		fileTreeByGroup[name] = buildFileTree(visibleFiles(files, grouped), true);
	}
	fileTreeByGroup[UNASSIGNED_GROUP_KEY] = buildFileTree(
		visibleFiles(unassigned, groupedRenames(allRenames, unassigned)),
		true
	);

	const files: Record<string, SnapshotFileInfo> = {};
	for (const [filePath, code] of status) {
		const stats = allLineStats.get(filePath);
		const renameFrom = allRenames.get(filePath);
		files[filePath] = {
			code,
			additions: stats?.additions ?? 0,
			deletions: stats?.deletions ?? 0,
			...(renameFrom ? { renameFrom } : {}),
			importOnly: importOnly.has(filePath),
		};
	}

	return {
		repo: {
			root: gitRoot,
			name: path.basename(gitRoot),
			branch,
			head: headCommit,
			specialState: specialState ?? null,
			upstream: syncStatus.upstream,
			ahead: syncStatus.ahead,
			behind: syncStatus.behind,
			defaultRemote: syncStatus.defaultRemote,
		},
		changelists,
		prefixTree: groupBySharedPrefix(names, name => name),
		unassigned,
		fileTreeByGroup,
		files,
		changes,
		stagedSnapshot: {
			fingerprint: stagedSnapshot.fingerprint,
			hasStaged: stagedSnapshot.hasStaged,
			hasConflicts: stagedSnapshot.hasConflicts,
			files: [...stagedSnapshot.files],
		},
		archives,
	};
}
