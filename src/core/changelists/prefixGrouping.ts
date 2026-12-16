/**
 * Folds items whose names share a leading run of dash-separated segments under
 * headers that may nest one level deep — the numbered steps of one task, or its
 * handoff documents, read as a family instead of a long flat run of siblings.
 */

/** Minimum shared leading segments before an outermost header may stand. */
const MIN_SHARED_SEGMENTS = 2;

/** Deepest nesting of headers: a group inside a group, never more. */
const MAX_GROUP_LEVELS = 2;

export type PrefixGroupingNode<T> =
	| { type: 'group'; prefix: string; children: PrefixGroupingNode<T>[] }
	| { type: 'item'; item: T };

/** The `group` variant, for callers converting a whole grouping tree. */
export type PrefixGroupNode<T> = Extract<PrefixGroupingNode<T>, { type: 'group' }>;

interface NamedEntry<T> {
	readonly item: T;
	readonly segments: readonly string[];
	readonly order: number;
}

interface OrderedNode<T> {
	readonly node: PrefixGroupingNode<T>;
	readonly order: number;
}

/**
 * Groups items by the leading segments their names share. A header stands only
 * where that prefix branches into more than one continuation: a name that just
 * extends a single chain stays with it, so `a-b-gamma-1` and `a-b-delta-2` fold
 * into one `a-b` header. Headers need at least [MIN_SHARED_SEGMENTS] shared
 * segments, never nest deeper than [MAX_GROUP_LEVELS], and never stand for a
 * single name; rows below them stay flat. A shared first word alone therefore
 * never merges unrelated tasks.
 */
export function groupBySharedPrefix<T>(
	items: readonly T[],
	nameOf: (item: T) => string
): PrefixGroupingNode<T>[] {
	const entries = items.map(
		(item, order): NamedEntry<T> => ({ item, segments: nameOf(item).split('-'), order })
	);
	return buildNodes(entries, [], MAX_GROUP_LEVELS).map(placed => placed.node);
}

function buildNodes<T>(
	entries: readonly NamedEntry<T>[],
	prefix: readonly string[],
	levelsLeft: number
): OrderedNode<T>[] {
	if (entries.length < 2 || levelsLeft === 0) {
		return entries.map(leafOf);
	}

	const exact = entries.filter(entry => entry.segments.length === prefix.length);
	const branches = new Map<string, NamedEntry<T>[]>();
	for (const entry of entries) {
		const segment = entry.segments[prefix.length];
		if (segment === undefined) {
			continue;
		}
		branches.set(segment, [...(branches.get(segment) ?? []), entry]);
	}

	// Nothing splits here yet: descend the single chain without spending a level.
	if (branches.size === 1 && exact.length === 0) {
		const [segment, branchEntries] = [...branches.entries()][0];
		return buildNodes(branchEntries, [...prefix, segment], levelsLeft);
	}

	const opensHeader = prefix.length >= MIN_SHARED_SEGMENTS;
	const childLevels = opensHeader ? levelsLeft - 1 : levelsLeft;
	const children: OrderedNode<T>[] = exact.map(leafOf);
	for (const [segment, branchEntries] of branches) {
		children.push(...buildNodes(branchEntries, [...prefix, segment], childLevels));
	}
	children.sort((a, b) => a.order - b.order);

	if (!opensHeader) {
		return children;
	}
	return [{
		node: { type: 'group', prefix: prefix.join('-'), children: children.map(child => child.node) },
		order: entries[0].order,
	}];
}

function leafOf<T>(entry: NamedEntry<T>): OrderedNode<T> {
	return { node: { type: 'item', item: entry.item }, order: entry.order };
}
