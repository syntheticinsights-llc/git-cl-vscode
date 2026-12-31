import { execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { ChangesSnapshot, parsePorcelainChanges } from './changeStatus';

/** Result of parsing git status --porcelain output */
export type GitStatusMap = Map<string, string>;

/** Options for gitDiff */
export interface DiffOptions {
	staged?: boolean;
}

/**
 * Execute a git command using execFile (no shell) for safety.
 * All commands run with cwd set to the given directory.
 */
function execGitIn(args: string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile('git', args, { cwd, env: env ? { ...process.env, ...env } : undefined, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
			if (error) {
				const msg = stderr.trim() || stdout.trim() || error.message;
				const command = args.find(arg => !arg.startsWith('-')) ?? args[0];
				reject(new Error(`git ${command} failed: ${msg}`));
				return;
			}
			resolve(stdout);
		});
	});
}

/** Runs git in [gitRoot] and returns its trimmed-free stdout. */
export function runGit(gitRoot: string, args: readonly string[]): Promise<string> {
	return execGitIn([...args], gitRoot);
}

/** Runs git in [gitRoot] with extra environment variables, such as a temporary GIT_INDEX_FILE. */
export function runGitWithEnv(
	gitRoot: string,
	args: readonly string[],
	env: NodeJS.ProcessEnv
): Promise<string> {
	return execGitIn([...args], gitRoot, env);
}

export interface GitProcessResult {
	code: number;
	stdout: Buffer;
	stderr: string;
}

/**
 * Runs git and returns its exit code and raw stdout, for commands such as
 * merge-file where a non-zero status is an outcome rather than a process error.
 */
export function runGitProcess(
	gitRoot: string,
	args: readonly string[],
	options: { env?: NodeJS.ProcessEnv; input?: Buffer | string } = {}
): Promise<GitProcessResult> {
	return new Promise((resolve, reject) => {
		const child = spawn('git', [...args], {
			cwd: gitRoot,
			env: options.env ? { ...process.env, ...options.env } : process.env,
			stdio: ['pipe', 'pipe', 'pipe'],
		});
		const chunks: Buffer[] = [];
		let stderr = '';
		let settled = false;
		child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
		child.stderr.on('data', (chunk: Buffer) => {
			stderr += chunk.toString('utf8');
		});
		child.on('error', error => {
			if (!settled) {
				settled = true;
				reject(error);
			}
		});
		child.on('close', code => {
			if (!settled) {
				settled = true;
				resolve({ code: code ?? 1, stdout: Buffer.concat(chunks), stderr });
			}
		});
		if (options.input !== undefined) {
			child.stdin.end(options.input);
		} else {
			child.stdin.end();
		}
	});
}

/**
 * Returns the operation name when git is mid merge, rebase, cherry-pick,
 * revert, or bisect, and undefined otherwise.
 */
export async function detectSpecialGitState(gitRoot: string): Promise<string | undefined> {
	const gitDir = await getGitDir(gitRoot);
	const checks: readonly [string, string][] = [
		['MERGE_HEAD', 'merge'],
		['CHERRY_PICK_HEAD', 'cherry-pick'],
		['REVERT_HEAD', 'revert'],
		['BISECT_LOG', 'bisect'],
		['rebase-merge', 'rebase'],
		['rebase-apply', 'rebase'],
		['sequencer/todo', 'cherry-pick/revert sequence'],
	];
	for (const [entry, operation] of checks) {
		if (fs.existsSync(path.join(gitDir, entry))) {
			return operation;
		}
	}
	return undefined;
}

/**
 * Returns the absolute path to the repository root.
 * Runs `git rev-parse --show-toplevel` from the given directory.
 */
export async function getGitRoot(cwd: string): Promise<string> {
	const output = await execGitIn(['rev-parse', '--show-toplevel'], cwd);
	return output.trim();
}

/**
 * Returns the absolute path to the common git directory.
 * In a regular repo this is `<root>/.git`, in a worktree it resolves to
 * the main repository's `.git` directory (where cl.json lives).
 */
export async function getGitCommonDir(cwd: string): Promise<string> {
	const output = await execGitIn(['rev-parse', '--git-common-dir'], cwd);
	const result = output.trim();
	// --git-common-dir may return a relative path; resolve it
	return path.resolve(cwd, result);
}

