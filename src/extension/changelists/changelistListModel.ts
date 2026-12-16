import { groupBySharedPrefix, PrefixGroupNode } from '../../core/changelists/prefixGrouping';
import { StashMetadata } from '../../core/changelists/stashStore';
import {
	ChangelistEntryNode,
	ChangelistGroupNode,
	ChangelistPrefixGroupNode,
	ChangelistRowNode,
	listNodeKey,
} from '../tree/treeNodes';

export interface ChangelistListData {
	readonly repoRoot: string;
	readonly changelistNames: readonly string[];
	readonly stashedChangelists: readonly { name: string; metadata: StashMetadata }[];
	readonly hasUnassigned: boolean;
	readonly groupByPrefix: boolean;
}

/** Builds the Changelists view rows for one repository, folding active names when grouping is on. */
export function buildChangelistGroupNodes(data: ChangelistListData): ChangelistGroupNode[] {
	const changelists = data.changelistNames
		.map((name): ChangelistRowNode => ({ type: 'changelist', repoRoot: data.repoRoot, name }));
	const activeNodes: ChangelistGroupNode[] = data.groupByPrefix
		? groupActiveChangelists(changelists, data.repoRoot)
		: changelists;
	const stashedNodes: ChangelistEntryNode[] = data.stashedChangelists
		.map(({ name, metadata }) => ({
			type: 'stashedChangelist',
			repoRoot: data.repoRoot,
			name,
			metadata,
		}));
	const nodes: ChangelistGroupNode[] = [...activeNodes, ...stashedNodes];
	if (data.hasUnassigned) {
		nodes.push({ type: 'unassignedSection', repoRoot: data.repoRoot });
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
		if (!old) {
			return node;
		}
		if (node.type === 'stashedChangelist' && old.type === 'stashedChangelist') {
			old.metadata = node.metadata;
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
