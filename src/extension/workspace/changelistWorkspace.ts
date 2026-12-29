import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { ChangelistStore } from '../../core/changelists/changelistStore';
import {
	ChangesSnapshot,
	emptyChangesSnapshot,
} from '../../core/git/changeStatus';
import { ViewMode } from '../../core/fileTree';
import { getGitStatusSnapshot, getHeadCommit, getWorkingTreeLineStats, GitStatusMap } from '../../core/git/gitUtils';
import { groupBySharedPrefix, PrefixGroupingNode } from '../../core/changelists/prefixGrouping';
import { groupedRenames, visibleFiles } from '../../core/git/renames';
import { detectRenamePairs } from '../../core/git/renamePairing';
import { ImportOnlyDetector } from '../../core/git/importOnlyFiles';
import { ArchiveEntry, ArchiveSnapshotCache, listArchiveEntries } from '../../core/changelists/archiveStore';
import type { ArchiveFileEntry } from '../../core/changelists/archiveFiles';
import {
	classifyStagingState,
	FileStagingState,
	StagingSummary,
	summarizeStaging,
} from '../../core/git/stagingState';
import { unassignedFiles } from '../../core/changelists/unassigned';
import { getUntrackedLineStats, LineStats } from '../../core/git/untrackedStats';
import { getBuiltinGitRepository } from './builtinGit';
import { HeadContentProvider } from '../diff/headContentProvider';
import { IndexContentProvider } from '../diff/indexContentProvider';
import { WorkingTreeFileState } from '../diff/workingTreeDiff';
import { RepoRef } from './workspaceRepos';
import { GroupRef } from '../tree/treeNodes';
import { compareWorkspaceCaches, WorkspaceCaches } from './workspaceCacheDiff';
import { ChangelistViewSettings } from './changelistViewSettings';

export interface WorkspaceDataChange {
	readonly repoSummaryChanged: boolean;
	readonly listDataChanged: boolean;
	readonly filesDataChanged: boolean;
	readonly changesDataChanged: boolean;
}

/**
 * Shared state and repository coordinator behind the two native views:
 * the Changelists list and the Files tree for the selected changelist.
 */
export class ChangelistWorkspace implements vscode.Disposable {
	private readonly _onDidChangeData = new vscode.EventEmitter<WorkspaceDataChange>();
	readonly onDidChangeData = this._onDidChangeData.event;

	private readonly changelistStore: ChangelistStore;
	private readonly archiveCache = new ArchiveSnapshotCache();
	private readonly importOnlyDetector = new ImportOnlyDetector();
	private readonly disposables: vscode.Disposable[] = [];
	private repoWatchers: vscode.Disposable[] = [];

	private refreshTimeout: ReturnType<typeof setTimeout> | undefined;
	private lastWarnedMissingFiles = new Set<string>();
	private lastGitStatusSignature: string | undefined;
	private refreshToken = 0;
	private ready = false;

	// Cached data from the last refresh
	private cachedChangelists: Record<string, string[]> = {};
	private cachedArchives: ArchiveEntry[] = [];
	private cachedGitStatus: GitStatusMap = new Map();
	private cachedChanges: ChangesSnapshot = emptyChangesSnapshot();
	private cachedChangesError: string | undefined;
	private cachedRenames = new Map<string, string>();
	private cachedUnassigned: string[] = [];
	private cachedLineStats = new Map<string, LineStats>();
	private cachedImportOnly: ReadonlySet<string> = new Set();

	private readonly gitRoot: string;
	private readonly gitCommonDir: string;
	private readonly gitDir: string;
	private readonly headContentProvider: HeadContentProvider;
	private readonly indexContentProvider: IndexContentProvider;
	private lastHeadCommit: string | null | undefined;
	private lastIndexStamp: string | undefined;

