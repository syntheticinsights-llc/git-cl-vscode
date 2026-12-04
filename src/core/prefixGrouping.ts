/**
 * Folds items whose names share a leading run of dash-separated segments under
 * one header — the numbered steps of a task, or its handoff documents, read as
 * a family instead of a long flat run of sibling names.
 */

/** Minimum shared leading segments before two names count as a family. */
const MIN_SHARED_SEGMENTS = 2;

export type SharedPrefixGrouping<T> =
	| { type: 'group'; prefix: string; items: T[] }
	| { type: 'item'; item: T };

/**
 * Groups items by the longest leading prefix each shares with any other name.
 * A group is emitted where its first member would have appeared, so unrelated
 * items keep their existing order; a prefix claimed by only one item stays
 * flat. Names that share just one segment are left alone on purpose: grouping
 * on a word like `editor` would merge unrelated tasks.
 */
export function groupBySharedPrefix<T>(
	items: readonly T[],
	nameOf: (item: T) => string
): SharedPrefixGrouping<T>[] {
	const names = items.map(nameOf);

	const prefixes = new Map<number, string>();
	names.forEach((name, index) => {
		const prefix = longestSharedPrefix(name, names);
		if (prefix) {
			prefixes.set(index, prefix);
		}
	});

	const members = new Map<string, number[]>();
	for (const [index, prefix] of prefixes) {
		members.set(prefix, [...(members.get(prefix) ?? []), index]);
	}

	const emitted = new Set<string>();
	const groupings: SharedPrefixGrouping<T>[] = [];
	items.forEach((item, index) => {
		const prefix = prefixes.get(index);
		if (!prefix) {
			groupings.push({ type: 'item', item });
			return;
		}
		if (emitted.has(prefix)) {
			return;
		}
		const indices = members.get(prefix) ?? [];
		if (indices.length < 2) {
			groupings.push({ type: 'item', item });
			return;
		}
		emitted.add(prefix);
		groupings.push({ type: 'group', prefix, items: indices.map(member => items[member]) });
	});
	return groupings;
}

function longestSharedPrefix(name: string, names: readonly string[]): string | undefined {
	const segments = name.split('-');
	let longest = 0;
	for (const other of names) {
		if (other === name) {
			continue;
		}
		longest = Math.max(longest, sharedSegmentCount(segments, other.split('-')));
	}
	return longest >= MIN_SHARED_SEGMENTS ? segments.slice(0, longest).join('-') : undefined;
}

function sharedSegmentCount(a: readonly string[], b: readonly string[]): number {
	const limit = Math.min(a.length, b.length);
	let count = 0;
	while (count < limit && a[count] === b[count]) {
		count++;
	}
	return count;
}
