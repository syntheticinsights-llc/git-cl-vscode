import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runGit, runGitProcess } from '../git/gitUtils';
import { assertSafeArchivePaths } from './archivePaths';

export interface WorkingTreeBackup {
	readonly directory: string;
	readonly entries: readonly BackedUpFile[];
}

export interface BackedUpFile {
	readonly path: string;
	readonly kind: 'file' | 'symlink' | 'missing';
	readonly mode?: number;
	readonly backupFile?: string;
	readonly linkTarget?: string;
}

export interface RecoveryManifestInput {
	readonly gitRoot: string;
	readonly files: readonly string[];
	readonly indexEntries: Buffer;
	readonly preservedRef?: string;
}

/** Captures target worktree files and exact index entries so a failed archive can be undone. */
export async function captureArchiveBackup(
	gitRoot: string,
	files: readonly string[]
): Promise<{ backup: WorkingTreeBackup; indexEntries: Buffer }> {
	assertSafeArchivePaths(gitRoot, files);
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'git-cl-archive-backup-'));
	const entries: BackedUpFile[] = [];
	try {
		for (let index = 0; index < files.length; index++) {
			const filePath = files[index];
			const fullPath = path.join(gitRoot, filePath);
			let stats: fs.Stats;
			try {
				stats = fs.lstatSync(fullPath);
			} catch {
				entries.push({ path: filePath, kind: 'missing' });
				continue;
			}
			if (stats.isSymbolicLink()) {
				entries.push({ path: filePath, kind: 'symlink', linkTarget: fs.readlinkSync(fullPath) });
				continue;
			}
			if (!stats.isFile()) {
				throw new Error(`"${filePath}" is not a regular file or symbolic link.`);
			}
			const backupFile = path.join(directory, String(index));
			fs.copyFileSync(fullPath, backupFile);
			entries.push({
				path: filePath,
				kind: 'file',
				mode: stats.mode & 0o7777,
				backupFile,
			});
		}
		const indexEntries = await readIndexEntries(gitRoot, files);
		return { backup: { directory, entries }, indexEntries };
	} catch (error) {
		fs.rmSync(directory, { recursive: true, force: true });
		throw error;
	}
}

/** Writes a self-contained recovery manifest next to the preserved backup files. */
export function writeArchiveRecoveryManifest(backup: WorkingTreeBackup, input: RecoveryManifestInput): string {
	const manifestPath = path.join(backup.directory, 'recovery-manifest.json');
	const manifest = {
		gitRoot: input.gitRoot,
		files: input.files,
		preservedRef: input.preservedRef,
		entries: backup.entries,
		indexEntriesBase64: input.indexEntries.toString('base64'),
	};
	fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
	return manifestPath;
}

export function disposeArchiveBackup(backup: WorkingTreeBackup): void {
	fs.rmSync(backup.directory, { recursive: true, force: true });
}

export async function restoreArchiveBackup(
	gitRoot: string,
	files: readonly string[],
	backup: WorkingTreeBackup,
	indexEntries: Buffer
): Promise<void> {
	assertSafeArchivePaths(gitRoot, files);
	for (const entry of backup.entries) {
		const fullPath = path.join(gitRoot, entry.path);
		removeExistingFile(fullPath);
		if (entry.kind === 'missing') {
			continue;
		}
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		if (entry.kind === 'symlink') {
			fs.symlinkSync(entry.linkTarget ?? '', fullPath);
		} else {
			fs.copyFileSync(entry.backupFile ?? '', fullPath);
			fs.chmodSync(fullPath, entry.mode ?? 0o644);
		}
	}
	await writeIndexEntries(gitRoot, files, indexEntries);
}

async function readIndexEntries(gitRoot: string, files: readonly string[]): Promise<Buffer> {
	if (files.length === 0) {
		return Buffer.alloc(0);
	}
	const result = await runGitProcess(gitRoot, [
		'--literal-pathspecs',
		'ls-files',
		'-s',
		'-z',
		'--',
		...files,
	]);
	if (result.code !== 0) {
		throw new Error(`git ls-files failed: ${result.stderr.trim() || result.code}`);
	}
	return result.stdout;
}

async function writeIndexEntries(
	gitRoot: string,
	files: readonly string[],
	indexEntries: Buffer
): Promise<void> {
	for (const batch of batches(files)) {
		await runGit(gitRoot, ['--literal-pathspecs', 'rm', '--cached', '-f', '--ignore-unmatch', '-q', '--', ...batch]);
	}
	if (indexEntries.length === 0) {
		return;
	}
	const result = await runGitProcess(gitRoot, ['update-index', '-z', '--index-info'], { input: indexEntries });
	if (result.code !== 0) {
		throw new Error(`git update-index failed: ${result.stderr.trim() || result.code}`);
	}
}

export function removeExistingFile(fullPath: string): void {
	try {
		fs.rmSync(fullPath, { force: true });
	} catch {
		// Best effort: a directory at a file path will be reported by the caller.
	}
}

export function batches<T>(items: readonly T[], size = 200): T[][] {
	const result: T[][] = [];
	for (let index = 0; index < items.length; index += size) {
		result.push(items.slice(index, index + size));
	}
	return result;
}