/**
 * Returns the per-worktree git directory (where `index` and `HEAD` live).
 * In a linked worktree this is `<commonDir>/worktrees/<name>`, not the common dir.
 */
export async function getGitDir(cwd: string): Promise<string> {
	const output = await execGitIn(['rev-parse', '--git-dir'], cwd);
	const result = output.trim();
	return path.resolve(cwd, result);
}

export interface GitStatusSnapshot {
	/** Repository-relative path → 2-character status code; both sides of a rename are listed separately. */
	status: GitStatusMap;
	/** New path → original path for every rename git detected. */
	renames: Map<string, string>;
	/** Raw staged and unstaged entries, preserving git's own rename pairing per side. */
	changes: ChangesSnapshot;
}

function renameSideCode(code: string, renamedCode: 'A' | 'D'): string {
	return code === 'R' || code === 'C' ? renamedCode : code;
}

/**
 * Parses `git status --porcelain -z` output. A rename entry ("R  new\0old")
 * is split into an add of the new path and a delete of the original, so
 * every path keeps its own status, and the pairing is reported in `renames`.
 */
export function parsePorcelainStatus(output: string): GitStatusSnapshot {
	const status: GitStatusMap = new Map();
	const renames = new Map<string, string>();
	const entries = output.split('\0');
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i];
		if (entry.length < 4) {
			continue;
		}
		const [x, y] = entry;
		const filePath = entry.substring(3);
		const isRename = x === 'R' || y === 'R';
		const hasOrigin = isRename || x === 'C' || y === 'C';
		if (!hasOrigin) {
			status.set(filePath, entry.substring(0, 2));
			continue;
		}
		const origin = entries[++i];
		status.set(filePath, renameSideCode(x, 'A') + renameSideCode(y, 'A'));
		if (isRename && origin) {
			status.set(origin, x === 'R' ? 'D ' : ' D');
			renames.set(filePath, origin);
		}
	}
	return { status, renames, changes: parsePorcelainChanges(output) };
}

export interface GitStatusOptions {
	/** `all` lists the files inside an untracked directory one by one; `no` leaves untracked files out. */
	untrackedFiles?: 'all' | 'no';
}

export async function getGitStatusSnapshot(gitRoot: string, { untrackedFiles = 'all' }: GitStatusOptions = {}): Promise<GitStatusSnapshot> {
	// --no-optional-locks keeps `git status` from refreshing and rewriting the index.
	// Without it every status write fires the index watcher, which schedules another
	// status, and the extension ends up repainting itself in a loop.
	return parsePorcelainStatus(
		await execGitIn(['--no-optional-locks', 'status', '--porcelain', '-z', `--untracked-files=${untrackedFiles}`], gitRoot)
	);
}

/**
 * Returns a map of repository-relative path → 2-character status code
 * (e.g., " M", "??", "A "). Renamed files appear as a delete of the
 * original path plus an add of the new one.
 */
export async function getGitStatus(gitRoot: string): Promise<GitStatusMap> {
	return (await getGitStatusSnapshot(gitRoot)).status;
}

/**
 * Parses `git diff --numstat -z` output into path → line counts. Binary entries
 * map to undefined so callers can still list the file. A path may contain tabs;
 * a rename arrives as `added\tremoved\t\0old\0new\0` and is keyed by its new path.
 */
export function parseNumstatZ(output: string): Map<string, { additions: number; deletions: number } | undefined> {
	const stats = new Map<string, { additions: number; deletions: number } | undefined>();
	const fields = output.split('\0');
	for (let index = 0; index < fields.length; index++) {
		const field = fields[index];
		if (!field) {
			continue;
		}
		// Only the first two tabs separate fields; the path may itself contain tabs.
		const firstTab = field.indexOf('\t');
		const secondTab = field.indexOf('\t', firstTab + 1);
		if (firstTab < 0 || secondTab < 0) {
			continue;
		}
		const added = field.slice(0, firstTab);
		const removed = field.slice(firstTab + 1, secondTab);
		const filePath = field.slice(secondTab + 1);
		const counts = added === '-' || removed === '-'
			? undefined
			: { additions: Number(added), deletions: Number(removed) };
		if (filePath) {
			stats.set(filePath, counts);
		} else {
			// A rename or copy leaves the path empty and stores both paths as the next two fields.
			const oldPath = fields[++index];
			const newPath = fields[++index];
			const target = newPath || oldPath;
			if (target) {
				stats.set(target, counts);
			}
		}
	}
	return stats;
}

