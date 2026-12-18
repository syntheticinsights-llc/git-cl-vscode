import * as fs from 'fs';
import * as path from 'path';
import { ChangelistStore } from './changelistStore';

/** Shared handle for archive and restore operations on one repository. */
export interface ArchiveWorkspace {
	readonly changelistStore: ChangelistStore;
	readonly gitRoot: string;
}

export class ArchivePathError extends Error {
	constructor(readonly path: string, message: string) {
		super(message);
		this.name = 'ArchivePathError';
	}
}

export class ArchiveStagedChangesError extends Error {
	constructor(
		readonly paths: readonly string[],
		action: 'archive' | 'restore'
	) {
		const verb = action === 'archive' ? 'archive' : 'restore';
		super(`Cannot ${verb} because these files have staged changes that would be lost: ${paths.join(', ')}. Unstage or commit them first.`);
		this.name = 'ArchiveStagedChangesError';
	}
}

/** True when staging holds a version that archiving the working tree would discard. */
export function hasArchiveStagedLoss(code: string | undefined): boolean {
	if (!code || code.length < 2) {
		return false;
	}
	const [index, worktree] = code;
	return index !== ' ' && index !== '?' && worktree !== ' ';
}

/** True when a path has any staged change relative to HEAD. */
export function hasAnyStagedChange(code: string | undefined): boolean {
	if (!code || code.length < 2) {
		return false;
	}
	const [index] = code;
	return index !== ' ' && index !== '?';
}

/** Rejects paths that escape the repository or traverse a symbolic-link parent. */
export function assertSafeArchivePaths(gitRoot: string, relativePaths: readonly string[]): void {
	const root = path.resolve(gitRoot);
	for (const relativePath of relativePaths) {
		assertSafeArchivePath(root, relativePath);
	}
}

function assertSafeArchivePath(root: string, relativePath: string): void {
	if (!relativePath || path.isAbsolute(relativePath)) {
		throw new ArchivePathError(relativePath, `Archive path escapes repository: ${relativePath}`);
	}
	const fullPath = path.resolve(root, relativePath);
	if (!isWithinRoot(root, fullPath)) {
		throw new ArchivePathError(relativePath, `Archive path escapes repository: ${relativePath}`);
	}
	const segments = path.relative(root, fullPath).split(path.sep);
	let current = root;
	for (const segment of segments.slice(0, -1)) {
		current = path.join(current, segment);
		let stats: fs.Stats;
		try {
			stats = fs.lstatSync(current);
		} catch {
			return;
		}
		if (stats.isSymbolicLink()) {
			throw new ArchivePathError(
				relativePath,
				`Cannot access "${relativePath}" through symbolic-link parent "${path.relative(root, current)}".`
			);
		}
		if (!stats.isDirectory()) {
			throw new ArchivePathError(
				relativePath,
				`Parent "${path.relative(root, current)}" of "${relativePath}" is not a directory.`
			);
		}
	}
}

export function isWithinRoot(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
