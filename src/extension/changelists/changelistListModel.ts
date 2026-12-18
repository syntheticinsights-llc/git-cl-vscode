import { groupBySharedPrefix, PrefixGroupNode } from '../../core/changelists/prefixGrouping';
import type { ArchiveEntry } from '../../core/changelists/archiveStore';
import {
	ArchiveRowNode,
	ArchivedSectionNode,
	ChangelistGroupNode,
	ChangelistPrefixGroupNode,
	ChangelistRowNode,
	listNodeKey,
} from '../tree/treeNodes';

export interface ChangelistListData {
	readonly repoRoot: string;
	readonly changelistNames: readonly string[];
	readonly archives: readonly ArchiveEntry[];
	readonly hasUnassigned: boolean;
	readonly groupByPrefix: boolean;
}

/** Builds the Changelists view rows for one repository: active, Unassigned, then Archived. */
export function buildChangelistGroupNodes(data: ChangelistListData): ChangelistGroupNode[] {
	const changelists = data.changelistNames
		.map((name): ChangelistRowNode => ({ type: 'changelist', repoRoot: data.repoRoot, name }));
	const activeNodes: ChangelistGroupNode[] = data.groupByPrefix
		? groupActiveChangelists(changelists, data.repoRoot)
		: changelists;
	const nodes: ChangelistGroupNode[] = [...activeNodes];
	if (data.hasUnassigned) {
		nodes.push({ type: 'unassignedSection', repoRoot: data.repoRoot });
	}
	if (data.archives.length > 0) {
		const archives = data.archives.map((entry): ArchiveRowNode => ({
			type: 'archive',
			repoRoot: data.repoRoot,
			name: entry.name,
			entry,
		}));
		const section: ArchivedSectionNode = {
			type: 'archivedSection',
			repoRoot: data.repoRoot,
			archives,
		};
		nodes.push(section);
	}
	return nodes;
}

/** Groups lead the list so they read as blocks, with the flat rows kept beneath them. */
function groupActiveChangelists(
	changelists: readonly ChangelistRowNode[],
	repoRoot: string
): ChangelistGroupNode[] {
	const groups: ChangelistGroupNode[] = [];
	const flat: ChangelistGroupNode[] = [];
	for (const grouping of groupBySharedPrefix(changelists, node => node.name)) {
		if (grouping.type === 'group') {
			groups.push(asPrefixGroup(grouping, repoRoot));
		} else {
			flat.push(grouping.item);
		}
	}
	return [...groups, ...flat];
}

function asPrefixGroup(
	group: PrefixGroupNode<ChangelistRowNode>,
	repoRoot: string
): ChangelistPrefixGroupNode {
	return {
		type: 'prefixGroup',
		repoRoot,
		prefix: group.prefix,
		members: group.children.map(child =>
			child.type === 'group'
				? asPrefixGroup(child, repoRoot)
				: { ...child.item, prefix: group.prefix }
		),
	};
}

/** Reuses previous node objects for unchanged identities so tree item refreshes keep working. */
export function reconcileGroupNodes(
	previous: readonly ChangelistGroupNode[],
	next: readonly ChangelistGroupNode[]
): ChangelistGroupNode[] {
	const oldByKey = new Map<string, ChangelistGroupNode>();
	const collect = (nodes: readonly ChangelistGroupNode[]): void => {
		for (const node of nodes) {
			oldByKey.set(listNodeKey(node), node);
			if (node.type === 'prefixGroup') {
				collect(node.members);
			} else if (node.type === 'archivedSection') {
				collect(node.archives);
			}
		}
	};
	collect(previous);

	const reuse = (node: ChangelistGroupNode): ChangelistGroupNode => {
		const old = oldByKey.get(listNodeKey(node));
		if (node.type === 'prefixGroup') {
			const members = node.members.map(reuse);
			if (old?.type === 'prefixGroup') {
				old.members = members;
				return old;
			}
			return { ...node, members };
		}
		if (node.type === 'archivedSection') {
			const archives = node.archives.map(reuse) as ArchiveRowNode[];
			if (old?.type === 'archivedSection') {
				old.archives = archives;
				return old;
			}
			return { ...node, archives };
		}
		if (!old) {
			return node;
		}
		if (node.type === 'archive' && old.type === 'archive') {
			old.entry = node.entry;
		} else if (node.type === 'changelist' && old.type === 'changelist') {
			if (node.prefix === undefined) {
				delete old.prefix;
			} else {
				old.prefix = node.prefix;
			}
		}
		return old;
	};

	return next.map(reuse);
}

/** Hover text for an archived branch, naming only the refs that actually exist. */
export function formatArchiveTooltip(entry: ArchiveEntry): string {
	const lines: string[] = [];
	if (entry.sourceBranch) {
		lines.push(`Source branch: ${entry.sourceBranch}`);
	}
	lines.push(`Archived: ${formatArchiveTimestamp(entry.timestamp)}`);
	if (entry.localSha) {
		lines.push(`Branch: refs/heads/git-cl/${entry.name}`);
	}
	if (entry.remoteSha && entry.remote) {
		lines.push(`Remote: ${entry.remote} (refs/remotes/${entry.remote}/git-cl/${entry.name})`);
	}
	lines.push(`State: ${entry.syncState}`);
	return lines.join('\n');
}

function formatArchiveTimestamp(timestamp: string): string {
	const date = new Date(timestamp);
	return Number.isNaN(date.getTime()) ? (timestamp || 'unknown time') : date.toLocaleString();
}
