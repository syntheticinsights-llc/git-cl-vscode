import type { ChangelistFileNode, ChangelistGroupNode, GroupRef } from './treeNodes';

/** Stable identity for a group inside one repository. */
export function groupRefKey(ref: GroupRef): string {
	return `${ref.repoRoot}::${serializeGroupRef(ref)}`;
}

/** Stable key for a prefix header, shared by its tree item id and expansion memory. */
export function prefixGroupKey(repoRoot: string, prefix: string): string {
	return `${repoRoot}::group:${prefix}`;
}

/** Stable key for a folder row, shared by its tree item id and expansion memory. */
export function folderNodeKey(owner: GroupRef, folderPath: string): string {
	return `${groupRefKey(owner)}::folder:${folderPath}`;
}

/** Stable identity for a list row or prefix header, matching its tree item id. */
export function listNodeKey(node: ChangelistGroupNode): string {
	return node.type === 'prefixGroup'
		? prefixGroupKey(node.repoRoot, node.prefix)
		: groupRefKey(nodeRepoRef(node));
}

/** Stable identity for a file or folder row, matching its tree item id. */
export function fileNodeIdentity(node: ChangelistFileNode): string {
	switch (node.type) {
		case 'changelistFile':
			return `${node.repoRoot}::cl:${node.changelistName}:${node.filePath}`;
		case 'unassignedFile':
			return `${node.repoRoot}::unassigned:${node.filePath}`;
		case 'stashedFile':
			return `${node.repoRoot}::stash:${node.stashName}:${node.filePath}`;
		case 'folder':
			return folderNodeKey(node.owner, node.folder.path);
	}
}

/** Compact form persisted in workspace state under a repository-specific key. */
export function serializeGroupRef(ref: GroupRef): string {
	switch (ref.type) {
		case 'changelist': return `cl:${ref.name}`;
		case 'unassigned': return 'unassigned';
		case 'stash': return `stash:${ref.name}`;
	}
}

export function parseGroupRef(repoRoot: string, raw: string): GroupRef | undefined {
	if (raw === 'unassigned') {
		return { repoRoot, type: 'unassigned' };
	}
	if (raw.startsWith('cl:')) {
		return { repoRoot, type: 'changelist', name: raw.slice(3) };
	}
	if (raw.startsWith('stash:')) {
		return { repoRoot, type: 'stash', name: raw.slice(6) };
	}
	return undefined;
}

export function sameGroupRef(a: GroupRef | undefined, b: GroupRef | undefined): boolean {
	if (!a || !b) {
		return a === b;
	}
	return groupRefKey(a) === groupRefKey(b);
}

function nodeRepoRef(node: Exclude<ChangelistGroupNode, { type: 'prefixGroup' }>): GroupRef {
	switch (node.type) {
		case 'changelist': return { repoRoot: node.repoRoot, type: 'changelist', name: node.name };
		case 'stashedChangelist': return { repoRoot: node.repoRoot, type: 'stash', name: node.name };
		case 'unassignedSection': return { repoRoot: node.repoRoot, type: 'unassigned' };
	}
}
