import * as vscode from 'vscode';
import { showFormattedStatus } from './changelists/statusReport';
import { registerBranchCommands } from './changelists/branchCommands';
import { registerChangeCommands } from './changes/changeCommands';
import { registerChangelistCommands } from './changelists/changelistCommands';
import { registerChangelistStagingCommands } from './staging/changelistStagingCommands';
import { registerFileCommands } from './files/fileCommands';
import { registerGitCommands } from './changelists/gitCommands';
import { registerVisibilityCommands } from './hiding/visibilityCommands';
import { ViewMode } from '../core/fileTree';
import { getGitRoot } from '../core/git/gitUtils';
import { detectRepos, RepoRef } from './workspace/workspaceRepos';
import { CommitDrafts } from './commit/commitDrafts';
import { CommitEditorController } from './commit/commitEditorController';
import { ChangesExpansionStore } from './changes/changesExpansion';
import { ChangesProvider } from './changes/changesProvider';
import { ChangelistFilesProvider } from './files/changelistFilesProvider';
import { ChangelistListProvider } from './changelists/changelistListProvider';
import { ChangelistWorkspaces } from './workspace/changelistWorkspaces';
import { RepositoryNavigation } from './repositories/repositoryNavigation';
import { TreeExpansionStore } from './tree/treeExpansion';
import { groupRefKey, groupRefOf, isEntryNode, sameGroupRef } from './tree/treeNodes';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	const outputChannel = vscode.window.createOutputChannel('git-cl');
	context.subscriptions.push(outputChannel);

	const repos = await detectRepos();
	if (repos.length === 0) {
		outputChannel.appendLine('git-cl: No git repository found in this workspace.');
		return;
	}
	const primary = await primaryRepo(repos);

	const rememberedTreeRoot = context.globalState.get<string>('git-cl.tree.repo');
	const preferredRepo = repos.find(repo => repo.root === rememberedTreeRoot) ?? primary;
	vscode.commands.executeCommand('setContext', 'git-cl:hasGitRoot', true);

	const workspaces = new ChangelistWorkspaces(context, repos, preferredRepo.root, outputChannel);
	const expansion = new TreeExpansionStore(context.workspaceState);
	const listProvider = new ChangelistListProvider(workspaces, expansion);
	const filesProvider = new ChangelistFilesProvider(workspaces, expansion);
	const changesProvider = new ChangesProvider(
		workspaces,
		new ChangesExpansionStore(context.workspaceState)
	);
	const repoNavigation = new RepositoryNavigation(workspaces, context);
	const commitEditor = new CommitEditorController(
		workspaces,
		new CommitDrafts(context.globalState),
		outputChannel
	);

	const listTreeView = vscode.window.createTreeView('git-cl.changelists', {
		treeDataProvider: listProvider,
		dragAndDropController: listProvider,
		canSelectMany: false,
		showCollapseAll: true,
	});
	const filesTreeView = vscode.window.createTreeView('git-cl.changelistFiles', {
		treeDataProvider: filesProvider,
		dragAndDropController: filesProvider,
		showCollapseAll: true,
		canSelectMany: true,
	});
	const changesTreeView = vscode.window.createTreeView('git-cl.changes', {
		treeDataProvider: changesProvider,
		canSelectMany: false,
	});

	let syncedSelectionKey: string | undefined;
	const syncListSelection = (): void => {
		if (!listTreeView.visible) {
			return;
		}
		const targetNode = listProvider.findEntryNode(workspaces.getSelectedGroup());
		if (!targetNode) {
			syncedSelectionKey = undefined;
			return;
		}
		const targetRef = groupRefOf(targetNode);
		const targetKey = groupRefKey(targetRef);
		const currentSelected = listTreeView.selection[0];
		if (
			currentSelected &&
			isEntryNode(currentSelected) &&
			sameGroupRef(groupRefOf(currentSelected), targetRef)
		) {
			syncedSelectionKey = targetKey;
			return;
		}
		if (syncedSelectionKey === targetKey) {
			// Unrelated refreshes must not re-reveal the row: that would reopen a
			// group the user collapsed and jump the list back to the selection.
			return;
		}
		syncedSelectionKey = targetKey;
		if (listProvider.isHiddenByCollapsedAncestor(targetNode)) {
			return;
		}
		void Promise.resolve(listTreeView.reveal(targetNode, { select: true, focus: false })).catch(() => {
			// Ignore races when a concurrent refresh replaces the node before reveal resolves.
		});
	};

	const syncViews = (): void => {
		void vscode.commands.executeCommand('setContext', 'git-cl:hasMultipleRepos', workspaces.isMultiRepo());
		listProvider.syncViewChrome(listTreeView);
		filesProvider.syncViewChrome(filesTreeView);
		changesProvider.syncViewChrome(changesTreeView);
		syncListSelection();
	};
	syncViews();

	const setViewMode = (mode: ViewMode) =>
		vscode.workspace.getConfiguration('git-cl').update('viewMode', mode, vscode.ConfigurationTarget.Global);

	context.subscriptions.push(
		workspaces,
		listProvider,
		filesProvider,
		changesProvider,
		repoNavigation,
		commitEditor,
		listTreeView,
		filesTreeView,
		changesTreeView,
		listTreeView.onDidChangeSelection(event => {
			const selected = event.selection[0];
			if (selected && isEntryNode(selected)) {
				workspaces.selectGroup(groupRefOf(selected));
			}
		}),
		listTreeView.onDidExpandElement(event => listProvider.rememberExpansion(event.element, true)),
		listTreeView.onDidCollapseElement(event => listProvider.rememberExpansion(event.element, false)),
		filesTreeView.onDidExpandElement(event => filesProvider.rememberExpansion(event.element, true)),
		filesTreeView.onDidCollapseElement(event => filesProvider.rememberExpansion(event.element, false)),
		changesTreeView.onDidExpandElement(event => changesProvider.rememberExpansion(event.element, true)),
		changesTreeView.onDidCollapseElement(event => changesProvider.rememberExpansion(event.element, false)),
		listTreeView.onDidChangeVisibility(event => {
			if (event.visible) {
				syncListSelection();
			}
		}),
		workspaces.onDidChangeData(event => {
			if (event.repoRoot !== workspaces.getActiveRepoRoot()) {
				return;
			}
			if (event.change.changesDataChanged) {
				changesProvider.syncViewChrome(changesTreeView);
			}
			if (event.change.listDataChanged || event.change.filesDataChanged) {
				syncViews();
			}
		}),
		workspaces.onDidChangeSelection(syncViews),
		workspaces.onDidChangeRepositories(syncViews),
		vscode.commands.registerCommand('git-cl.viewAsTree', () => setViewMode('tree')),
		vscode.commands.registerCommand('git-cl.viewAsList', () => setViewMode('list')),
		vscode.commands.registerCommand('git-cl.showStatus', () =>
			showFormattedStatus(outputChannel, workspaces)
		),
		...registerFileCommands(workspaces),
		...registerChangeCommands(workspaces),
		...registerChangelistStagingCommands(workspaces),
		...registerChangelistCommands(workspaces),
		...registerGitCommands(workspaces),
		...registerVisibilityCommands(workspaces),
		...registerBranchCommands(workspaces),
	);
	outputChannel.appendLine(`git-cl extension activated (${repos.length} repositories).`);
}

/** Prefers the repository that owns the first workspace folder. */
async function primaryRepo(repos: RepoRef[]): Promise<RepoRef> {
	const folder = vscode.workspace.workspaceFolders?.[0];
	if (folder) {
		try {
			const root = await getGitRoot(folder.uri.fsPath);
			const match = repos.find(repo => repo.root === root);
			if (match) {
				return match;
			}
		} catch {
			// The first folder is not a repository; fall through to the scan result.
		}
	}
	return repos[0];
}

export function deactivate(): void {
	// cleanup
}
