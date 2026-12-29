import * as vscode from 'vscode';

interface RowSnapshotEntry<Node> {
	readonly node: Node;
	readonly signature: string;
	readonly childKeys: readonly string[];
}

export interface RowSnapshot<Node> {
	readonly rootKeys: readonly string[];
	readonly entries: ReadonlyMap<string, RowSnapshotEntry<Node>>;
}

export interface RowSnapshotOptions<Node> {
	readonly roots: readonly Node[];
	readonly childrenOf: (node: Node) => readonly Node[];
	readonly keyOf: (node: Node) => string;
	readonly render: (node: Node) => vscode.TreeItem;
}

export interface RowRefreshPlan<Node> {
	readonly rootRefresh: boolean;
	readonly nodes: readonly Node[];
}

/** The displayed fields that make two renders of the same row identical. */
export function treeItemSignature(item: vscode.TreeItem): string {
	const label = typeof item.label === 'string' ? item.label : (item.label?.label ?? '');
	const tooltip = typeof item.tooltip === 'string' ? item.tooltip : '';
	const icon = item.iconPath instanceof vscode.ThemeIcon
		? `${item.iconPath.id}:${item.iconPath.color?.id ?? ''}`
		: '';
	return JSON.stringify([item.id ?? '', label, item.description ?? '', tooltip, item.contextValue ?? '', icon]);
}

/** Captures the rendered rows of one tree so a later capture can be diffed against it. */
export function captureRowSnapshot<Node>(options: RowSnapshotOptions<Node>): RowSnapshot<Node> {
	const entries = new Map<string, RowSnapshotEntry<Node>>();
	const visit = (nodes: readonly Node[]): void => {
		for (const node of nodes) {
			const children = options.childrenOf(node);
			entries.set(options.keyOf(node), {
				node,
				signature: treeItemSignature(options.render(node)),
				childKeys: children.map(options.keyOf),
			});
			visit(children);
		}
	};
	visit(options.roots);
	return {
		rootKeys: options.roots.map(options.keyOf),
		entries,
	};
}

/**
 * Chooses the smallest set of rows to refresh. A changed container refreshes
 * itself and covers its descendants, so covered rows are not fired separately.
 */
export function planRowRefresh<Node>(
	previous: RowSnapshot<Node> | undefined,
	next: RowSnapshot<Node>
): RowRefreshPlan<Node> {
	if (!previous || !sameKeySequence(previous.rootKeys, next.rootKeys)) {
		return { rootRefresh: true, nodes: [] };
	}
	const nodes: Node[] = [];
	const visit = (keys: readonly string[]): void => {
		for (const key of keys) {
			const before = previous.entries.get(key);
			const after = next.entries.get(key);
			if (!after) {
				continue;
			}
			const changed = !before ||
				before.signature !== after.signature ||
				!sameKeySequence(before.childKeys, after.childKeys);
			if (changed) {
				nodes.push(after.node);
			} else if (after.childKeys.length > 0) {
				visit(after.childKeys);
			}
		}
	};
	visit(next.rootKeys);
	return { rootRefresh: false, nodes };
}

function sameKeySequence(before: readonly string[], after: readonly string[]): boolean {
	if (before.length !== after.length) {
		return false;
	}
	for (let index = 0; index < before.length; index++) {
		if (before[index] !== after[index]) {
			return false;
		}
	}
	return true;
}
