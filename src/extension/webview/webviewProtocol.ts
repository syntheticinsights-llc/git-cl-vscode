import type { ChangeArea, ChangeEntry, ChangeKind } from '../../core/git/changeStatus';
import type { ApiRequest, ApiResponse } from '../../server/api';

export interface ApiRequestMessage {
	type: 'api-request';
	id: string;
	method: string;
	path: string;
	body?: unknown;
}

export interface SelectRepoMessage {
	type: 'select-repo';
	repo: string;
}

export interface OpenWorkingDiffMessage {
	type: 'open-working-diff';
	repo: string;
	path: string;
	renameFrom?: string;
}

export interface OpenChangeDiffMessage {
	type: 'open-change-diff';
	repo: string;
	entry: ChangeEntry;
	section: ChangeArea;
}

export interface OpenArchiveDiffMessage {
	type: 'open-archive-diff';
	repo: string;
	archive: string;
	path: string;
}

export interface OpenSourceFileMessage {
	type: 'open-source-file';
	repo: string;
	path: string;
	line?: number;
}

export interface ReadyMessage {
	type: 'ready';
}

export type WebviewToHostMessage =
	| ReadyMessage
	| ApiRequestMessage
	| SelectRepoMessage
	| OpenWorkingDiffMessage
	| OpenChangeDiffMessage
	| OpenArchiveDiffMessage
	| OpenSourceFileMessage;

export interface InitMessage {
	type: 'init';
	activeRepo: string | null;
}

export interface ApiResponseMessage {
	type: 'api-response';
	id: string;
	status: number;
	body: unknown;
}

export interface RefreshMessage {
	type: 'refresh';
}

export type HostToWebviewMessage = InitMessage | ApiResponseMessage | RefreshMessage;

/** Host actions the message handler drives; the VS Code provider supplies the real implementations. */
export interface WebviewHostActions {
	postMessage(message: HostToWebviewMessage): void;
	dispatch(request: ApiRequest): Promise<ApiResponse>;
	getActiveRepoRoot(): string | null;
	selectRepository(repoRoot: string): void;
	resolveRepo(input: string): Promise<string>;
	openWorkingDiff(repo: string, filePath: string, renameFrom?: string): Promise<void>;
	openChangeDiff(repo: string, entry: ChangeEntry, area: ChangeArea): Promise<void>;
	openArchiveDiff(repo: string, archive: string, archivePath: string): Promise<void>;
	openSourceFile(repo: string, filePath: string, line: number): Promise<void>;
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

async function handleApiRequest(message: Record<string, unknown>, deps: WebviewHostActions): Promise<void> {
	if (!isNonEmptyString(message.id)) {
		return;
	}
	const id = message.id;
	const respond = (status: number, body: unknown): void => {
		deps.postMessage({ type: 'api-response', id, status, body });
	};
	if (!isNonEmptyString(message.method) || typeof message.path !== 'string') {
		respond(400, { error: 'Invalid API request.' });
		return;
	}
	let url: URL;
	try {
		url = new URL(message.path, 'http://git-cl.localhost');
	} catch {
		respond(400, { error: 'Invalid request path.' });
		return;
	}
	try {
		const response = await deps.dispatch({
			method: message.method.toUpperCase(),
			pathname: url.pathname,
			query: url.searchParams,
			body: message.body,
		});
		respond(response.status, response.body);
	} catch (error: unknown) {
		respond(500, { error: errorText(error) });
	}
}

/**
 * Routes one Webview message. Malformed or unknown messages are ignored; errors are reported to the
 * host log instead of thrown so the provider can fire-and-forget every message.
 */
export async function handleWebviewMessage(raw: unknown, deps: WebviewHostActions): Promise<void> {
	if (!isRecord(raw) || typeof raw.type !== 'string') {
		return;
	}
	try {
		switch (raw.type) {
			case 'ready':
				deps.postMessage({ type: 'init', activeRepo: deps.getActiveRepoRoot() });
				return;
			case 'api-request':
				await handleApiRequest(raw, deps);
				return;
			case 'select-repo':
				if (isNonEmptyString(raw.repo)) {
					deps.selectRepository(raw.repo);
				}
				return;
			case 'open-working-diff': {
				if (!isNonEmptyString(raw.repo) || !isNonEmptyString(raw.path)) {
					return;
				}
				const repo = await deps.resolveRepo(raw.repo);
				const renameFrom = isNonEmptyString(raw.renameFrom) ? raw.renameFrom : undefined;
				await deps.openWorkingDiff(repo, raw.path, renameFrom);
				return;
			}
			case 'open-change-diff': {
				if (!isNonEmptyString(raw.repo)) {
					return;
				}
				const entry = parseChangeEntry(raw.entry);
				if (!entry || (raw.section !== 'staged' && raw.section !== 'unstaged')) {
					return;
				}
				const repo = await deps.resolveRepo(raw.repo);
				await deps.openChangeDiff(repo, entry, raw.section);
				return;
			}
			case 'open-archive-diff': {
				if (!isNonEmptyString(raw.repo) || !isNonEmptyString(raw.archive) || !isNonEmptyString(raw.path)) {
					return;
				}
				const repo = await deps.resolveRepo(raw.repo);
				await deps.openArchiveDiff(repo, raw.archive, raw.path);
				return;
			}
			case 'open-source-file': {
				if (!isNonEmptyString(raw.repo) || !isNonEmptyString(raw.path)) {
					return;
				}
				let line = 1;
				if (raw.line !== undefined) {
					if (typeof raw.line !== 'number' || !Number.isInteger(raw.line) || raw.line < 1) {
						return;
					}
					line = raw.line;
				}
				const repo = await deps.resolveRepo(raw.repo);
				await deps.openSourceFile(repo, raw.path, line);
				return;
			}
			default:
				return;
		}
	} catch (error: unknown) {
		deps.reportError?.(`git-cl: Webview message failed: ${errorText(error)}`);
	}
}
