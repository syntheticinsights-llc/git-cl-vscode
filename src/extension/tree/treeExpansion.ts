import * as vscode from 'vscode';
import { ChangelistGroupNode, listNodeKey } from './treeNodes';

const COLLAPSED_KEYS_KEY = 'git-cl.collapsedTreeNodes';

/** Stable key for a collapsible header in the Changelists view, or undefined for leaf rows. */
export function listNodeExpansionKey(node: ChangelistGroupNode): string | undefined {
	return node.type === 'prefixGroup' || node.type === 'archivedSection' ? listNodeKey(node) : undefined;
}

/** Remembers which headers and folders the user collapsed, across data refreshes and reloads. */
export class TreeExpansionStore {
	private readonly collapsed: Set<string>;

	constructor(private readonly state: vscode.Memento) {
		this.collapsed = new Set(state.get<string[]>(COLLAPSED_KEYS_KEY, []));
	}

	isCollapsed(key: string): boolean {
		return this.collapsed.has(key);
	}

	setExpanded(key: string, expanded: boolean): void {
		const hadKey = this.collapsed.has(key);
		if (expanded) {
			if (!hadKey) {
				return;
			}
			this.collapsed.delete(key);
		} else {
			if (hadKey) {
				return;
			}
			this.collapsed.add(key);
		}
		void this.state.update(COLLAPSED_KEYS_KEY, [...this.collapsed]);
	}
}