/**
 * Line counts of the working tree against HEAD, keyed by repository-relative path.
 *
 * `-z` keeps paths containing tabs or newlines parseable, and running without a
 * pathspec avoids the command-line length limit that a few hundred changed files
 * reach on Windows. A rename arrives as `added\tremoved\t\0old\0new\0`; only the
 * new path gets the counts, because the old one is what disappeared.
 */
export async function getWorkingTreeLineStats(
	gitRoot: string
): Promise<Map<string, { additions: number; deletions: number }>> {
	// --no-optional-locks prevents `git diff HEAD` from refreshing the index and
	// re-triggering the `.git/index` watcher.
	const output = await execGitIn(['--no-optional-locks', 'diff', '--numstat', '-z', 'HEAD'], gitRoot);
	const stats = new Map<string, { additions: number; deletions: number }>();
	for (const [filePath, counts] of parseNumstatZ(output)) {
		if (counts) {
			stats.set(filePath, counts);
		}
	}
	return stats;
}

/**
 * Stages the specified files via `git add`.
 * Paths are resolved relative to git root.
 */
export async function gitAdd(files: string[], gitRoot: string): Promise<void> {
	if (files.length === 0) {
		return;
	}
	await execGitIn(['add', '--', ...files], gitRoot);
}

/**
 * Unstages the specified files via `git reset HEAD`.
 */
export async function gitReset(files: string[], gitRoot: string): Promise<void> {
	if (files.length === 0) {
		return;
	}
	await execGitIn(['reset', 'HEAD', '--', ...files], gitRoot);
}

/**
 * Reverts files to HEAD via `git checkout HEAD --`.
 */
export async function gitCheckout(files: string[], gitRoot: string): Promise<void> {
	if (files.length === 0) {
		return;
	}
	await execGitIn(['--literal-pathspecs', 'checkout', 'HEAD', '--', ...files], gitRoot);
}

/**
 * Returns the subset of [files] that exist in HEAD. Returns an empty set when
 * HEAD is unborn (no commits yet) or when [files] is empty. When HEAD exists a
 * failed query throws, so callers never mistake an error for "not tracked".
 */
export async function getHeadFiles(files: readonly string[], gitRoot: string): Promise<Set<string>> {
	if (files.length === 0) {
		return new Set();
	}
	try {
		const output = await execGitIn(
			['--no-optional-locks', '--literal-pathspecs', 'ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', ...files],
			gitRoot
		);
		return new Set(output.split('\0').filter(Boolean));
	} catch (error: unknown) {
		// An unborn HEAD cannot list files; any failure once HEAD exists must abort the caller.
		if (!await getHeadCommit(gitRoot)) {
			return new Set();
		}
		throw error;
	}
}

/**
 * Removes paths from the git index without touching the working tree.
 * Safe for untracked files and repositories with an unborn HEAD.
 */
export async function gitRemoveFromIndex(files: readonly string[], gitRoot: string): Promise<void> {
	if (files.length === 0) {
		return;
	}
	await execGitIn(['--literal-pathspecs', 'rm', '--cached', '-f', '--ignore-unmatch', '--', ...files], gitRoot);
}

/**
 * Reverts every file in [files] back to HEAD: tracked HEAD entries are restored
 * via `git checkout HEAD --`, while newly created files not in HEAD (untracked,
 * staged additions, or intent-to-add entries) are removed from the index and
 * deleted from disk.
 */
export async function revertFilesToHead(
	files: readonly string[],
	gitRoot: string,
	headFiles?: ReadonlySet<string>
): Promise<{ reverted: string[]; deleted: string[] }> {
	if (files.length === 0) {
		return { reverted: [], deleted: [] };
	}
	const knownInHead = headFiles ?? await getHeadFiles(files, gitRoot);
	const inHead = files.filter(file => knownInHead.has(file));
	const notInHead = files.filter(file => !knownInHead.has(file));

	await gitCheckout(inHead, gitRoot);
	if (notInHead.length > 0) {
		await gitRemoveFromIndex(notInHead, gitRoot);
		await Promise.all(
			notInHead.map(file => fs.promises.rm(path.join(gitRoot, file), { force: true }))
		);
	}
	return { reverted: inHead, deleted: notInHead };
}