	constructor(
		repo: RepoRef,
		private readonly settings: ChangelistViewSettings,
		private readonly outputChannel: vscode.OutputChannel | undefined,
		headContentProvider: HeadContentProvider,
		indexContentProvider: IndexContentProvider
	) {
		this.gitRoot = repo.root;
		this.gitCommonDir = repo.commonDir;
		this.gitDir = repo.gitDir;
		this.changelistStore = new ChangelistStore(this.gitRoot, this.gitCommonDir);
		this.headContentProvider = headContentProvider;
		this.indexContentProvider = indexContentProvider;
		this.disposables.push(this._onDidChangeData);

		this.setupDocumentListeners();
		this.setupRepoWatchers();
		this.refresh().catch(err => {
			const msg = err instanceof Error ? err.message : String(err);
			this.outputChannel?.appendLine(`git-cl: Initial refresh error: ${msg}`);
		});
	}

	/** Whether the first full snapshot has been applied. */
	isReady(): boolean {
		return this.ready;
	}

	getViewMode(): ViewMode {
		return this.settings.getViewMode();
	}

	/** Number of changed files in the last snapshot, used by the repository navigation column. */
	getChangedFileCount(): number {
		return this.cachedGitStatus.size;
	}

	/** The real index split for the Changes column, independent of changelists. */
	getChanges(): ChangesSnapshot {
		return this.cachedChanges;
	}

	/** Why the last git status read failed, if it failed; the Changes column shows this instead of an empty repo. */
	getChangesError(): string | undefined {
		return this.cachedChangesError;
	}

	/** Active changelists only; shared by the list badge and repository column. */
	getChangelistCount(): number {
		return Object.keys(this.cachedChangelists).length;
	}

	/** Whether changelists sharing a name prefix fold under a group header. */
	isPrefixGroupingEnabled(): boolean {
		return this.settings.isPrefixGroupingEnabled();
	}

	getCompactFolders(): boolean {
		return this.settings.getCompactFolders();
	}

	getChangelistNames(): string[] {
		return Object.keys(this.cachedChangelists);
	}

	getArchives(): readonly ArchiveEntry[] {
		return this.cachedArchives;
	}

	getArchive(name: string): ArchiveEntry | undefined {
		return this.cachedArchives.find(entry => entry.name === name);
	}

	getArchiveFile(archiveName: string, filePath: string): ArchiveFileEntry | undefined {
		return this.getArchive(archiveName)?.files.find(file => file.path === filePath);
	}

	hasUnassignedFiles(): boolean {
		return this.cachedUnassigned.length > 0;
	}

	getChangelistStore(): ChangelistStore {
		return this.changelistStore;
	}

	getGitRoot(): string {
		return this.gitRoot;
	}

	logDiagnostic(message: string): void {
		this.outputChannel?.appendLine(`[${new Date().toISOString()}] git-cl: ${message}`);
	}

	/** Clears cached HEAD contents and notifies open `git-cl-head` diff editors for this repo to reload. */
	reloadHeadDocuments(): void {
		this.headContentProvider.reloadRepository(this.gitRoot);
	}

	/** Every selectable row identity in displayed order, with prefix groups flattened away. */
	getGroupRefs(): GroupRef[] {
		const changelists = this.orderedChangelistNames()
			.map((name): GroupRef => ({ repoRoot: this.gitRoot, type: 'changelist', name }));
		const unassigned: GroupRef[] = this.cachedUnassigned.length > 0
			? [{ repoRoot: this.gitRoot, type: 'unassigned' }]
			: [];
		const archives = this.cachedArchives
			.map((entry): GroupRef => ({ repoRoot: this.gitRoot, type: 'archive', name: entry.name }));
		return [...changelists, ...unassigned, ...archives];
	}

	getGroupFiles(group: GroupRef): readonly string[] {
		switch (group.type) {
			case 'changelist': return this.cachedChangelists[group.name] ?? [];
			case 'archive': return this.getArchive(group.name)?.files.map(file => file.path) ?? [];
			case 'unassigned': return this.cachedUnassigned;
		}
	}

	getGroupRenames(group: GroupRef): Map<string, string> {
		if (group.type === 'archive') {
			const renames = new Map<string, string>();
			for (const file of this.getArchive(group.name)?.files ?? []) {
				if (file.renamedFrom) {
					renames.set(file.path, file.renamedFrom);
				}
			}
			return renames;
		}
		return groupedRenames(this.cachedRenames, this.getGroupFiles(group));
	}

