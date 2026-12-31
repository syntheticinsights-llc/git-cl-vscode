import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { DEFAULT_REVIEW_TEMPLATE, DEFAULT_REVIEW_TEMPLATE_FILE } from '../core/changelists/reviewPrompt';
import { registerPanelNavigationCommands, WorkbenchPanelHost } from './webview/workbenchPanelHost';
import { RepoFavorites } from './workspace/repoFavorites';
import { RepoWatcher } from './workspace/repoWatcher';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	const outputChannel = vscode.window.createOutputChannel('git-cl');
	context.subscriptions.push(outputChannel);

	const favorites = new RepoFavorites(context.globalState);
	const watcher = new RepoWatcher(context, outputChannel);
	await watcher.start();
	const workbenchHost = new WorkbenchPanelHost(watcher, favorites, context.extensionUri, outputChannel);
	const syncGitRootContext = (): void => {
		void vscode.commands.executeCommand('setContext', 'git-cl:hasGitRoot', watcher.getRepos().length > 0);
	};
	syncGitRootContext();

	context.subscriptions.push(
		watcher,
		favorites,
		workbenchHost,
		watcher.onDidChangeRepos(syncGitRootContext),
		vscode.window.registerWebviewViewProvider(workbenchHost.viewId, workbenchHost, {
			webviewOptions: { retainContextWhenHidden: true },
		}),
		vscode.window.registerWebviewPanelSerializer(workbenchHost.panelType, workbenchHost),
		...registerPanelNavigationCommands(workbenchHost),
		vscode.commands.registerCommand('git-cl.editReviewTemplate', async () => {
			const gitRoot = watcher.getActiveRepoRoot();
			if (gitRoot) {
				await editReviewTemplate(gitRoot);
			}
		})
	);
	const repoCount = watcher.getRepos().length;
	if (repoCount === 0) {
		outputChannel.appendLine('git-cl: No git repository found in this workspace.');
	} else {
		outputChannel.appendLine(`git-cl extension activated (${repoCount} repositories).`);
	}
}

async function editReviewTemplate(gitRoot: string): Promise<void> {
	const configured = vscode.workspace
		.getConfiguration('git-cl')
		.get<string>('review.templateFile', DEFAULT_REVIEW_TEMPLATE_FILE);
	const filePath = path.resolve(gitRoot, configured);
	if (!fs.existsSync(filePath)) {
		fs.mkdirSync(path.dirname(filePath), { recursive: true });
		fs.writeFileSync(filePath, DEFAULT_REVIEW_TEMPLATE, 'utf-8');
	}
	await vscode.window.showTextDocument(vscode.Uri.file(filePath));
}

export function deactivate(): void {
	// cleanup
}