/**
 * Commits specified files with the given message.
 * Files are staged first via `git add`, then committed.
 */
export async function gitCommit(files: string[], message: string, gitRoot: string): Promise<void> {
	if (files.length === 0) {
		throw new Error('No files to commit');
	}
	if (!message || message.trim().length === 0) {
		throw new Error('Commit message cannot be empty');
	}
	// Stage the files first
	await gitAdd(files, gitRoot);
	// Commit only the staged files
	await execGitIn(['commit', '-m', message], gitRoot);
}

/**
 * Returns diff output for the specified files.
 * Supports --staged flag via options.
 */
export async function gitDiff(files: string[], gitRoot: string, options?: DiffOptions): Promise<string> {
	const args = ['diff'];
	if (options?.staged) {
		args.push('--staged');
	}
	if (files.length > 0) {
		args.push('--', ...files);
	}
	return execGitIn(args, gitRoot);
}


/**
 * Returns the current branch name, or null if in detached HEAD state.
 */
export async function getCurrentBranch(gitRoot: string): Promise<string | null> {
	try {
		const output = await execGitIn(['symbolic-ref', '--short', 'HEAD'], gitRoot);
		return output.trim() || null;
	} catch {
		// Detached HEAD state
		return null;
	}
}

/**
 * Returns the commit HEAD points to, or null when HEAD is unborn.
 */
export async function getHeadCommit(gitRoot: string): Promise<string | null> {
	try {
		return (await execGitIn(['rev-parse', 'HEAD'], gitRoot)).trim();
	} catch {
		return null;
	}
}

export interface BranchSyncStatus {
	/** Upstream ref such as `origin/main`, or null when the current branch has no upstream. */
	readonly upstream: string | null;
	/** Commits on HEAD not yet pushed to upstream. */
	readonly ahead: number;
	/** Commits on upstream not yet merged into HEAD. */
	readonly behind: number;
	/** Remote to publish an untracked branch to (`origin`, or the sole remote), null if upstream exists or ambiguous. */
	readonly defaultRemote: string | null;
}

/** `origin` wins; otherwise a sole remote is used; no unique choice returns null. */
export function resolveDefaultRemote(remotes: readonly string[]): string | null {
	if (remotes.includes('origin')) {
		return 'origin';
	}
	return remotes.length === 1 ? remotes[0] : null;
}

/**
 * Reads upstream tracking and ahead/behind commit counts for the current branch.
 * Uses `--no-optional-locks` so snapshot refreshes never touch `.git/index`.
 */
export async function getBranchSyncStatus(
	gitRoot: string,
	branch: string | null,
	head: string | null
): Promise<BranchSyncStatus> {
	if (branch === null || head === null) {
		return { upstream: null, ahead: 0, behind: 0, defaultRemote: null };
	}
	try {
		const upstream = (await execGitIn(
			['--no-optional-locks', 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'],
			gitRoot
		)).trim();
		if (upstream) {
			const counts = (await execGitIn(
				['--no-optional-locks', 'rev-list', '--left-right', '--count', '@{upstream}...HEAD'],
				gitRoot
			)).trim();
			const [behindRaw, aheadRaw] = counts.split(/\s+/);
			const behind = Number(behindRaw);
			const ahead = Number(aheadRaw);
			return {
				upstream,
				ahead: Number.isFinite(ahead) ? ahead : 0,
				behind: Number.isFinite(behind) ? behind : 0,
				defaultRemote: null,
			};
		}
	} catch {
		// Current branch has no configured upstream; fall through to check configured remotes.
	}
	try {
		const output = await execGitIn(['--no-optional-locks', 'remote'], gitRoot);
		const remotes = output.split('\n').map(line => line.trim()).filter(Boolean);
		return { upstream: null, ahead: 0, behind: 0, defaultRemote: resolveDefaultRemote(remotes) };
	} catch {
		return { upstream: null, ahead: 0, behind: 0, defaultRemote: null };
	}
}
