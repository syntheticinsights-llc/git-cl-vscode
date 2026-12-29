import type { ChangelistFileNode, ChangelistGroupNode, FileScope, GroupRef } from './treeNodes';

/** Stable identity for a group inside one repository. */
export function groupRefKey(ref: GroupRef): string {
	return `${ref.repoRoot}::${serializeGroupRef(ref)}`;
}

/** Stable key for a prefix header, shared by its tree item id and expansion memory. */
export function prefixGroupKey(repoRoot: string, prefix: string): string {
	return `${repoRoot}::group:${prefix}`;
}

/** Stable key for the Archived section header. */
export function archivedSectionKey(repoRoot: string): string {
	return `${repoRoot}::archived`;
}

/** Stable key for the Import-only changes header of one group. */
export function importOnlyGroupKey(owner: GroupRef): string {
	return `${groupRefKey(owner)}::importOnly`;
}

/**
 * Tree item id for the import-only header. The default-state suffix changes when
 * the default flips between collapsed and expanded, so VS Code does not keep a
 * previously remembered collapsed row for the same id.
 */
export function importOnlyGroupItemId(owner: GroupRef, defaultExpanded: boolean): string {
	return `${importOnlyGroupKey(owner)}::${defaultExpanded ? 'all' : 'default'}`;
}

function scopedPrefix(repoRoot: string, scope?: FileScope): string {
	return scope === 'importOnly' ? `${repoRoot}::importOnly` : repoRoot;
}

/** Stable key for a folder row, shared by its tree item id and expansion memory. */
export function folderNodeKey(owner: GroupRef, folderPath: string, scope?: FileScope): string {
	return `${scopedPrefix(owner.repoRoot, scope)}::${serializeGroupRef(owner)}::folder:${folderPath}`;
}

/** Stable identity for a list row, prefix header or Archived section, matching its tree item id. */
export function listNodeKey(node: ChangelistGroupNode): string {
	if (node.type === 'prefixGroup') {
		return prefixGroupKey(node.repoRoot, node.prefix);
	}
	if (node.type === 'archivedSection') {
		return archivedSectionKey(node.repoRoot);
	}
	return groupRefKey(nodeRepoRef(node));
}

/** Stable identity for a file, folder, or import-only header row, matching its tree item id. */
export function fileNodeIdentity(node: ChangelistFileNode): string {
	switch (node.type) {
		case 'changelistFile':
			return `${scopedPrefix(node.repoRoot, node.scope)}::cl:${node.changelistName}:${node.filePath}`;
		case 'unassignedFile':
			return `${scopedPrefix(node.repoRoot, node.scope)}::unassigned:${node.filePath}`;
		case 'archiveFile':
			return `${node.repoRoot}::archive:${node.archiveName}:${node.filePath}`;
		case 'folder':
			return folderNodeKey(node.owner, node.folder.path, node.scope);
		case 'importOnlyGroup':
			return importOnlyGroupKey(node.owner);
	}
}

/** Compact form persisted in workspace state under a repository-specific key. */
export function serializeGroupRef(ref: GroupRef): string {
	switch (ref.type) {
		case 'changelist': return `cl:${ref.name}`;
		case 'unassigned': return 'unassigned';
		case 'archive': return `archive:${ref.name}`;
	}
}

export function parseGroupRef(repoRoot: string, raw: string): GroupRef | undefined {
	if (raw === 'unassigned') {
		return { repoRoot, type: 'unassigned' };
	}
	if (raw.startsWith('cl:')) {
		return { repoRoot, type: 'changelist', name: raw.slice(3) };
	}
	if (raw.startsWith('archive:')) {
		return { repoRoot, type: 'archive', name: raw.slice(8) };
	}
	return undefined;
}

export function sameGroupRef(a: GroupRef | undefined, b: GroupRef | undefined): boolean {
	if (!a || !b) {
		return a === b;
	}
	return groupRefKey(a) === groupRefKey(b);
}

function nodeRepoRef(node: Exclude<ChangelistGroupNode, { type: 'prefixGroup' } | { type: 'archivedSection' }>): GroupRef {
	switch (node.type) {
		case 'changelist': return { repoRoot: node.repoRoot, type: 'changelist', name: node.name };
		case 'archive': return { repoRoot: node.repoRoot, type: 'archive', name: node.name };
		case 'unassignedSection': return { repoRoot: node.repoRoot, type: 'unassigned' };
	}
}