	getVisibleFiles(group: GroupRef): string[] {
		if (group.type === 'archive') {
			return [...this.getGroupFiles(group)];
		}
		return visibleFiles(this.getGroupFiles(group), this.getGroupRenames(group));
	}

	getGroupLineStats(group: GroupRef): LineStats | undefined {
		if (group.type === 'archive') {
			let additions = 0;
			let deletions = 0;
			for (const file of this.getArchive(group.name)?.files ?? []) {
				additions += file.lineStats?.additions ?? 0;
				deletions += file.lineStats?.deletions ?? 0;
			}
			return additions > 0 || deletions > 0 ? { additions, deletions } : undefined;
		}
		let additions = 0;
		let deletions = 0;
		for (const filePath of this.getVisibleFiles(group)) {
			const stats = this.cachedLineStats.get(filePath);
			if (stats) {
				additions += stats.additions;
				deletions += stats.deletions;
			}
		}
		return additions > 0 || deletions > 0 ? { additions, deletions } : undefined;
	}

	getArchiveFileLineStats(archiveName: string, filePath: string): LineStats | undefined {
		return this.getArchiveFile(archiveName, filePath)?.lineStats;
	}

	getFileLineStats(filePath: string): LineStats | undefined {
		return this.cachedLineStats.get(filePath);
	}

	getFileStatus(filePath: string): string | undefined {
		return this.cachedGitStatus.get(filePath);
	}

	getFileStagingState(filePath: string, renamedFrom?: string): FileStagingState {
		return classifyStagingState(
			renamedFrom ? [filePath, renamedFrom] : [filePath],
			this.cachedGitStatus
		);
	}

	/** Whether the last refresh found this file changed only in its import statements. */
	isImportOnlyFile(filePath: string): boolean {
		return this.cachedImportOnly.has(filePath);
	}

	getGroupStagingSummary(group: GroupRef): StagingSummary {
		if (group.type === 'archive') {
			const total = this.getVisibleFiles(group).length;
			return { total, staged: 0, partial: 0, unstaged: 0, conflicts: 0 };
		}
		return summarizeStaging(
			this.getVisibleFiles(group),
			this.getGroupRenames(group),
			this.cachedGitStatus
		);
	}

	getFilesStagingSummary(files: readonly string[]): StagingSummary {
		return summarizeStaging(files, new Map(), this.cachedGitStatus);
	}

	isFileMissing(filePath: string): boolean {
		const status = this.cachedGitStatus.get(filePath) ?? '  ';
		const isDeleted = status[1] === 'D' || (status[0] === 'D' && status[1] === ' ');
		return !isDeleted && !fs.existsSync(path.join(this.gitRoot, filePath));
	}

	/**
	 * Classifies a file from the cached snapshot so clicking through files opens
	 * diffs immediately without an extra `git status` per click.
	 */
	getFileDiffState(filePath: string, renamedFrom?: string): WorkingTreeFileState {
		const status = this.cachedGitStatus.get(filePath) ?? '  ';
		const isDeleted = status[1] === 'D' || (status[0] === 'D' && status[1] === ' ');
		if (isDeleted) {
			return 'deleted';
		}
		// A paired move keeps its new side untracked in git; the HEAD side is the
		// old path, so the row reviews as old→new instead of a brand-new file.
		if (status === '??' && !renamedFrom) {
			return 'untracked';
		}
		if (!fs.existsSync(path.join(this.gitRoot, filePath))) {
			return 'untracked';
		}
		const isAdded = (status[0] === 'A' || status[1] === 'A') && !renamedFrom;
		if (isAdded) {
			// Newly added binary files have no line stats and cannot be text-diffed against empty HEAD.
			return this.cachedLineStats.has(filePath) ? 'added' : 'untracked';
		}
		return 'changed';
	}

	async assignFiles(targetChangelist: string, filePaths: string[]): Promise<void> {
		if (filePaths.length === 0) {
			return;
		}
		try {
			await this.changelistStore.addFilesLocked(targetChangelist, filePaths);
		} catch (e: unknown) {
			const msg = e instanceof Error ? e.message : String(e);
			vscode.window.showErrorMessage(`git-cl: ${msg}`);
			return;
		}
		await this.refresh();
	}

