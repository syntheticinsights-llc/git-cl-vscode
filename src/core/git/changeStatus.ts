import { isConflictedStatus } from './stagingState';

export type ChangeArea = 'staged' | 'unstaged';

export type ChangeKind =
	| 'modified'
	| 'added'
	| 'deleted'
	| 'renamed'
	| 'copied'
	| 'typechange'
	| 'untracked'
	| 'conflicted';

/** One file change on one side of the git index. */
export interface ChangeEntry {
	readonly path: string;
	/** Original path reported by git itself for a rename or copy. */
	readonly origPath?: string;
	readonly kind: ChangeKind;
	/** Git's status letter for this side (`M`, `A`, `D`, `R`, `C`, `T`, `?`, or `U` for conflicts). */
	readonly status: string;
}

/** The real index split into HEAD→index and index→working-tree changes. */
export interface ChangesSnapshot {
	readonly staged: readonly ChangeEntry[];
	readonly unstaged: readonly ChangeEntry[];
}

export function emptyChangesSnapshot(): ChangesSnapshot {
	return { staged: [], unstaged: [] };
}

/**
 * Parses the same `git status --porcelain -z` output used by [parsePorcelainStatus],
 * but keeps both sides of each entry so partially staged files appear in both
 * lists. Unlike the changelist status map, git's own rename origins stay paired
 * only with the side git reported them on; custom rename pairing is view-only.
 */
export function parsePorcelainChanges(output: string): ChangesSnapshot {
	const staged: ChangeEntry[] = [];
	const unstaged: ChangeEntry[] = [];
	const parts = output.split('\0');
	for (let index = 0; index < parts.length; index++) {
		const entry = parts[index];
		if (entry.length < 4) {
			continue;
		}
		const x = entry[0];
		const y = entry[1];
		const path = entry.substring(3);
		const hasOrigin = x === 'R' || x === 'C' || y === 'R' || y === 'C';
		const origin = hasOrigin ? parts[++index] : undefined;

		if (isConflictedStatus(x + y)) {
			unstaged.push({ path, kind: 'conflicted', status: 'U' });
			continue;
		}
		if (x === '?' && y === '?') {
			unstaged.push({ path, kind: 'untracked', status: '?' });
			continue;
		}
		if (x !== ' ' && x !== '?') {
			staged.push(makeEntry(path, origin, x, x === 'R' || x === 'C'));
		}
		if (y !== ' ' && y !== '?') {
			unstaged.push(makeEntry(path, origin, y, y === 'R' || y === 'C'));
		}
	}
	return { staged, unstaged };
}

/** Paths a single stage/unstage action must pass together so a git rename moves as one unit. */
export function actionPathsFor(entry: ChangeEntry): string[] {
	if (entry.kind === 'renamed' && entry.origPath && entry.origPath !== entry.path) {
		return [entry.path, entry.origPath];
	}
	return [entry.path];
}

export function sameChangesSnapshot(before: ChangesSnapshot, after: ChangesSnapshot): boolean {
	return sameEntries(before.staged, after.staged) && sameEntries(before.unstaged, after.unstaged);
}

function makeEntry(path: string, origin: string | undefined, status: string, usesOrigin: boolean): ChangeEntry {
	const kind = kindOf(status);
	const renameOrigin = usesOrigin && origin ? origin : undefined;
	return renameOrigin === undefined
		? { path, kind, status }
		: { path, origPath: renameOrigin, kind, status };
}

function kindOf(status: string): ChangeKind {
	switch (status) {
		case 'M': return 'modified';
		case 'A': return 'added';
		case 'D': return 'deleted';
		case 'R': return 'renamed';
		case 'C': return 'copied';
		case 'T': return 'typechange';
		default: return 'modified';
	}
}

function sameEntries(before: readonly ChangeEntry[], after: readonly ChangeEntry[]): boolean {
	if (before.length !== after.length) {
		return false;
	}
	for (let index = 0; index < before.length; index++) {
		const a = before[index];
		const b = after[index];
		if (
			a.path !== b.path ||
			a.origPath !== b.origPath ||
			a.kind !== b.kind ||
			a.status !== b.status
		) {
			return false;
		}
	}
	return true;
}
