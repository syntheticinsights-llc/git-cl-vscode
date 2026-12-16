import { RepoRef } from '../workspace/workspaceRepos';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';

export interface RepositoryRowInfo {
	readonly layer: number;
	readonly description: string | undefined;
	readonly tooltip: string;
}

export interface RepositoryRowEntry {
	readonly repo: RepoRef;
	readonly row: RepositoryRowInfo;
}

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * Row copy and sort layer for one repository. Favorites lead, then repositories
 * with changelists, then those with only changed files, then clean repositories;
 * each layer orders by repository name so count changes never reshuffle a layer.
 */
export function describeRepositoryRow(
	repo: RepoRef,
	workspace: ChangelistWorkspace | undefined,
	favorite: boolean
): RepositoryRowInfo {
	const ready = workspace?.isReady() ?? false;
	const changelistCount = ready && workspace ? workspace.getChangelistCount() : 0;
	const changedFileCount = ready && workspace ? workspace.getChangedFileCount() : 0;
	let layer: number;
	if (favorite) {
		layer = 0;
	} else if (changelistCount > 0) {
		layer = 1;
	} else if (changedFileCount > 0) {
		layer = 2;
	} else {
		layer = 3;
	}
	const description = describeRow(ready, changelistCount, changedFileCount);
	const tooltip = formatTooltip(repo, ready, changelistCount, changedFileCount);
	return { layer, description, tooltip };
}

export function compareRepositoryRows(
	a: RepositoryRowEntry,
	b: RepositoryRowEntry
): number {
	if (a.row.layer !== b.row.layer) {
		return a.row.layer - b.row.layer;
	}
	return nameCollator.compare(a.repo.label, b.repo.label);
}

function describeRow(
	ready: boolean,
	changelistCount: number,
	changedFileCount: number
): string | undefined {
	if (!ready) {
		return undefined;
	}
	if (changelistCount > 0) {
		return formatCount(changelistCount, 'changelist', 'changelists');
	}
	if (changedFileCount > 0) {
		return formatCount(changedFileCount, 'file', 'files');
	}
	return undefined;
}

function formatTooltip(
	repo: RepoRef,
	ready: boolean,
	changelistCount: number,
	changedFileCount: number
): string {
	const lines = [repo.label];
	if (ready) {
		lines.push(
			`${formatCount(changelistCount, 'changelist', 'changelists')} · ` +
			formatCount(changedFileCount, 'file', 'files')
		);
	}
	lines.push(repo.root);
	return lines.join('\n');
}

function formatCount(count: number, singular: string, plural: string): string {
	return `${count} ${count === 1 ? singular : plural}`;
}
