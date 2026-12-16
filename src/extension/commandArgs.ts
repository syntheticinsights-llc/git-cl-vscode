import * as vscode from 'vscode';
import * as path from 'path';
import { getGitStatus } from '../core/git/gitUtils';
import { validateChangelistName } from '../core/changelists/changelistStore';
import { ChangelistWorkspace } from './workspace/changelistWorkspace';
import { ChangelistWorkspaces } from './workspace/changelistWorkspaces';
import { expandFolderNodes, nodeFilePaths, TreeNode } from './tree/treeNodes';

/** A changelist name together with the repository that owns it. */
export interface ChangelistTarget {
	workspace: ChangelistWorkspace;
	name: string;
}

/**
 * Resolve a single file path from a command argument.
 * Handles both TreeNode (from our tree view) and SourceControlResourceState
 * (from built-in Git context menu).
 */
export function resolveFilePathFromArg(
	gitRoot: string,
	arg: unknown
): string | undefined {
	if (!arg || typeof arg !== 'object') {
		return undefined;
	}

	// TreeNode from our tree view
	if ('type' in (arg as Record<string, unknown>)) {
		const node = arg as TreeNode;
		if (node.type === 'changelistFile' || node.type === 'unassignedFile') {
			return node.filePath;
		}
		return undefined;
	}

	// SourceControlResourceState from built-in Git
	if ('resourceUri' in (arg as Record<string, unknown>)) {
		const resource = arg as vscode.SourceControlResourceState;
		return path.relative(gitRoot, resource.resourceUri.fsPath)
			.split(path.sep).join('/');
	}

	return undefined;
}

/**
 * Resolve the file paths a command argument refers to; folder nodes expand to
 * every file they contain, and a merged rename covers both of its paths.
 */
function resolveFilePathsFromArg(gitRoot: string, arg: unknown): string[] {
	if (arg && typeof arg === 'object' && 'type' in arg) {
		return expandFolderNodes([arg as TreeNode]).flatMap(nodeFilePaths);
	}
	const filePath = resolveFilePathFromArg(gitRoot, arg);
	return filePath ? [filePath] : [];
}

/**
 * Resolve file paths from command arguments (context menu) or prompt the user
 * to select files from git status (command palette).
 * Handles both TreeNode args (from our tree view) and SourceControlResourceState
 * args (from built-in Git's context menu).
 */
export async function resolveFilePaths(
	gitRoot: string,
	args: unknown[]
): Promise<string[] | undefined> {
	// Context menu with multi-select: second arg is the array of selected items
	if (args.length >= 2 && Array.isArray(args[1])) {
		const items = args[1] as unknown[];
		const paths = [...new Set(items.flatMap(item => resolveFilePathsFromArg(gitRoot, item)))];
		if (paths.length > 0) {
			return paths;
		}
	}

	// Context menu single-select: first arg is the clicked item
	if (args.length >= 1 && args[0]) {
		const filePaths = resolveFilePathsFromArg(gitRoot, args[0]);
		if (filePaths.length > 0) {
			return filePaths;
		}
	}

	// Command palette — show file picker from git status
	let gitStatus: Map<string, string>;
	try {
		gitStatus = await getGitStatus(gitRoot);
	} catch {
		vscode.window.showErrorMessage('git-cl: Failed to read git status.');
		return undefined;
	}

	if (gitStatus.size === 0) {
		vscode.window.showInformationMessage('git-cl: No changed files to add.');
		return undefined;
	}

	const items: vscode.QuickPickItem[] = [];
	for (const [filePath, status] of gitStatus) {
		items.push({
			label: filePath,
			description: status.trim(),
		});
	}

	const picked = await vscode.window.showQuickPick(items, {
		canPickMany: true,
		placeHolder: 'Select files to add to a changelist',
	});

	if (!picked || picked.length === 0) {
		return undefined;
	}

	return picked.map(item => item.label);
}

/**
 * Resolve file paths for removal: from context menu args or prompt the user
 * to pick files from the given repository's existing changelists (command palette).
 */