	async removeFiles(filePaths: string[]): Promise<void> {
		if (filePaths.length === 0) {
			return;
		}
		await this.changelistStore.update(store => {
			for (const filePath of filePaths) {
				const clName = store.findChangelist(filePath);
				if (clName) {
					store.removeFiles(clName, [filePath]);
				}
			}
		});
		await this.refresh();
	}

	async refresh(): Promise<void> {
		const token = ++this.refreshToken;
		const gitRoot = this.gitRoot;
		const changelistStore = this.changelistStore;
		const isStale = () => token !== this.refreshToken;

		changelistStore.load();
		const archivesPromise = listArchiveEntries(
			gitRoot,
			this.archiveCache,
			message => this.logDiagnostic(message)
		).catch((err: unknown) => {
			const msg = err instanceof Error ? err.message : String(err);
			this.logDiagnostic(`Failed to read archive branches: ${msg}`);
			return this.cachedArchives;
		});

		let gitStatus: GitStatusMap;
		let renames = new Map<string, string>();
		let changes: ChangesSnapshot = emptyChangesSnapshot();
		let changesError: string | undefined;
		try {
			({ status: gitStatus, renames, changes } = await getGitStatusSnapshot(gitRoot));
		} catch (err) {
			if (isStale()) {
				return;
			}
			const errMsg = err instanceof Error ? err.message : String(err);
			this.outputChannel?.appendLine(`git-cl: Failed to read git status: ${errMsg}`);
			changesError = errMsg;
			gitStatus = new Map();
		}
		if (isStale()) {
			return;
		}

		const archives = await archivesPromise;
		if (isStale()) {
			return;
		}

		const changelists = changelistStore.getAll();
		const assignedFiles = new Set<string>();
		for (const files of Object.values(changelists)) {
			for (const f of files) {
				assignedFiles.add(f);
			}
		}
		const unassigned = unassignedFiles(gitStatus.keys(), assignedFiles);

		const allActiveFiles = [...assignedFiles, ...unassigned];
		const untracked = allActiveFiles.filter(file => gitStatus.get(file) === '??');

		const [headCommit, trackedStats, untrackedStats, pairing] = await Promise.all([
			getHeadCommit(gitRoot),
			// Fails cleanly on repos with an unborn HEAD; line stats are best-effort.
			getWorkingTreeLineStats(gitRoot).catch(() => new Map<string, LineStats>()),
			getUntrackedLineStats(gitRoot, untracked).catch(() => new Map<string, LineStats>()),
			// Cosmetic pairing only; never let it fail the refresh.
			detectRenamePairs(gitStatus, renames, gitRoot, { isCancelled: isStale }).catch(() => ({
				renames: new Map<string, string>(),
				lineStats: new Map<string, LineStats>(),
			})),
		]);

		if (isStale()) {
			return;
		}

		const importOnly = await this.importOnlyDetector.detect(gitRoot, headCommit, {
			activeFiles: allActiveFiles,
			gitStatus,
			renames,
			pairingRenames: pairing.renames,
			isCancelled: isStale,
			log: message => this.logDiagnostic(message),
		});
		if (isStale()) {
			return;
		}

		const previousCaches = this.currentCaches();
		const wasReady = this.ready;
		this.cachedChangelists = changelists;
		this.cachedArchives = archives;
		this.cachedGitStatus = gitStatus;
		this.cachedChanges = changes;
		this.cachedChangesError = changesError;
		this.cachedRenames = new Map([...renames, ...pairing.renames]);
		this.cachedUnassigned = unassigned;
		this.cachedLineStats = new Map([...trackedStats, ...untrackedStats, ...pairing.lineStats]);
		this.cachedImportOnly = importOnly;
		this.syncBuiltinGit(gitStatus);

		if (this.lastHeadCommit !== undefined && headCommit !== this.lastHeadCommit) {
			this.headContentProvider.reloadRepository(this.gitRoot);
		}
		this.lastHeadCommit = headCommit;
		this.syncIndexDocuments();

		this.warnMissingFiles(changelists, gitStatus);
		this.ready = true;
		this.applySnapshot(previousCaches, wasReady);
	}

