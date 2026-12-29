import * as path from 'path';
import { collectFiles, dirname, FileTreeFolder } from '../../core/fileTree';
import type { ArchiveEntry } from '../../core/changelists/archiveStore';
import type { ArchiveFileStatus } from '../../core/changelists/archiveFiles';
import { LineStats } from '../../core/git/untrackedStats';

/** Custom MIME type shared between the files view (drag source) and changelists view (drop target). */
export const FILE_DRAG_MIME = 'application/vnd.code.tree.git-cl.files';

/** Identifies which group of files is selected or owns a folder/file node. */
export type GroupRef =
	| { repoRoot: string; type: 'changelist'; name: string }
	| { repoRoot: string; type: 'unassigned' }
	| { repoRoot: string; type: 'archive'; name: string };

/** A visible changelist row; `prefix` is the nearest header it sits under, if any. */
export interface ChangelistRowNode {
	type: 'changelist';
	repoRoot: string;
	name: string;
	prefix?: string;
}

/** One archived branch row under the Archived section. */
export interface ArchiveRowNode {
	type: 'archive';
	repoRoot: string;
	name: string;
	entry: ArchiveEntry;
}

/** Collapsible section folding all archived branches; hidden when empty. */
export interface ArchivedSectionNode {
	type: 'archivedSection';
	repoRoot: string;
	archives: readonly ArchiveRowNode[];
}

/** A changelist row, an archived branch row, or the Unassigned row. */
export type ChangelistEntryNode =
	| ChangelistRowNode
	| ArchiveRowNode
	| { type: 'unassignedSection'; repoRoot: string };

/** Collapsible header folding changelists that share a name prefix; headers may nest. */
export interface ChangelistPrefixGroupNode {
	type: 'prefixGroup';
	repoRoot: string;
	prefix: string;
	members: readonly ChangelistGroupNode[];
}

/** Entries rendered inside one repository (flat, inside prefix groups, or under Archived). */
export type ChangelistGroupNode = ChangelistEntryNode | ChangelistPrefixGroupNode | ArchivedSectionNode;

/** Separates the identical folder/file paths shown inside the Import-only changes group. */
export type FileScope = 'importOnly';

/** File and folder entries rendered in the Files view for the selected group. */
export type ChangelistFileNode =
	| { type: 'changelistFile'; repoRoot: string; filePath: string; changelistName: string; renamedFrom?: string; scope?: FileScope }
	| { type: 'unassignedFile'; repoRoot: string; filePath: string; renamedFrom?: string; scope?: FileScope }
	| { type: 'archiveFile'; repoRoot: string; filePath: string; archiveName: string; renamedFrom?: string }
	| { type: 'folder'; repoRoot: string; owner: GroupRef; folder: FileTreeFolder; renames: ReadonlyMap<string, string>; scope?: FileScope }
	| { type: 'importOnlyGroup'; repoRoot: string; owner: GroupRef; files: string[]; renames: ReadonlyMap<string, string> };

export type TreeNode = ChangelistGroupNode | ChangelistFileNode;

export function isEntryNode(node: TreeNode): node is ChangelistEntryNode {
	return node.type === 'changelist' ||
		node.type === 'archive' ||
		node.type === 'unassignedSection';
}

/** Entries a node stands for: itself, every row of Archived, or every entry under a prefix group. */
export function entriesOf(node: ChangelistGroupNode): readonly ChangelistEntryNode[] {
	if (node.type === 'prefixGroup') {
		return node.members.flatMap(entriesOf);
	}
	if (node.type === 'archivedSection') {
		return node.archives;
	}
	return [node];
}

export function groupRefOf(node: ChangelistEntryNode): GroupRef {
	switch (node.type) {
		case 'changelist': return { repoRoot: node.repoRoot, type: 'changelist', name: node.name };
		case 'archive': return { repoRoot: node.repoRoot, type: 'archive', name: node.name };
		case 'unassignedSection': return { repoRoot: node.repoRoot, type: 'unassigned' };
	}
}

export {
	fileNodeIdentity,
	folderNodeKey,
	groupRefKey,
	importOnlyGroupItemId,
	importOnlyGroupKey,
	listNodeKey,
	parseGroupRef,
	prefixGroupKey,
	sameGroupRef,
	serializeGroupRef,
} from './treeKeys';

