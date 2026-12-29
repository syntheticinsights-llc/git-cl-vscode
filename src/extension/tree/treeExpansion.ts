import * as vscode from 'vscode';
import { ChangelistGroupNode, listNodeKey } from './treeNodes';

const COLLAPSED_KEYS_KEY = 'git-cl.collapsedTreeNodes';
const EXPANDED_KEYS_KEY = 'git-cl.expandedTreeNodes';

/** Stable key for a collapsible header in the Changelists view, or undefined for leaf rows. */
export function listNodeExpansionKey(node: ChangelistGroupNode): string | undefined {
	return node.type === 'prefixGroup' || node.type === 'archivedSection' ? listNodeKey(node) : undefined;
}

/**
 * Remembers the user's explicit expansion choices across refreshes and reloads.
 * Existing collapsed-key data keeps its meaning; keys expanded from a collapsed
 * default are stored separately so defaults may change without losing the choice.
 */
export class TreeExpansionStore {
	private readonly collapsed: Set<string>;
	private readonly expanded: Set<string>;

	constructor(private readonly state: vscode.Memento) {
		this.collapsed = new Set(state.get<string[]>(COLLAPSED_KEYS_KEY, []));
		this.expanded = new Set(state.get<string[]>(EXPANDED_KEYS_KEY, []));
	}

	isCollapsed(key: string): boolean {
		return this.collapsed.has(key);
	}

	isExpanded(key: string, defaultExpanded: boolean): boolean {
		if (this.collapsed.has(key)) {
			return false;
		}
		if (this.expanded.has(key)) {
			return true;
		}
		return defaultExpanded;
	}

	setExpanded(key: string, expanded: boolean): void {
		if (expanded) {
			const removed = this.collapsed.delete(key);
			const added = !this.expanded.has(key);
			if (!removed && !added) {
				return;
			}
			this.expanded.add(key);
			if (removed) {
				void this.state.update(COLLAPSED_KEYS_KEY, [...this.collapsed]);
			}
			if (added) {
				void this.state.update(EXPANDED_KEYS_KEY, [...this.expanded]);
			}
			return;
		}
		const removed = this.expanded.delete(key);
		const added = !this.collapsed.has(key);
		if (!removed && !added) {
			return;
		}
		this.collapsed.add(key);
		if (removed) {
			void this.state.update(EXPANDED_KEYS_KEY, [...this.expanded]);
		}
		if (added) {
			void this.state.update(COLLAPSED_KEYS_KEY, [...this.collapsed]);
		}
	}
}
