import * as path from 'path';
import * as vscode from 'vscode';
import { ChangeArea, ChangeEntry, ChangeKind } from '../../core/git/changeStatus';
import { renameDescription } from '../tree/treeNodes';

export interface ChangesSectionNode {
	readonly type: 'changesSection';
	readonly repoRoot: string;
	readonly area: ChangeArea;
}

export interface ChangeFileNode {
	readonly type: 'changeFile';
	readonly repoRoot: string;
	readonly area: ChangeArea;
	entry: ChangeEntry;
}

export type ChangesNode = ChangesSectionNode | ChangeFileNode;

export interface ChangeSectionSpec {
	readonly area: ChangeArea;
	readonly label: string;
	readonly defaultExpanded: boolean;
}

export const CHANGE_SECTIONS: readonly ChangeSectionSpec[] = [
	{ area: 'staged', label: 'Staged Changes', defaultExpanded: true },
	{ area: 'unstaged', label: 'Changes', defaultExpanded: false },
];

export function changeSectionKey(node: { repoRoot: string; area: ChangeArea }): string {
	return `${node.repoRoot}::changes:${node.area}`;
}

export function changeFileKey(node: ChangeFileNode): string {
	return `${changeSectionKey(node)}:${node.entry.path}`;
}

export function changesSectionNode(repoRoot: string, area: ChangeArea): ChangesSectionNode {
	return { type: 'changesSection', repoRoot, area };
}

export function buildChangeFileNodes(
	repoRoot: string,
	area: ChangeArea,
	entries: readonly ChangeEntry[]
): ChangeFileNode[] {
	return entries.map(entry => ({ type: 'changeFile', repoRoot, area, entry }));
}

export function reconcileChangeFileNodes(
	repoRoot: string,
	area: ChangeArea,
	entries: readonly ChangeEntry[],
	previousByKey: ReadonlyMap<string, ChangeFileNode>
): ChangeFileNode[] {
	return entries.map(entry => {
		const fresh: ChangeFileNode = { type: 'changeFile', repoRoot, area, entry };
		const previous = previousByKey.get(changeFileKey(fresh));
		if (!previous) {
			return fresh;
		}
		previous.entry = entry;
		return previous;
	});
}

export function sameChangeKeySequence(before: readonly string[], after: readonly string[]): boolean {
	return before.length === after.length && before.every((key, index) => key === after[index]);
}

export function changeSectionItem(
	element: ChangesSectionNode,
	count: number,
	expanded: boolean
): vscode.TreeItem {
	const spec = CHANGE_SECTIONS.find(candidate => candidate.area === element.area)!;
	let state = vscode.TreeItemCollapsibleState.None;
	if (count > 0) {
		state = expanded
			? vscode.TreeItemCollapsibleState.Expanded
			: vscode.TreeItemCollapsibleState.Collapsed;
	}
	const item = new vscode.TreeItem(spec.label, state);
	item.id = changeSectionKey(element);
	item.contextValue = element.area === 'staged' && count > 0
		? 'changesStagedSection'
		: 'changesSection';
	item.description = formatChangeCount(count);
	item.tooltip = `${spec.label}: ${formatChangeCount(count)}`;
	return item;
}

export function changeFileItem(element: ChangeFileNode): vscode.TreeItem {
	const entry = element.entry;
	const uri = vscode.Uri.file(path.join(element.repoRoot, entry.path));
	const item = new vscode.TreeItem(changeFileLabel(entry), vscode.TreeItemCollapsibleState.None);
	item.id = changeFileKey(element);
	item.resourceUri = uri;
	if (entry.kind === 'conflicted') {
		item.contextValue = 'changesConflictFile';
	} else if (element.area === 'staged') {
		item.contextValue = 'changesStagedFile';
	} else {
		item.contextValue = 'changesUnstagedFile';
	}
	item.description = changeFileDescription(entry);
	item.tooltip = changeFileTooltip(entry);
	item.command = {
		title: entry.kind === 'conflicted' ? 'Open File' : 'Open Diff',
		command: 'git-cl.openChangeDiff',
		arguments: [element, { preview: true }],
	};
	if (entry.kind === 'conflicted') {
		item.iconPath = new vscode.ThemeIcon(
			'warning',
			new vscode.ThemeColor('problemsWarningIcon.foreground')
		);
	}
	return item;
}

export function changeStatusText(entry: ChangeEntry): string {
	switch (entry.kind) {
		case 'conflicted': return 'conflict';
		case 'untracked': return 'untracked';
		case 'typechange': return 'T';
		default: return entry.status;
	}
}

export function changeStatusLabel(kind: ChangeKind): string {
	switch (kind) {
		case 'modified': return 'Modified';
		case 'added': return 'Added';
		case 'deleted': return 'Deleted';
		case 'renamed': return 'Renamed';
		case 'copied': return 'Copied';
		case 'typechange': return 'Type changed';
		case 'untracked': return 'Untracked';
		case 'conflicted': return 'Merge conflict';
	}
}

function changeFileLabel(entry: ChangeEntry): string {
	return path.posix.basename(entry.path);
}

function changeFileDescription(entry: ChangeEntry): string | undefined {
	const folder = path.posix.dirname(entry.path);
	const folderHint = folder === '.' ? undefined : folder;
	const renameHint = usesOrigin(entry) ? renameDescription(entry.path, entry.origPath!) : undefined;
	const parts = [folderHint, renameHint, changeStatusText(entry)]
		.filter((part): part is string => Boolean(part));
	return parts.join(' · ');
}

function changeFileTooltip(entry: ChangeEntry): string {
	const status = changeStatusLabel(entry.kind);
	if (entry.kind === 'conflicted') {
		return `${entry.path}\n${status}: resolve in the editor before staging.`;
	}
	if (usesOrigin(entry)) {
		return `${entry.origPath} → ${entry.path} [${status}]`;
	}
	return `${entry.path} [${status}]`;
}

function usesOrigin(entry: ChangeEntry): boolean {
	return entry.origPath !== undefined && (entry.kind === 'renamed' || entry.kind === 'copied');
}

function formatChangeCount(count: number): string {
	return `${count} ${count === 1 ? 'file' : 'files'}`;
}