export function groupLabel(ref: GroupRef): string {
	switch (ref.type) {
		case 'changelist': return ref.name;
		case 'archive': return ref.name;
		case 'unassigned': return 'Unassigned';
	}
}

export function folderContextValue(owner: GroupRef): string {
	switch (owner.type) {
		case 'changelist': return 'changelistFolder';
		case 'unassigned': return 'unassignedFolder';
		case 'archive': return 'archiveFolder';
	}
}

/** Expands folder and group nodes into the file nodes they contain; other nodes pass through. */
export function expandFolderNodes(nodes: readonly TreeNode[]): TreeNode[] {
	return nodes.flatMap<TreeNode>(node => {
		if (node.type === 'importOnlyGroup') {
			return node.files.map(filePath =>
				fileNodeFor(node.owner, filePath, node.renames.get(filePath), 'importOnly')
			);
		}
		if (node.type !== 'folder') {
			return [node];
		}
		return collectFiles(node.folder).map(filePath =>
			fileNodeFor(node.owner, filePath, node.renames.get(filePath), node.scope)
		);
	});
}

/** Every repository path a file node stands for: a merged rename covers both its new and original path. */
export function nodeFilePaths(node: TreeNode): string[] {
	if (node.type !== 'changelistFile' && node.type !== 'unassignedFile') {
		return [];
	}
	return node.renamedFrom ? [node.filePath, node.renamedFrom] : [node.filePath];
}

export function fileNodeFor(
	owner: GroupRef,
	filePath: string,
	renamedFrom?: string,
	scope?: FileScope
): ChangelistFileNode {
	switch (owner.type) {
		case 'changelist':
			return { type: 'changelistFile', repoRoot: owner.repoRoot, filePath, changelistName: owner.name, renamedFrom, scope };
		case 'unassigned':
			return { type: 'unassignedFile', repoRoot: owner.repoRoot, filePath, renamedFrom, scope };
		case 'archive':
			return { type: 'archiveFile', repoRoot: owner.repoRoot, filePath, archiveName: owner.name, renamedFrom };
	}
}

export function isContainerFileNode(
	node: ChangelistFileNode
): node is Extract<ChangelistFileNode, { type: 'folder' | 'importOnlyGroup' }> {
	return node.type === 'folder' || node.type === 'importOnlyGroup';
}

export function renameDescription(filePath: string, renamedFrom: string): string {
	return dirname(filePath) === dirname(renamedFrom) ? `← ${path.posix.basename(renamedFrom)}` : `← ${renamedFrom}`;
}

export function formatLineStats(stats: LineStats | undefined): string | undefined {
	if (!stats || (stats.additions === 0 && stats.deletions === 0)) {
		return undefined;
	}
	const parts: string[] = [];
	if (stats.additions > 0) {
		parts.push(`+${stats.additions}`);
	}
	if (stats.deletions > 0) {
		parts.push(`-${stats.deletions}`);
	}
	return parts.join(' ');
}

export function formatGroupDescription(fileCount: number, stats?: LineStats, suffix?: string): string {
	const countText = `${fileCount} ${fileCount === 1 ? 'file' : 'files'}`;
	const parts = [countText, formatLineStats(stats), suffix].filter((p): p is string => Boolean(p));
	return parts.join(' · ');
}

export function formatArchiveFileDescription(
	filePath: string,
	status: ArchiveFileStatus,
	stats: LineStats | undefined,
	renamedFrom?: string,
	folderHint?: string
): string | undefined {
	const parts = [
		folderHint,
		status,
		renamedFrom ? renameDescription(filePath, renamedFrom) : undefined,
		formatLineStats(stats),
	].filter((p): p is string => Boolean(p));
	return parts.join(' · ') || undefined;
}

export function formatPrefixGroupDescription(
	changelistCount: number,
	fileCount: number,
	stats?: LineStats
): string {
	const countText = `${changelistCount} ${changelistCount === 1 ? 'changelist' : 'changelists'}`;
	return [countText, formatGroupDescription(fileCount, stats)].join(' · ');
}

/** Drops the shared prefix from a grouped row's label; an empty remainder keeps the full name. */
export function prefixGroupChildLabel(prefix: string, name: string): string {
	if (!name.startsWith(`${prefix}-`)) {
		return name;
	}
	return name.slice(prefix.length + 1) || name;
}