export async function resolveFilePathsFromChangelists(
	workspace: ChangelistWorkspace,
	args: unknown[]
): Promise<string[] | undefined> {
	const gitRoot = workspace.getGitRoot();
	// Context menu with multi-select: second arg is the array of selected items
	if (args.length >= 2 && Array.isArray(args[1])) {
		const items = args[1] as unknown[];
		const paths = [...new Set(items.flatMap(item => resolveFilePathsFromArg(gitRoot, item)))];
		if (paths.length > 0) {
			return paths;
		}
	}

	// Context menu single-select: first arg is the clicked item
	if (args.length >= 1 && args[0]) {
		const filePaths = resolveFilePathsFromArg(gitRoot, args[0]);
		if (filePaths.length > 0) {
			return filePaths;
		}
	}

	// Command palette — show file picker from all changelists
	const store = workspace.getChangelistStore();
	store.load();
	const changelists = store.getAll();

	const items: vscode.QuickPickItem[] = [];
	for (const [name, files] of Object.entries(changelists)) {
		for (const filePath of files) {
			items.push({
				label: filePath,
				description: name,
			});
		}
	}

	if (items.length === 0) {
		vscode.window.showInformationMessage('git-cl: No files in any changelist to remove.');
		return undefined;
	}

	const picked = await vscode.window.showQuickPick(items, {
		canPickMany: true,
		placeHolder: 'Select files to remove from their changelist',
	});

	if (!picked || picked.length === 0) {
		return undefined;
	}

	return picked.map(item => item.label);
}

/**
 * Show a QuickPick to select an existing changelist or create a new one
 * within one repository.
 */
export async function pickChangelist(
	workspace: ChangelistWorkspace
): Promise<string | undefined> {
	const store = workspace.getChangelistStore();
	store.load();
	const existingNames = store.getNames();

	const createNewLabel = '$(plus) Create New Changelist';
	const items: vscode.QuickPickItem[] = [
		{ label: createNewLabel, description: 'Enter a new changelist name' },
		...existingNames.map(name => ({
			label: name,
			description: `${store.getFiles(name).length} file(s)`,
		})),
	];

	const picked = await vscode.window.showQuickPick(items, {
		placeHolder: 'Select or create a changelist',
	});

	if (!picked) {
		return undefined;
	}

	if (picked.label === createNewLabel) {
		const name = await vscode.window.showInputBox({
			prompt: 'Enter changelist name',
			placeHolder: 'my-feature',
			validateInput: value => validateChangelistName(value),
		});
		return name ?? undefined;
	}

	return picked.label;
}

/** Repository chosen from a tree node argument, if the click came from one of our views. */
export function treeNodeRepoRootFromArgs(args: unknown[]): string | undefined {
	const candidates = args.length >= 2 && Array.isArray(args[1]) ? [args[0], ...args[1]] : [args[0]];
	for (const item of candidates) {
		if (item && typeof item === 'object' && 'repoRoot' in item) {
			const repoRoot = (item as { repoRoot?: unknown }).repoRoot;
			if (typeof repoRoot === 'string') {
				return repoRoot;
			}
		}
	}
	return undefined;
}

/** Prompts for a repository when several are open; skips the prompt for a single repo. */
export async function pickWorkspace(
	workspaces: ChangelistWorkspaces,
	placeHolder: string
): Promise<ChangelistWorkspace | undefined> {
	const repos = workspaces.getRepos();
	if (repos.length === 0) {
		return undefined;
	}
	if (repos.length === 1) {
		return workspaces.getWorkspace(repos[0].root);
	}
	interface RepoPickItem extends vscode.QuickPickItem {
		root: string;
	}
	const picked = await vscode.window.showQuickPick<RepoPickItem>(
		repos.map(repo => ({
			label: repo.label,
			detail: repo.root,
			root: repo.root,
		})),
		{ placeHolder }
	);
	return picked ? workspaces.getWorkspace(picked.root) : undefined;
}

