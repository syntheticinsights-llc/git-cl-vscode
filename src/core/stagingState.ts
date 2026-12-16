import type { GitStatusMap } from './gitUtils';

export type FileStagingState = 'none' | 'unstaged' | 'staged' | 'partial' | 'conflict';

export interface StagingSummary {
	readonly total: number;
	/** Files whose every change is staged. */
	readonly staged: number;
	/** Files with both staged and unstaged changes; kept apart from [staged]. */
	readonly partial: number;
	readonly unstaged: number;
	readonly conflicts: number;
}

const UNMERGED_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

export function isConflictedStatus(code: string | undefined): boolean {
	return code !== undefined && UNMERGED_CODES.has(code);
}

export function statusHasStagedChanges(code: string | undefined): boolean {
	if (!code || code.length < 2 || isConflictedStatus(code)) {
		return false;
	}
	const index = code[0];
	return index !== ' ' && index !== '?' && index !== '!';
}

export function statusHasUnstagedChanges(code: string | undefined): boolean {
	if (!code || code.length < 2 || isConflictedStatus(code)) {
		return false;
	}
	const [index, worktree] = code;
	if (index === '?' || worktree === '?') {
		return true;
	}
	return worktree !== ' ' && worktree !== '!';
}

/** Classifies one visible row; a merged rename owns both its new and original paths. */
export function classifyStagingState(
	paths: readonly string[],
	status: GitStatusMap
): FileStagingState {
	let staged = false;
	let unstaged = false;
	for (const filePath of paths) {
		const code = status.get(filePath);
		if (isConflictedStatus(code)) {
			return 'conflict';
		}
		staged = staged || statusHasStagedChanges(code);
		unstaged = unstaged || statusHasUnstagedChanges(code);
	}
	if (staged && unstaged) {
		return 'partial';
	}
	if (staged) {
		return 'staged';
	}
	if (unstaged) {
		return 'unstaged';
	}
	return 'none';
}

export function summarizeStaging(
	visibleFiles: readonly string[],
	renames: ReadonlyMap<string, string>,
	status: GitStatusMap
): StagingSummary {
	let staged = 0;
	let partial = 0;
	let unstaged = 0;
	let conflicts = 0;
	for (const filePath of visibleFiles) {
		const origin = renames.get(filePath);
		const state = classifyStagingState(origin ? [filePath, origin] : [filePath], status);
		switch (state) {
			case 'staged': staged++; break;
			case 'partial': partial++; break;
			case 'unstaged': unstaged++; break;
			case 'conflict': conflicts++; break;
		}
	}
	return { total: visibleFiles.length, staged, partial, unstaged, conflicts };
}

export function formatStagingProgress(summary: StagingSummary): string {
	const parts = [`${summary.staged} of ${summary.total} staged`];
	if (summary.partial > 0) {
		parts.push(`${summary.partial} partial`);
	}
	return parts.join(' · ');
}

export function changelistFileContextValue(state: FileStagingState): string {
	switch (state) {
		case 'unstaged': return 'changelistFileStage';
		case 'staged': return 'changelistFileUnstage';
		case 'partial': return 'changelistFileStageUnstage';
		default: return 'changelistFile';
	}
}
