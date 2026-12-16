import * as vscode from 'vscode';

const EXPANDED_SECTIONS_KEY = 'git-cl.changes.expandedSections';

/** Remembers Staged Changes / Changes expansion per repository, defaulting Staged open and Changes closed. */
export class ChangesExpansionStore {
	private readonly states: Record<string, boolean>;

	constructor(private readonly state: vscode.Memento) {
		const stored = state.get<Record<string, boolean>>(EXPANDED_SECTIONS_KEY, {});
		this.states = { ...stored };
	}

	isExpanded(key: string, defaultExpanded: boolean): boolean {
		return this.states[key] ?? defaultExpanded;
	}

	setExpanded(key: string, expanded: boolean): void {
		if (this.states[key] === expanded) {
			return;
		}
		this.states[key] = expanded;
		void this.state.update(EXPANDED_SECTIONS_KEY, { ...this.states });
	}
}
