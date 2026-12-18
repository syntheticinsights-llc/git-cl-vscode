import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getHeadFiles, runGit, runGitProcess, runGitWithEnv } from '../git/gitUtils';
import { batches, removeExistingFile } from './archiveBackup';
import { assertSafeArchivePaths } from './archivePaths';

export class ArchiveRestoreConflictError extends Error {
	constructor(readonly conflicts: readonly string[]) {
		super(`Archive restore has conflicting files: ${conflicts.join(', ')}`);
		this.name = 'ArchiveRestoreConflictError';
	}
}

export class ArchiveGitVersionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ArchiveGitVersionError';
	}
}

/** Stages the current worktree state of affected paths onto HEAD as an unattached commit. */
export async function createOursCommit(
	gitRoot: string,
	head: string,
	affectedPaths: readonly string[]
): Promise<{ tree: string; commit: string }> {
	const present: string[] = [];
	const absent: string[] = [];
	for (const filePath of affectedPaths) {
		const fullPath = path.join(gitRoot, filePath);
		let stats: fs.Stats;
		try {
			stats = fs.lstatSync(fullPath);
		} catch {
			absent.push(filePath);
			continue;
		}
		if (stats.isDirectory()) {
			throw new ArchiveRestoreConflictError([filePath]);
		}
		if (!stats.isFile() && !stats.isSymbolicLink()) {
			throw new Error(`"${filePath}" is not a regular file or symbolic link.`);
		}
		present.push(filePath);
	}
	const headFiles = await getHeadFiles(present, gitRoot);
	const untracked = present.filter(filePath => !headFiles.has(filePath));
	const ignored = await findIgnoredPaths(gitRoot, untracked);
	if (ignored.length > 0) {
		throw new ArchiveRestoreConflictError(ignored);
	}

	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-cl-archive-ours-'));
	try {
		const env = { GIT_INDEX_FILE: path.join(tempDir, 'index') };
		await runGitWithEnv(gitRoot, ['read-tree', 'HEAD'], env);
		for (const batch of batches(present)) {
			await runGitWithEnv(gitRoot, ['--literal-pathspecs', 'add', '--', ...batch], env);
		}
		for (const batch of batches(absent)) {
			await runGitWithEnv(gitRoot, ['--literal-pathspecs', 'rm', '--cached', '-f', '--ignore-unmatch', '-q', '--', ...batch], env);
		}
		const tree = (await runGitWithEnv(gitRoot, ['write-tree'], env)).trim();
		const commit = (await runGit(gitRoot, ['commit-tree', tree, '-p', head, '-m', 'git-cl restore snapshot'])).trim();
		return { tree, commit };
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

async function findIgnoredPaths(gitRoot: string, paths: readonly string[]): Promise<string[]> {
	if (paths.length === 0) {
		return [];
	}
	const result = await runGitProcess(gitRoot, ['check-ignore', '-z', '--stdin'], {
		input: `${paths.join('\0')}\0`,
	});
	if (result.code === 1) {
		return [];
	}
	if (result.code !== 0) {
		throw new Error(`git check-ignore failed: ${result.stderr.trim() || result.code}`);
	}
	return result.stdout.toString('utf8').split('\0').filter(Boolean);
}

/** Hashes HEAD, affected worktree files and their real index entries to detect concurrent edits. */
export async function captureWorkspaceFingerprint(
	gitRoot: string,
	head: string,
	paths: readonly string[]
): Promise<string> {
	const hash = crypto.createHash('sha256');
	hash.update(`head:${head}\0`);
	for (const relative of [...paths].sort()) {
		const fullPath = path.join(gitRoot, relative);
		let stats: fs.Stats;
		try {
			stats = fs.lstatSync(fullPath);
		} catch {
			hash.update(`missing:${relative}\0`);
			continue;
		}
		if (stats.isSymbolicLink()) {
			hash.update(`link:${relative}:${fs.readlinkSync(fullPath)}\0`);
		} else if (stats.isFile()) {
			hash.update(`file:${relative}:${stats.mode & 0o7777}:`);
			hash.update(fs.readFileSync(fullPath));
			hash.update('\0');
		} else {
			hash.update(`other:${relative}\0`);
		}
	}
	const index = await runGitProcess(gitRoot, ['--literal-pathspecs', 'ls-files', '-s', '-z', '--', ...paths]);
	if (index.code !== 0) {
		throw new Error(`git ls-files failed: ${index.stderr.trim() || index.code}`);
	}
	hash.update('index:');
	hash.update(index.stdout);
	return hash.digest('hex');
}

export async function mergeArchiveTree(
	gitRoot: string,
	baseCommit: string,
	oursCommit: string,
	archiveCommit: string
): Promise<string> {
	const result = await runGitProcess(gitRoot, [
		'merge-tree',
		'--write-tree',
		'--name-only',
		'--no-messages',
		'-z',
		`--merge-base=${baseCommit}`,
		oursCommit,
		archiveCommit,
	]);
	const fields = result.stdout.toString('utf8').split('\0');
	if (result.code === 0) {
		const tree = fields[0]?.trim();
		if (!tree) {
			throw new Error('git merge-tree did not return a tree.');
		}
		return tree;
	}
	if (result.code === 1) {
		const conflicts = fields.slice(1).filter(Boolean);
		throw new ArchiveRestoreConflictError(conflicts.length > 0 ? conflicts : ['unknown conflict']);
	}
	throw createMergeTreeError(result.code, result.stderr, result.stdout.toString('utf8'));
}

/** Maps a fatal merge-tree failure to an upgrade hint when Git lacks the option. */
export function createMergeTreeError(code: number, stderr: string, stdout = ''): Error {
	const diagnostic = `${stderr}\n${stdout}`;
	if (/unknown option|usage:|unrecognized|not a git command/i.test(diagnostic)) {
		return new ArchiveGitVersionError(
			'Restoring archives requires Git 2.38 or newer (git merge-tree --write-tree --merge-base). Please upgrade Git and try again.'
		);
	}
	const detail = stderr.trim() || stdout.trim() || `exit code ${code}`;
	return new Error(`git merge-tree failed: ${detail}`);
}

/** Refuses a merged tree that touches paths outside the archive's affected set. */
export async function ensureMergeWithinScope(
	gitRoot: string,
	oursTree: string,
	mergedTree: string,
	allowedPaths: readonly string[]
): Promise<void> {
	if (oursTree === mergedTree) {
		return;
	}
	const output = await runGit(gitRoot, [
		'--literal-pathspecs',
		'diff',
		'--name-only',
		'-z',
		'--no-renames',
		oursTree,
		mergedTree,
	]);
	const allowed = new Set(allowedPaths);
	const outside = output.split('\0').filter(path => path && !allowed.has(path));
	if (outside.length > 0) {
		throw new Error(`Restore would change files outside the archive: ${outside.join(', ')}`);
	}
}

/** Writes present paths from the merged tree via Git and removes paths the tree dropped. */
export async function writeMergedTree(
	gitRoot: string,
	mergedTree: string,
	affectedPaths: readonly string[]
): Promise<void> {
	assertSafeArchivePaths(gitRoot, affectedPaths);
	const mergedFiles = new Set<string>();
	for (const batch of batches(affectedPaths)) {
		const output = await runGit(gitRoot, [
			'--literal-pathspecs',
			'ls-tree',
			'-r',
			'-z',
			'--name-only',
			mergedTree,
			'--',
			...batch,
		]);
		for (const filePath of output.split('\0')) {
			if (filePath) {
				mergedFiles.add(filePath);
			}
		}
	}
	const present = affectedPaths.filter(filePath => mergedFiles.has(filePath));
	const absent = affectedPaths.filter(filePath => !mergedFiles.has(filePath));
	for (const batch of batches(present)) {
		await runGit(gitRoot, ['--literal-pathspecs', 'restore', `--source=${mergedTree}`, '--worktree', '--', ...batch]);
	}
	const root = path.resolve(gitRoot);
	for (const relativePath of absent) {
		const fullPath = path.resolve(root, relativePath);
		removeExistingFile(fullPath);
		removeEmptyParentDirectories(root, fullPath);
	}
}

function removeEmptyParentDirectories(root: string, fullPath: string): void {
	let current = path.dirname(fullPath);
	while (current !== root && current.startsWith(`${root}${path.sep}`)) {
		let stats: fs.Stats;
		try {
			stats = fs.lstatSync(current);
		} catch {
			return;
		}
		if (!stats.isDirectory() || fs.readdirSync(current).length > 0) {
			return;
		}
		fs.rmdirSync(current);
		current = path.dirname(current);
	}
}

/** Resets affected index entries to HEAD, leaving unrelated staged files untouched. */
export async function clearIndexToHead(gitRoot: string, paths: readonly string[]): Promise<void> {
	const unique = [...new Set(paths)];
	if (unique.length === 0) {
		return;
	}
	const headFiles = await getHeadFiles(unique, gitRoot);
	const inHead = unique.filter(file => headFiles.has(file));
	const notInHead = unique.filter(file => !headFiles.has(file));
	for (const batch of batches(inHead)) {
		await runGit(gitRoot, ['--literal-pathspecs', 'reset', '-q', 'HEAD', '--', ...batch]);
	}
	for (const batch of batches(notInHead)) {
		await runGit(gitRoot, ['--literal-pathspecs', 'rm', '--cached', '-f', '--ignore-unmatch', '-q', '--', ...batch]);
	}
}