	private currentCaches(): WorkspaceCaches {
		return {
			gitStatus: this.cachedGitStatus,
			changes: this.cachedChanges,
			changesError: this.cachedChangesError,
			changelists: this.cachedChangelists,
			archives: this.cachedArchives,
			renames: this.cachedRenames,
			unassigned: this.cachedUnassigned,
			lineStats: this.cachedLineStats,
			importOnly: this.cachedImportOnly,
		};
	}

	/** Tells open index diffs to reload only when the index file itself moved. */
	private syncIndexDocuments(): void {
		const stamp = this.readIndexStamp();
		if (this.lastIndexStamp !== undefined && stamp !== this.lastIndexStamp) {
			this.indexContentProvider.reloadRepository(this.gitRoot);
		}
		this.lastIndexStamp = stamp;
	}

	private readIndexStamp(): string | undefined {
		try {
			const stat = fs.statSync(path.join(this.gitDir, 'index'));
			return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
		} catch {
			return undefined;
		}
	}

	private applySnapshot(previous: WorkspaceCaches, wasReady: boolean): void {
		const previousCount = previous.gitStatus.size;
		const previousChangelistCount = Object.keys(previous.changelists).length;
		const counts = compareWorkspaceCaches(previous, this.currentCaches());
		const summaryChanged = !wasReady ||
			previousCount !== this.cachedGitStatus.size ||
			previousChangelistCount !== this.getChangelistCount();
		const change: WorkspaceDataChange = {
			repoSummaryChanged: summaryChanged,
			listDataChanged: counts.listDataChanged,
			filesDataChanged: counts.filesDataChanged,
			changesDataChanged: counts.changesDataChanged,
		};
		if (
			change.repoSummaryChanged ||
			change.listDataChanged ||
			change.filesDataChanged ||
			change.changesDataChanged
		) {
			this._onDidChangeData.fire(change);
		}
	}

	dispose(): void {
		if (this.refreshTimeout) {
			clearTimeout(this.refreshTimeout);
		}
		for (const watcher of this.repoWatchers) {
			watcher.dispose();
		}
		for (const d of this.disposables) {
			d.dispose();
		}
	}

