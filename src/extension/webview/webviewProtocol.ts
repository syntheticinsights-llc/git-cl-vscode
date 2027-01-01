import type { ChangeArea, ChangeEntry, ChangeKind } from '../../core/git/changeStatus';

/** Host actions the named panel messages drive; the panel host supplies the real implementations. */
export interface WebviewHostActions {
	selectRepository(repoRoot: string): void;
	resolveRepo(input: string): Promise<string>;
	openWorkingDiff(repo: string, filePath: string, renameFrom?: string): Promise<void>;
	openChangeDiff(repo: string, entry: ChangeEntry, area: ChangeArea): Promise<void>;
	openArchiveDiff(repo: string, archive: string, archivePath: string): Promise<void>;
	openSourceFile(repo: string, filePath: string, line: number): Promise<void>;
	copyText(text: string): Promise<void>;
	reportError?(message: string): void;
}

const changeKinds: ReadonlySet<string> = new Set<ChangeKind>([
	'modified',
	'added',
	'deleted',
	'renamed',
	'copied',
	'typechange',
	'untracked',
	'conflicted',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function parseChangeEntry(value: unknown): ChangeEntry | undefined {
	if (!isRecord(value) || !isNonEmptyString(value.path) || typeof value.status !== 'string') {
		return undefined;
	}
	if (typeof value.kind !== 'string' || !changeKinds.has(value.kind)) {
		return undefined;
	}
	return {
		path: value.path,
		...(isNonEmptyString(value.origPath) ? { origPath: value.origPath } : {}),
		kind: value.kind as ChangeKind,
		status: value.status,
	};
}

/**
 * Routes one named custom message from the panel. Malformed or unknown payloads are ignored;
 * errors are reported to the host log instead of thrown so the panel host can fire-and-forget.
 */
export async function handleHostAction(
	name: string,
	payload: unknown,
	deps: WebviewHostActions
): Promise<void> {
	try {
		if (!isRecord(payload)) {
			return;
		}
		switch (name) {
			case 'select-repo':
				if (isNonEmptyString(payload.repo)) {
					deps.selectRepository(payload.repo);
				}
				return;
			case 'open-working-diff': {
				if (!isNonEmptyString(payload.repo) || !isNonEmptyString(payload.path)) {
					return;
				}
				const repo = await deps.resolveRepo(payload.repo);
				const renameFrom = isNonEmptyString(payload.renameFrom) ? payload.renameFrom : undefined;
				await deps.openWorkingDiff(repo, payload.path, renameFrom);
				return;
			}
			case 'open-change-diff': {
				if (!isNonEmptyString(payload.repo)) {
					return;
				}
				const entry = parseChangeEntry(payload.entry);
				if (!entry || (payload.section !== 'staged' && payload.section !== 'unstaged')) {
					return;
				}
				const repo = await deps.resolveRepo(payload.repo);
				await deps.openChangeDiff(repo, entry, payload.section);
				return;
			}
			case 'open-archive-diff': {
				if (!isNonEmptyString(payload.repo) || !isNonEmptyString(payload.archive) || !isNonEmptyString(payload.path)) {
					return;
				}
				const repo = await deps.resolveRepo(payload.repo);
				await deps.openArchiveDiff(repo, payload.archive, payload.path);
				return;
			}
			case 'open-source-file': {
				if (!isNonEmptyString(payload.repo) || !isNonEmptyString(payload.path)) {
					return;
				}
				let line = 1;
				if (payload.line !== undefined) {
					if (typeof payload.line !== 'number' || !Number.isInteger(payload.line) || payload.line < 1) {
						return;
					}
					line = payload.line;
				}
				const repo = await deps.resolveRepo(payload.repo);
				await deps.openSourceFile(repo, payload.path, line);
				return;
			}
			case 'copy-text': {
				if (typeof payload.text !== 'string' || payload.text.length === 0) {
					return;
				}
				await deps.copyText(payload.text);
				return;
			}
			default:
				return;
		}
	} catch (error: unknown) {
		deps.reportError?.(`git-cl: Webview message failed: ${errorText(error)}`);
	}
}
