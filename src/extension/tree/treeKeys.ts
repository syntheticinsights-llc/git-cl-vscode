import type { ChangelistFileNode, ChangelistGroupNode, GroupRef } from './treeNodes';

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

/** Stable key for a folder row, shared by its tree item id and expansion memory. */
export function folderNodeKey(owner: GroupRef, folderPath: string): string {
	return `${groupRefKey(owner)}::folder:${folderPath}`;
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

/** Stable identity for a file or folder row, matching its tree item id. */
export function fileNodeIdentity(node: ChangelistFileNode): string {
	switch (node.type) {
		case 'changelistFile':
			return `${node.repoRoot}::cl:${node.changelistName}:${node.filePath}`;
		case 'unassignedFile':
			return `${node.repoRoot}::unassigned:${node.filePath}`;
		case 'archiveFile':
			return `${node.repoRoot}::archive:${node.archiveName}:${node.filePath}`;
		case 'folder':
			return folderNodeKey(node.owner, node.folder.path);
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