	/**
	 * The file letters next to names in our views are drawn by the builtin Git
	 * extension's decoration model, not by us. Its watcher can miss deletions
	 * made by external processes (agents, CLI) and then keeps stale `M`
	 * decorations for minutes, while the `git cl` CLI reads fresh status and
	 * stays correct. When our own snapshot changes, nudge that model so the
	 * letters cannot drift from the CLI output.
	 */
	private syncBuiltinGit(gitStatus: GitStatusMap): void {
		const signature = [...gitStatus.entries()]
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([filePath, status]) => `${filePath}\u0000${status}`)
			.join('\u0001');
		if (this.lastGitStatusSignature !== undefined && signature !== this.lastGitStatusSignature) {
			void this.nudgeBuiltinGit();
		}
		this.lastGitStatusSignature = signature;
	}

	/**
	 * Refresh through the repository instance only: the `git.refresh` command
	 * falls back to a repository QuickPick when it cannot resolve its argument,
	 * which hijacks the user's current selection. A repo the builtin has not
	 * opened draws no decorations, so there is nothing to heal anyway.
	 */
	private async nudgeBuiltinGit(): Promise<void> {
		const gitRoot = this.gitRoot;
		const startedAt = Date.now();
		const repository = await getBuiltinGitRepository(gitRoot);
		if (!repository) {
			this.logDiagnostic(`Builtin Git has no repository for ${gitRoot}; skipped refresh.`);
			return;
		}
		try {
			await repository.status();
			this.logDiagnostic(`Refreshed builtin Git for ${gitRoot} in ${Date.now() - startedAt}ms.`);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.logDiagnostic(`Builtin Git refresh failed for ${gitRoot}: ${msg}`);
		}
	}

	private orderedChangelistNames(): string[] {
		const names = Object.keys(this.cachedChangelists);
		if (!this.isPrefixGroupingEnabled()) {
			return names;
		}
		const groups: string[] = [];
		const flat: string[] = [];
		for (const node of groupBySharedPrefix(names, name => name)) {
			if (node.type === 'group') {
				groups.push(...flattenGroupNames(node.children));
			} else {
				flat.push(node.item);
			}
		}
		return [...groups, ...flat];
	}

	private warnMissingFiles(changelists: Record<string, string[]>, gitStatus: GitStatusMap): void {
		const currentMissingFiles = new Set<string>();
		for (const files of Object.values(changelists)) {
			for (const filePath of files) {
				const status = gitStatus.get(filePath);
				const isGitDeleted = status !== undefined &&
					(status[1] === 'D' || (status[0] === 'D' && status[1] === ' '));
				if (!isGitDeleted && !fs.existsSync(path.join(this.gitRoot, filePath))) {
					currentMissingFiles.add(filePath);
				}
			}
		}

		const newlyMissing = [...currentMissingFiles].filter(f => !this.lastWarnedMissingFiles.has(f));
		if (newlyMissing.length > 0) {
			const fileList = newlyMissing.slice(0, 3).join(', ');
			const suffix = newlyMissing.length > 3 ? ` and ${newlyMissing.length - 3} more` : '';
			vscode.window.showWarningMessage(
				`git-cl: ${newlyMissing.length} file(s) in changelists no longer exist on disk: ${fileList}${suffix}`
			);
		}
		this.lastWarnedMissingFiles = currentMissingFiles;
	}

	private setupDocumentListeners(): void {
		this.disposables.push(
			vscode.workspace.onDidSaveTextDocument(document => {
				if (this.ownsPath(document.uri.fsPath)) {
					this.debouncedRefresh();
				}
			})
		);
	}

	private ownsPath(fsPath: string): boolean {
		const relative = path.relative(this.gitRoot, fsPath);
		return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
	}

	private setupRepoWatchers(): void {
		this.watchGitDir(this.gitCommonDir, ['cl.json', 'packed-refs']);
		this.watchRefsDirectory();
		// A linked worktree keeps its own index and HEAD outside the common dir;
		// watching the common dir there would miss every staged change in this checkout.
		this.watchGitDir(this.gitDir, ['index', 'HEAD', 'logs/HEAD']);

		// External tools rewrite and delete files without touching the index, so
		// the per-file watchers above never fire for those. Watch the whole tree
		// as well so the status snapshot — and [syncBuiltinGit]'s nudge of the
		// borrowed decorations — react before they drift visibly stale.
		const treeWatcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(vscode.Uri.file(this.gitRoot), '**')
		);
		treeWatcher.onDidChange(() => this.debouncedRefresh());
		treeWatcher.onDidCreate(() => this.debouncedRefresh());
		treeWatcher.onDidDelete(() => this.debouncedRefresh());
		this.repoWatchers.push(treeWatcher);
	}

	private watchRefsDirectory(): void {
		const refsWatcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(vscode.Uri.file(path.join(this.gitCommonDir, 'refs')), '**')
		);
		refsWatcher.onDidChange(() => this.debouncedRefresh());
		refsWatcher.onDidCreate(() => this.debouncedRefresh());
		refsWatcher.onDidDelete(() => this.debouncedRefresh());
		this.repoWatchers.push(refsWatcher);
	}

	private watchGitDir(gitDir: string, files: readonly string[]): void {
		for (const file of files) {
			const watcher = vscode.workspace.createFileSystemWatcher(
				new vscode.RelativePattern(vscode.Uri.file(gitDir), file)
			);
			watcher.onDidChange(() => this.debouncedRefresh());
			watcher.onDidCreate(() => this.debouncedRefresh());
			watcher.onDidDelete(() => this.debouncedRefresh());
			this.repoWatchers.push(watcher);
		}
	}

	private debouncedRefresh(): void {
		if (this.refreshTimeout) {
			clearTimeout(this.refreshTimeout);
		}
		this.refreshTimeout = setTimeout(() => {
			this.refresh().catch(err => {
				const msg = err instanceof Error ? err.message : String(err);
				this.outputChannel?.appendLine(`git-cl: Refresh error: ${msg}`);
			});
		}, 300);
	}

}

function flattenGroupNames(nodes: readonly PrefixGroupingNode<string>[]): string[] {
	return nodes.flatMap(node =>
		node.type === 'group' ? flattenGroupNames(node.children) : [node.item]
	);
}