/** Resolves an active changelist node clicked in the Changelists view. */
export function changelistTargetFromArg(
	workspaces: ChangelistWorkspaces,
	args: unknown[]
): ChangelistTarget | undefined {
	return targetFromNode(workspaces, args, ['changelist']);
}

/** Resolves a hidden (stashed) changelist node clicked in the Changelists view. */
export function stashTargetFromArg(
	workspaces: ChangelistWorkspaces,
	args: unknown[]
): ChangelistTarget | undefined {
	return targetFromNode(workspaces, args, ['stashedChangelist']);
}

/** Resolves either an active or a hidden changelist node clicked in the list. */
export function changelistOrStashTargetFromArg(
	workspaces: ChangelistWorkspaces,
	args: unknown[]
): ChangelistTarget | undefined {
	return targetFromNode(workspaces, args, ['changelist', 'stashedChangelist']);
}

function targetFromNode(
	workspaces: ChangelistWorkspaces,
	args: unknown[],
	types: readonly string[]
): ChangelistTarget | undefined {
	const node = args[0] as TreeNode | undefined;
	if (!node || typeof node !== 'object' || !('type' in node) || !types.includes(node.type)) {
		return undefined;
	}
	const repoRoot = (node as { repoRoot?: string }).repoRoot;
	const name = (node as { name?: string }).name;
	if (!repoRoot || !name) {
		return undefined;
	}
	const workspace = workspaces.getWorkspace(repoRoot);
	return workspace ? { workspace, name } : undefined;
}

/** Lets the user pick any active changelist across all open repositories. */
export async function pickChangelistTarget(
	workspaces: ChangelistWorkspaces,
	action: string
): Promise<ChangelistTarget | undefined> {
	interface TargetPickItem extends vscode.QuickPickItem {
		target: ChangelistTarget;
	}
	const multi = workspaces.isMultiRepo();
	const items: TargetPickItem[] = [];
	for (const workspace of workspaces.getWorkspaces()) {
		const store = workspace.getChangelistStore();
		store.load();
		const repoLabel = workspaces.getRepoLabel(workspace.getGitRoot());
		for (const name of store.getNames()) {
			const count = store.getFiles(name).length;
			items.push({
				label: name,
				description: multi ? `${repoLabel} · ${count} file(s)` : `${count} file(s)`,
				target: { workspace, name },
			});
		}
	}

	if (items.length === 0) {
		vscode.window.showInformationMessage(`git-cl: No changelists to ${action}.`);
		return undefined;
	}

	const picked = await vscode.window.showQuickPick(items, {
		placeHolder: `Select a changelist to ${action}`,
	});
	return picked?.target;
}

/** Lets the user pick any hidden changelist across all open repositories. */
export async function pickStashedChangelistTarget(
	workspaces: ChangelistWorkspaces,
	action: string
): Promise<ChangelistTarget | undefined> {
	interface TargetPickItem extends vscode.QuickPickItem {
		target: ChangelistTarget;
	}
	const multi = workspaces.isMultiRepo();
	const items: TargetPickItem[] = [];
	for (const workspace of workspaces.getWorkspaces()) {
		const stashStore = workspace.getStashStore();
		stashStore.load();
		const repoLabel = workspaces.getRepoLabel(workspace.getGitRoot());
		for (const name of stashStore.getNames()) {
			const meta = stashStore.getStash(name);
			const date = meta ? new Date(meta.timestamp).toLocaleString() : '';
			const branch = meta?.source_branch ?? '';
			const summary = `${meta?.files.length ?? 0} file(s) — from ${branch}, ${date}`;
			items.push({
				label: name,
				description: multi ? `${repoLabel} · ${summary}` : summary,
				target: { workspace, name },
			});
		}
	}

	if (items.length === 0) {
		vscode.window.showInformationMessage(`git-cl: No stashed changelists to ${action}.`);
		return undefined;
	}

	const picked = await vscode.window.showQuickPick(items, {
		placeHolder: `Select a stashed changelist to ${action}`,
	});
	return picked?.target;
}
