import * as vscode from 'vscode';
import { ViewMode } from '../../core/fileTree';

const VIEW_MODE_CONTEXT_KEY = 'git-cl:viewMode';

export interface ViewSettingsChange {
	readonly groupingChanged: boolean;
	readonly presentationChanged: boolean;
}

/** Reads the shared view settings once and mirrors the view mode into VS Code's context. */
export class ChangelistViewSettings implements vscode.Disposable {
	private readonly _onDidChange = new vscode.EventEmitter<ViewSettingsChange>();
	readonly onDidChange = this._onDidChange.event;
	private readonly subscription: vscode.Disposable;

	constructor() {
		this.applyViewModeContext();
		this.subscription = vscode.workspace.onDidChangeConfiguration(e => this.handleChange(e));
	}

	getViewMode(): ViewMode {
		return vscode.workspace.getConfiguration('git-cl').get<ViewMode>('viewMode', 'tree');
	}

	getCompactFolders(): boolean {
		return vscode.workspace.getConfiguration('scm').get<boolean>('compactFolders', true);
	}

	isPrefixGroupingEnabled(): boolean {
		return vscode.workspace.getConfiguration('git-cl').get<boolean>('groupChangelists', true);
	}

	dispose(): void {
		this.subscription.dispose();
		this._onDidChange.dispose();
	}

	private handleChange(event: vscode.ConfigurationChangeEvent): void {
		const groupingChanged = event.affectsConfiguration('git-cl.groupChangelists');
		const viewModeChanged = event.affectsConfiguration('git-cl.viewMode');
		const compactFoldersChanged = event.affectsConfiguration('scm.compactFolders');
		if (!groupingChanged && !viewModeChanged && !compactFoldersChanged) {
			return;
		}
		if (viewModeChanged) {
			this.applyViewModeContext();
		}
		this._onDidChange.fire({
			groupingChanged,
			presentationChanged: viewModeChanged || compactFoldersChanged,
		});
	}

	private applyViewModeContext(): void {
		void vscode.commands.executeCommand('setContext', VIEW_MODE_CONTEXT_KEY, this.getViewMode());
	}
}
