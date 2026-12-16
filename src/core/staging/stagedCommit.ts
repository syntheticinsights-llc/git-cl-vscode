import { spawn } from 'child_process';
import * as crypto from 'crypto';
import { runGit } from '../git/gitUtils';

export interface StagedSnapshot {
	/** Hash of one raw index diff, so contents and file list always describe the same snapshot. */
	readonly fingerprint: string;
	/** Display names of staged files, renamed entries shown as `old -> new`. */
	readonly files: readonly string[];
	/** Repository-relative paths to unstage for this snapshot (both sides of renames). */
	readonly paths: readonly string[];
	readonly hasConflicts: boolean;
	readonly hasStaged: boolean;
}

const MAX_DIFF_CHARS = 120_000;

export async function readStagedSnapshot(gitRoot: string): Promise<StagedSnapshot> {
	const raw = await runGit(gitRoot, [
		'--no-optional-locks',
		'diff',
		'--cached',
		'--raw',
		'--no-abbrev',
		'-z',
		'--find-renames',
	]);
	const parsed = parseRawDiff(raw);
	const fingerprint = crypto.createHash('sha256').update(raw).digest('hex');
	return {
		fingerprint,
		files: parsed.files,
		paths: parsed.paths,
		hasConflicts: parsed.hasConflicts,
		hasStaged: parsed.files.length > 0,
	};
}

export async function readStagedDiff(gitRoot: string): Promise<string> {
	const output = await runGit(gitRoot, [
		'--no-optional-locks',
		'diff',
		'--cached',
		'--no-color',
		'--no-ext-diff',
		'--no-textconv',
		'--no-renames',
		'--unified=3',
		'--src-prefix=a/',
		'--dst-prefix=b/',
	]);
	return output.length > MAX_DIFF_CHARS
		? `${output.slice(0, MAX_DIFF_CHARS)}\n[diff truncated]`
		: output;
}

/** Commits the current index with normal git semantics, including hooks, without staging anything. */
export function commitStagedChanges(gitRoot: string, message: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn('git', ['commit', '--cleanup=whitespace', '-F', '-'], {
			cwd: gitRoot,
			stdio: ['pipe', 'pipe', 'pipe'],
		});
		let stdout = '';
		let stderr = '';
		child.stdout.setEncoding('utf8');
		child.stderr.setEncoding('utf8');
		child.stdout.on('data', (chunk: string) => { stdout += chunk; });
		child.stderr.on('data', (chunk: string) => { stderr += chunk; });
		child.on('error', reject);
		child.on('close', code => {
			if (code === 0) {
				resolve();
				return;
			}
			const detail = stderr.trim() || stdout.trim() || `git commit exited with code ${code}`;
			reject(new Error(detail));
		});
		child.stdin.end(message.endsWith('\n') ? message : `${message}\n`);
	});
}

export interface ParsedRawDiff {
	readonly files: string[];
	readonly paths: string[];
	readonly hasConflicts: boolean;
}

/** Parses `git diff --cached --raw -z` entries without losing special characters in paths. */
export function parseRawDiff(output: string): ParsedRawDiff {
	const tokens = output.split('\0');
	const files: string[] = [];
	const paths: string[] = [];
	let hasConflicts = false;
	let index = 0;
	while (index < tokens.length) {
		const header = tokens[index++];
		if (!header) {
			continue;
		}
		const fields = header.split(' ');
		const status = fields[fields.length - 1] ?? '';
		const kind = status[0] ?? '';
		if (kind === 'R' || kind === 'C') {
			const origin = tokens[index++];
			const destination = tokens[index++];
			if (origin !== undefined) {
				paths.push(origin);
			}
			if (destination !== undefined) {
				paths.push(destination);
				files.push(origin ? `${origin} -> ${destination}` : destination);
			}
			continue;
		}
		const filePath = tokens[index++];
		if (filePath === undefined) {
			continue;
		}
		if (kind === 'U') {
			hasConflicts = true;
		} else if (kind) {
			files.push(filePath);
			paths.push(filePath);
		}
	}
	return { files, paths, hasConflicts };
}
