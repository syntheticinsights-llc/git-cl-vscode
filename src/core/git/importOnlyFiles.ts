import * as fs from 'fs';
import * as path from 'path';
import { runGitProcess, GitStatusMap } from './gitUtils';
import { MAX_BYTES, READ_CONCURRENCY } from './untrackedStats';
import { canBeImportOnly, isImportOnlyChange } from './importOnlyChange';

interface HeadSnapshot {
	readonly commit: string;
	readonly texts: Map<string, string | undefined>;
}

export interface ImportOnlyDetectionInput {
	readonly activeFiles: readonly string[];
	readonly gitStatus: GitStatusMap;
	readonly renames: ReadonlyMap<string, string>;
	readonly pairingRenames: ReadonlyMap<string, string>;
	/** Polled between reads; a stale refresh stops doing further work. */
	readonly isCancelled?: () => boolean;
	readonly log?: (message: string) => void;
}

/**
 * Classifies one refresh's candidates as import-only. HEAD contents are cached
 * per path on the snapshot object of that commit, so an older overlapping
 * refresh can only fill its own snapshot and never the current HEAD's cache.
 */
export class ImportOnlyDetector {
	private head: HeadSnapshot | undefined;

	async detect(
		gitRoot: string,
		headCommit: string | null,
		input: ImportOnlyDetectionInput
	): Promise<ReadonlySet<string>> {
		const result = new Set<string>();
		if (!headCommit) {
			this.head = undefined;
			return result;
		}
		const head = this.headSnapshot(headCommit);
		const candidates = selectCandidates(input);
		if (candidates.length === 0) {
			return result;
		}
		const cancelled = () => input.isCancelled?.() ?? false;
		if (cancelled()) {
			return result;
		}

		const missing = candidates.filter(filePath => !head.texts.has(filePath));
		if (missing.length > 0) {
			try {
				const fetched = await fetchHeadTexts(gitRoot, head.commit, missing);
				for (const [filePath, content] of fetched) {
					head.texts.set(filePath, content);
				}
			} catch (error: unknown) {
				const message = error instanceof Error ? error.message : String(error);
				input.log?.(`Failed to read HEAD content for import-only check: ${message}`);
				return result;
			}
		}
		if (cancelled()) {
			return result;
		}

		const worktreeTexts = await readWorktreeTexts(gitRoot, candidates, cancelled);
		if (cancelled()) {
			return result;
		}
		for (const filePath of candidates) {
			if (isImportOnlyChange(filePath, head.texts.get(filePath), worktreeTexts.get(filePath))) {
				result.add(filePath);
			}
		}
		return result;
	}

	private headSnapshot(commit: string): HeadSnapshot {
		if (this.head?.commit !== commit) {
			this.head = { commit, texts: new Map() };
		}
		return this.head;
	}
}

function selectCandidates(input: ImportOnlyDetectionInput): string[] {
	const renamedPaths = new Set<string>();
	for (const [newPath, oldPath] of [...input.renames, ...input.pairingRenames]) {
		renamedPaths.add(newPath);
		renamedPaths.add(oldPath);
	}
	const candidates: string[] = [];
	const seen = new Set<string>();
	for (const filePath of input.activeFiles) {
		if (seen.has(filePath)) {
			continue;
		}
		seen.add(filePath);
		if (canBeImportOnly(filePath, input.gitStatus.get(filePath), renamedPaths.has(filePath))) {
			candidates.push(filePath);
		}
	}
	return candidates;
}

async function readWorktreeTexts(
	gitRoot: string,
	filePaths: readonly string[],
	cancelled: () => boolean
): Promise<Map<string, string | undefined>> {
	const texts = new Map<string, string | undefined>();
	let cursor = 0;
	const workerCount = Math.min(READ_CONCURRENCY, filePaths.length);
	await Promise.all(Array.from({ length: workerCount }, async () => {
		while (cursor < filePaths.length) {
			if (cancelled()) {
				return;
			}
			const filePath = filePaths[cursor++];
			try {
				const absolute = path.join(gitRoot, filePath);
				const info = await fs.promises.stat(absolute);
				if (!info.isFile() || info.size > MAX_BYTES) {
					continue;
				}
				const bytes = await fs.promises.readFile(absolute);
				texts.set(filePath, bytes.toString('utf8'));
			} catch {
				// Unreadable, vanished, or oversized files simply stay out of the group.
			}
		}
	}));
	return texts;
}

async function fetchHeadTexts(
	gitRoot: string,
	commit: string,
	filePaths: readonly string[]
): Promise<Map<string, string | undefined>> {
	const result = new Map<string, string | undefined>();
	const fetchable: string[] = [];
	for (const filePath of filePaths) {
		if (!result.has(filePath)) {
			result.set(filePath, undefined);
			if (!/[\r\n]/.test(filePath)) {
				fetchable.push(filePath);
			}
		}
	}
	if (fetchable.length === 0) {
		return result;
	}
	const input = fetchable.map(filePath => `${commit}:${filePath}\n`).join('');
	const git = await runGitProcess(gitRoot, ['cat-file', '--batch'], { input });
	if (git.code !== 0) {
		throw new Error(git.stderr.trim() || `git cat-file exited with code ${git.code}`);
	}
	parseBatchOutput(git.stdout, fetchable, result);
	return result;
}

function parseBatchOutput(
	stdout: Buffer,
	filePaths: readonly string[],
	result: Map<string, string | undefined>
): void {
	let offset = 0;
	for (const filePath of filePaths) {
		const newline = stdout.indexOf(0x0a, offset);
		if (newline === -1) {
			throw new Error('Unexpected end of git cat-file output.');
		}
		const header = stdout.subarray(offset, newline).toString('utf8');
		offset = newline + 1;
		if (header.endsWith(' missing') || header.endsWith(' ambiguous')) {
			result.set(filePath, undefined);
			continue;
		}
		const fields = header.split(' ');
		const size = Number(fields[2]);
		if (fields.length < 3 || !Number.isInteger(size) || size < 0) {
			throw new Error(`Unexpected git cat-file header: ${header}`);
		}
		const contentEnd = offset + size;
		if (contentEnd >= stdout.length || stdout[contentEnd] !== 0x0a) {
			throw new Error('Unexpected git cat-file content length.');
		}
		result.set(
			filePath,
			fields[1] === 'blob' && size <= MAX_BYTES
				? stdout.subarray(offset, contentEnd).toString('utf8')
				: undefined
		);
		offset = contentEnd + 1;
	}
}
