import * as vscode from 'vscode';
import { ChangelistWorkspace } from './changelistWorkspace';
import {
	GroupRef,
	parseGroupRef,
	sameGroupRef,
	serializeGroupRef,
} from '../tree/treeNodes';

const REMEMBERED_REPO_KEY = 'git-cl.tree.repo';
const SELECTED_GROUP_KEY_PREFIX = 'git-cl.selectedGroup:';

export interface WorkspaceLookup {
	getWorkspace(gitRoot: string): ChangelistWorkspace | undefined;
}

/**
 * Remembers the active repository and each repository's selected changelist
 * independently, so switching repositories or reloading restores the same rows
 * without an empty repository borrowing another repository's selection.
 */
export class GroupSelection {
	private selected: GroupRef | undefined;
	private activeRepoRoot: string;
	private readonly selectionsByRepo = new Map<string, GroupRef | undefined>();

	constructor(
		private readonly context: vscode.ExtensionContext,
		initialRepoRoot: string
	) {
		this.activeRepoRoot = initialRepoRoot;
		this.selected = this.remembered(initialRepoRoot);
	}

	getActiveRepoRoot(): string {
		return this.activeRepoRoot;
	}

	getSelected(): GroupRef | undefined {
		return this.selected;
	}

	setActiveRepository(repoRoot: string): boolean {
		if (repoRoot === this.activeRepoRoot) {
			return false;
		}
		this.activeRepoRoot = repoRoot;
		this.selected = this.remembered(repoRoot);
		void this.context.globalState.update(REMEMBERED_REPO_KEY, repoRoot);
		return true;
	}

	select(group: GroupRef | undefined): boolean {
		if (!group || sameGroupRef(this.selected, group)) {
			return false;
		}
		this.activeRepoRoot = group.repoRoot;
		this.selected = group;
		this.store(group.repoRoot, group);
		void this.context.globalState.update(REMEMBERED_REPO_KEY, group.repoRoot);
		return true;
	}

	/** Keeps the remembered row if it still exists, otherwise falls back within the active repo only. */
	resolve(lookup: WorkspaceLookup): boolean {
		const workspace = lookup.getWorkspace(this.activeRepoRoot);
		if (!workspace) {
			if (!this.selected) {
				return false;
			}
			this.selected = undefined;
			return true;
		}
		if (!workspace.isReady()) {
			return false;
		}
		let next = this.selected;
		if (
			!next ||
			next.repoRoot !== this.activeRepoRoot ||
			!workspace.getGroupRefs().some(ref => sameGroupRef(ref, next))
		) {
			next = firstEntry(workspace);
		}
		if (sameGroupRef(this.selected, next)) {
			return false;
		}
		this.selected = next;
		this.store(this.activeRepoRoot, next);
		return true;
	}

	private remembered(repoRoot: string): GroupRef | undefined {
		if (this.selectionsByRepo.has(repoRoot)) {
			return this.selectionsByRepo.get(repoRoot);
		}
		const loaded = this.load(repoRoot);
		this.selectionsByRepo.set(repoRoot, loaded);
		return loaded;
	}

	private store(repoRoot: string, group: GroupRef | undefined): void {
		this.selectionsByRepo.set(repoRoot, group);
		void this.context.workspaceState.update(
			SELECTED_GROUP_KEY_PREFIX + repoRoot,
			group ? serializeGroupRef(group) : undefined
		);
	}

	private load(repoRoot: string): GroupRef | undefined {
		const raw = this.context.workspaceState.get<string>(SELECTED_GROUP_KEY_PREFIX + repoRoot);
		return raw ? parseGroupRef(repoRoot, raw) : undefined;
	}
}

function firstEntry(workspace: ChangelistWorkspace): GroupRef | undefined {
	return workspace.getGroupRefs()[0];
}
