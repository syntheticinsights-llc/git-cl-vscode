import * as vscode from 'vscode';
import { getGitStatus } from '../../core/git/gitUtils';
import { ChangelistWorkspace } from '../workspace/changelistWorkspace';
import { ChangelistWorkspaces } from '../workspace/changelistWorkspaces';

// ANSI color codes for output channel formatting
const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';
const CYAN = '\x1b[36m';
const DIM = '\x1b[2m';

/**
 * Map a 2-char git porcelain status to an ANSI-colored status label.
 */
function colorizeStatus(status: string): string {
	if (status === '??') {
		return `${GREEN}??${RESET}`;
	}

	const index = status[0];
	const working = status[1];

	// Conflicts
	if (index === 'U' || working === 'U' ||
		(index === 'A' && working === 'A') ||
		(index === 'D' && working === 'D')) {
		return `${RED}${status}${RESET}`;
	}

	// Deleted
	if (working === 'D' || index === 'D') {
		return `${RED}${status}${RESET}`;
	}

	// Added
	if (index === 'A') {
		return `${GREEN}${status}${RESET}`;
	}

	// Modified
	if (working === 'M' || index === 'M') {
		return `${YELLOW}${status}${RESET}`;
	}

	// Renamed / Copied
	if (index === 'R' || index === 'C') {
		return `${YELLOW}${status}${RESET}`;
	}

	return status;
}

/**
 * Show formatted changelist status for every open repository in the output channel.
 */
export async function showFormattedStatus(
	outputChannel: vscode.OutputChannel,
	workspaces: ChangelistWorkspaces
): Promise<void> {
	const all = workspaces.getWorkspaces();
	outputChannel.clear();
	for (const [index, workspace] of all.entries()) {
		if (index > 0) {
			outputChannel.appendLine('');
		}
		await appendWorkspaceStatus(outputChannel, workspace, workspaces, all.length > 1);
	}
	outputChannel.show(true);
}

async function appendWorkspaceStatus(
	outputChannel: vscode.OutputChannel,
	workspace: ChangelistWorkspace,
	workspaces: ChangelistWorkspaces,
	includeRepoLabel: boolean
): Promise<void> {
	const gitRoot = workspace.getGitRoot();
	const store = workspace.getChangelistStore();
	store.load();
	const archives = workspace.getArchives();

	let gitStatusMap: Map<string, string>;
	try {
		gitStatusMap = await getGitStatus(gitRoot);
	} catch {
		vscode.window.showErrorMessage('git-cl: Failed to read git status.');
		return;
	}

	const changelists = store.getAll();
	const activeNames = Object.keys(changelists);

	const headerSuffix = includeRepoLabel ? ` — ${workspaces.getRepoLabel(gitRoot)}` : '';
	outputChannel.appendLine(`${BOLD}=== git-cl status${headerSuffix} ===${RESET}`);
	outputChannel.appendLine('');

	// Active changelists section
	const assignedFiles = new Set<string>();

	if (activeNames.length > 0) {
		outputChannel.appendLine(`${BOLD}Active Changelists:${RESET}`);
		outputChannel.appendLine('');

		for (const name of activeNames) {
			const files = changelists[name];
			outputChannel.appendLine(`  ${BOLD}${CYAN}${name}${RESET} ${DIM}(${files.length} file${files.length !== 1 ? 's' : ''})${RESET}`);
			for (const filePath of files) {
				assignedFiles.add(filePath);
				const status = gitStatusMap.get(filePath);
				if (status) {
					outputChannel.appendLine(`    ${colorizeStatus(status)} ${filePath}`);
				} else {
					outputChannel.appendLine(`    ${DIM}  ${RESET} ${filePath} ${DIM}(clean)${RESET}`);
				}
			}
			outputChannel.appendLine('');
		}
	} else {
		outputChannel.appendLine(`${DIM}No active changelists.${RESET}`);
		outputChannel.appendLine('');
	}

	// Archived branches section
	if (archives.length > 0) {
		outputChannel.appendLine(`${BOLD}Archived Changelists:${RESET}`);
		outputChannel.appendLine('');
		for (const entry of archives) {
			const date = new Date(entry.timestamp).toLocaleString();
			const source = entry.sourceBranch ? `from ${entry.sourceBranch}, ` : '';
			outputChannel.appendLine(`  ${BOLD}${CYAN}${entry.name}${RESET} ${DIM}(${entry.syncState}, ${entry.files.length} file(s), ${source}${date})${RESET}`);
			for (const file of entry.files) {
				outputChannel.appendLine(`    ${DIM}${file.status} ${file.path}${RESET}`);
			}
			outputChannel.appendLine('');
		}
	}

	// Unassigned files section
	const unassigned: [string, string][] = [];
	for (const [filePath, status] of gitStatusMap) {
		if (!assignedFiles.has(filePath)) {
			unassigned.push([filePath, status]);
		}
	}

	if (unassigned.length > 0) {
		outputChannel.appendLine(`${BOLD}Unassigned Files:${RESET}`);
		outputChannel.appendLine('');
		for (const [filePath, status] of unassigned) {
			outputChannel.appendLine(`    ${colorizeStatus(status)} ${filePath}`);
		}
		outputChannel.appendLine('');
	}

	// Summary
	const totalActive = activeNames.reduce(
		(sum, name) => sum + changelists[name].length, 0
	);
	outputChannel.appendLine(
		`${DIM}${activeNames.length} changelist(s), ${totalActive} assigned file(s), ` +
		`${unassigned.length} unassigned, ${archives.length} archived${RESET}`
	);
}
