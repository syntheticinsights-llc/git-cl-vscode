/**
 * Commit message documents keep the user's message above a fixed marker and
 * the staged file list below it as `#` comments. Extraction splits only at the
 * last marker, so `#` lines inside the user's own message stay intact.
 */
export const STAGED_FILES_MARKER = '# --- Staged files (not part of the commit message) ---';

export interface ValidatedCommitMessage {
	readonly valid: boolean;
	readonly message: string;
}

export function buildCommitDocument(message: string, stagedFiles: readonly string[]): string {
	const body = message.replace(/\r\n/g, '\n').replace(/\n+$/, '');
	const prefix = body.length > 0 ? `${body}\n\n` : '\n\n';
	return `${prefix}${buildStagedFilesComment(stagedFiles)}`;
}

export function buildStagedFilesComment(stagedFiles: readonly string[]): string {
	const entries = stagedFiles.length > 0
		? stagedFiles.map(file => `#   ${escapeCommentText(file)}`)
		: ['#   (none)'];
	return [
		STAGED_FILES_MARKER,
		'# Files to be committed:',
		...entries,
	].join('\n');
}

/** Character offset where the staged-files comment block starts, or -1. */
export function findCommitCommentStart(text: string): number {
	let offset = 0;
	let found = -1;
	for (const line of text.split('\n')) {
		if (line === STAGED_FILES_MARKER || line === `${STAGED_FILES_MARKER}\r`) {
			found = offset;
		}
		offset += line.length + 1;
	}
	return found;
}

export function extractCommitMessage(text: string): string {
	const start = findCommitCommentStart(text);
	const body = start >= 0 ? text.slice(0, start) : text;
	return body.replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

/**
 * Commit-time validation: the exact expected trailing comment block must be
 * present. VS Code can normalize line endings or insert a final newline on save.
 */
export function validateCommitDocument(
	text: string,
	expectedStagedFiles: readonly string[]
): ValidatedCommitMessage {
	const normalized = text.replace(/\r\n/g, '\n').replace(/\n+$/, '');
	const start = findCommitCommentStart(normalized);
	if (start < 0 || normalized.slice(start) !== buildStagedFilesComment(expectedStagedFiles)) {
		return { valid: false, message: '' };
	}
	const message = normalized.slice(0, start).replace(/\n+$/, '');
	return { valid: true, message };
}

function escapeCommentText(text: string): string {
	return text.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
}
