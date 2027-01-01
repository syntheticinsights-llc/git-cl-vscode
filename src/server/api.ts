import * as path from 'path';
import { ChangelistStore, sanitizeFilePath, validateChangelistName } from '../core/changelists/changelistStore';
import {
	ArchiveEmptyChangelistError,
	ArchiveEmptySnapshotError,
	ArchiveNameConflictError,
	ArchiveNoChangesError,
	ArchiveDeleteScope,
	archiveChangelist,
	deleteArchive,
	fetchArchives,
	pushArchive,
} from '../core/changelists/archiveOperations';
import { ArchivePathError, ArchiveStagedChangesError, ArchiveWorkspace } from '../core/changelists/archivePaths';
import { ArchiveGitVersionError, ArchiveRestoreConflictError, findRestoreRisks, restoreArchive } from '../core/changelists/archiveRestore';
import { findArchiveEntry, suggestArchiveName } from '../core/changelists/archiveStore';
import {
	readReviewTemplateFile,
	renderReviewPrompt,
	workspaceReviewTemplateFile,
} from '../core/changelists/reviewPrompt';
import { messageOf } from '../core/errors';
import {
	detectSpecialGitState,
	getBranchSyncStatus,
	getCurrentBranch,
	getGitCommonDir,
	getGitStatus,
	getHeadCommit,
	getHeadFiles,
	revertFilesToHead,
	runGitWithEnv,
} from '../core/git/gitUtils';
import { withLock } from '../core/lock';
import { generateCommitMessage } from '../core/staging/commitMessageGenerator';
import { commitStagedChanges, readStagedSnapshot } from '../core/staging/stagedCommit';
import { stageStagingPaths, unstageAllStaged, unstageStagingPaths } from '../core/staging/stagingOperations';
import { WebConfig } from './config';
import { EditorOpenResult } from './editor';
import { RepoSummary, RepoValidationError } from './repos';
import { buildSnapshot } from './snapshot';

export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly code?: string,
		readonly details?: unknown
	) {
		super(message);
		this.name = 'ApiError';
	}
}

export interface ApiRequest {
	method: string;
	pathname: string;
	query: URLSearchParams;
	body?: unknown;
}

export interface ApiResponse {
	status: number;
	body: unknown;
}

export interface SettingsPatch {
	editorUrlTemplate?: string;
	scanRoots?: string[];
	openInCurrentWindow?: boolean;
	commitMessageCommand?: string;
}

export interface RepoFavoriteUpdate {
	favorites: string[];
}

/** Host-specific operations the shared API dispatcher delegates to either the HTTP server or VS Code. */
export interface ApiHost {
	listRepos(): Promise<RepoSummary[]> | RepoSummary[];
	resolveRepo(input: unknown): Promise<string>;
	setFavorite(repo: string, favorite: boolean): Promise<RepoFavoriteUpdate> | RepoFavoriteUpdate;
	readSettings(): WebConfig | Promise<WebConfig>;
	updateSettings(patch: SettingsPatch): WebConfig | Promise<WebConfig>;
	openFile(request: { filePath: string; line: number }): Promise<EditorOpenResult> | EditorOpenResult;
	generateCommitMessage?: (repo: string, command: string) => Promise<string>;
	readReviewTemplate?: (repo: string) => string;
}

const KNOWN_PATHS = new Set([
	'/api/repos',
	'/api/settings',
	'/api/repos/favorite',
	'/api/snapshot',
	'/api/open',
	'/api/archive/files',
	'/api/changelist/review-prompt',
	'/api/changelist/add',
	'/api/changelist/remove',
	'/api/changelist/delete',
	'/api/changelist/prune',
	'/api/changelist/revert',
	'/api/stage',
	'/api/unstage',
	'/api/unstage-all',
	'/api/commit',
	'/api/commit/generate',
	'/api/push',
	'/api/archive/create',
	'/api/archive/push',
	'/api/archive/fetch',
	'/api/archive/restore-check',
	'/api/archive/restore',
	'/api/archive/delete',
]);

function ok(payload: unknown): ApiResponse {
	return { status: 200, body: payload };
}

function requireBody(request: ApiRequest): Record<string, unknown> {
	const value = request.body;
	if (value === undefined || value === null) {
		throw new ApiError(400, 'Request body is required.');
	}
	if (typeof value !== 'object' || Array.isArray(value)) {
		throw new ApiError(400, 'JSON body must be an object.');
	}
	return value as Record<string, unknown>;
}

function requireString(body: Record<string, unknown>, key: string): string {
	const value = body[key];
	if (typeof value !== 'string' || value.trim().length === 0) {
		throw new ApiError(400, `${key} must be a non-empty string.`);
	}
	return value;
}

function optionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
	const value = body[key];
	if (value === undefined) {
		return undefined;
	}
	if (typeof value !== 'boolean') {
		throw new ApiError(400, `${key} must be a boolean.`);
	}
	return value;
}

function requireBoolean(body: Record<string, unknown>, key: string): boolean {
	const value = optionalBoolean(body, key);
	if (value === undefined) {
		throw new ApiError(400, `${key} must be a boolean.`);
	}
	return value;
}

function requireStringArray(body: Record<string, unknown>, key: string): string[] {
	const value = body[key];
	if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || item.trim().length === 0)) {
		throw new ApiError(400, `${key} must be an array of non-empty strings.`);
	}
	return value as string[];
}

function validChangelistName(name: string): string {
	const nameError = validateChangelistName(name);
	if (nameError) {
		throw new ApiError(400, nameError);
	}
	return name;
}

function sanitizeFiles(repo: string, files: readonly string[]): string[] {
	try {
		return files.map(filePath => sanitizeFilePath(filePath, repo));
	} catch (error: unknown) {
		throw new ApiError(400, messageOf(error));
	}
}

async function openStore(repo: string): Promise<ChangelistStore> {
	return new ChangelistStore(repo, await getGitCommonDir(repo));
}

async function locked<T>(repo: string, work: () => Promise<T>): Promise<T> {
	const commonDir = await getGitCommonDir(repo);
	return withLock(commonDir, work);
}

async function repoFromBody(host: ApiHost, body: Record<string, unknown>): Promise<string> {
	return host.resolveRepo(requireString(body, 'repo'));
}

function mapError(error: unknown): ApiError {
	if (error instanceof ApiError) {
		return error;
	}
	if (error instanceof RepoValidationError) {
		return new ApiError(error.status, error.message);
	}
	if (error instanceof ArchivePathError) {
		return new ApiError(400, error.message, 'ARCHIVE_PATH');
	}
	if (error instanceof ArchiveEmptyChangelistError || error instanceof ArchiveNoChangesError) {
		return new ApiError(400, error.message);
	}
	if (error instanceof ArchiveStagedChangesError) {
		return new ApiError(409, error.message, 'ARCHIVE_STAGED_CHANGES', { paths: error.paths });
	}
	if (error instanceof ArchiveRestoreConflictError) {
		return new ApiError(409, error.message, 'ARCHIVE_RESTORE_CONFLICT', { conflicts: error.conflicts });
	}
	if (error instanceof ArchiveGitVersionError) {
		return new ApiError(409, error.message, 'ARCHIVE_GIT_VERSION');
	}
	if (error instanceof ArchiveEmptySnapshotError) {
		return new ApiError(409, error.message, 'ARCHIVE_EMPTY_SNAPSHOT');
	}
	if (error instanceof ArchiveNameConflictError) {
		return new ApiError(409, error.message, 'ARCHIVE_NAME_CONFLICT');
	}
	const message = messageOf(error);
	if (/^Cannot (stage|unstage|archive|restore|commit)/i.test(message) || /^Timed out waiting for the git-cl lock/.test(message)) {
		return new ApiError(409, message);
	}
	return new ApiError(500, message);
}

function errorPayload(error: ApiError): unknown {
	return {
		error: error.message,
		...(error.code ? { code: error.code } : {}),
		...(error.details !== undefined ? { details: error.details } : {}),
	};
}

/** Turns any thrown failure into the JSON error response shared by HTTP and the Webview bridge. */
export function failureResponse(error: unknown): ApiResponse {
	const apiError = mapError(error);
	return { status: apiError.status, body: errorPayload(apiError) };
}

async function routeRequest(request: ApiRequest, host: ApiHost): Promise<ApiResponse> {
	const method = request.method;
	const pathname = request.pathname;
	const route = `${method} ${pathname}`;

	if (!KNOWN_PATHS.has(pathname)) {
		throw new ApiError(404, `Not found: ${pathname}`);
	}

	switch (route) {
		case 'GET /api/settings':
			return ok(await host.readSettings());
		case 'POST /api/settings': {
			const body = requireBody(request);
			const patch: SettingsPatch = {};
			if ('editorUrlTemplate' in body) {
				if (typeof body.editorUrlTemplate !== 'string' || !body.editorUrlTemplate.trim()) {
					throw new ApiError(400, 'editorUrlTemplate must be a non-empty string.');
				}
				patch.editorUrlTemplate = body.editorUrlTemplate.trim();
			}
			if ('scanRoots' in body) {
				const roots = requireStringArray(body, 'scanRoots').map(root => root.trim());
				if (roots.length === 0) {
					throw new ApiError(400, 'scanRoots must not be empty.');
				}
				patch.scanRoots = roots;
			}
			if ('openInCurrentWindow' in body) {
				patch.openInCurrentWindow = requireBoolean(body, 'openInCurrentWindow');
			}
			if ('commitMessageCommand' in body) {
				if (typeof body.commitMessageCommand !== 'string' || !body.commitMessageCommand.trim()) {
					throw new ApiError(400, 'commitMessageCommand must be a non-empty string.');
				}
				patch.commitMessageCommand = body.commitMessageCommand.trim();
			}
			return ok(await host.updateSettings(patch));
		}
		case 'GET /api/repos':
			return ok(await host.listRepos());
		case 'POST /api/repos/favorite': {
			const body = requireBody(request);
			const repoInput = requireString(body, 'repo');
			const favorite = requireBoolean(body, 'favorite');
			const repo = await host.resolveRepo(repoInput);
			const updated = await host.setFavorite(repo, favorite);
			return ok({ ok: true, repo, favorite, favorites: updated.favorites });
		}
		case 'GET /api/snapshot': {
			const repo = await host.resolveRepo(request.query.get('repo'));
			return ok(await buildSnapshot(repo));
		}
		case 'POST /api/open': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const fileInput = requireString(body, 'file');
			let relPath: string;
			try {
				relPath = sanitizeFilePath(fileInput, repo);
			} catch (error: unknown) {
				throw new ApiError(400, messageOf(error));
			}
			let line = 1;
			if (body.line !== undefined) {
				if (typeof body.line !== 'number' || !Number.isInteger(body.line) || body.line < 1) {
					throw new ApiError(400, 'line must be a positive integer.');
				}
				line = body.line;
			}
			const result = await host.openFile({ filePath: path.join(repo, relPath), line });
			return ok(result.opened
				? { ok: true, opened: true }
				: { ok: true, opened: false, reason: result.reason ?? '没有活跃的 VS Code 窗口接受请求' });
		}
		case 'GET /api/archive/files': {
			const repo = await host.resolveRepo(request.query.get('repo'));
			const name = request.query.get('name');
			if (!name || !name.trim()) {
				throw new ApiError(400, 'name is required.');
			}
			const entry = await findArchiveEntry(repo, name);
			if (!entry) {
				throw new ApiError(404, `Archive not found: ${name}`);
			}
			return ok(entry.files);
		}
		case 'GET /api/changelist/review-prompt': {
			const repo = await host.resolveRepo(request.query.get('repo'));
			const nameParam = request.query.get('name');
			if (!nameParam || !nameParam.trim()) {
				throw new ApiError(400, 'name is required.');
			}
			const name = validChangelistName(nameParam);
			const store = await openStore(repo);
			store.load();
			const changelists = store.getAll();
			if (!Object.prototype.hasOwnProperty.call(changelists, name)) {
				throw new ApiError(404, `Changelist not found: ${name}`);
			}
			const template = host.readReviewTemplate
				? host.readReviewTemplate(repo)
				: readReviewTemplateFile(repo, workspaceReviewTemplateFile(repo));
			const prompt = renderReviewPrompt(template, { changelist: name, files: changelists[name] });
			return ok({ prompt });
		}
		case 'POST /api/changelist/add': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const name = validChangelistName(requireString(body, 'name'));
			const files = sanitizeFiles(repo, requireStringArray(body, 'files'));
			const store = await openStore(repo);
			await store.update(current => current.addFiles(name, files));
			return ok({ ok: true });
		}
		case 'POST /api/changelist/remove': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const name = validChangelistName(requireString(body, 'name'));
			const files = sanitizeFiles(repo, requireStringArray(body, 'files'));
			const store = await openStore(repo);
			await store.update(current => current.removeFiles(name, files));
			return ok({ ok: true });
		}
		case 'POST /api/changelist/delete': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const name = validChangelistName(requireString(body, 'name'));
			const store = await openStore(repo);
			const removed = await store.update(current => current.deleteChangelist(name));
			return ok({ ok: true, files: removed });
		}
		case 'POST /api/changelist/prune': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			let names: string[] | undefined;
			if (body.name !== undefined) {
				names = [validChangelistName(requireString(body, 'name'))];
			}
			const status = await getGitStatus(repo);
			const store = await openStore(repo);
			const removed = await store.update(current => {
				const unchanged = current.findUnchangedFiles(status, names);
				for (const [name, stale] of unchanged) {
					current.removeFiles(name, [...stale]);
				}
				const result: Record<string, string[]> = {};
				for (const [name, stale] of unchanged) {
					result[name] = [...stale];
				}
				return result;
			});
			return ok({ ok: true, removed });
		}
		case 'POST /api/changelist/revert': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const files = sanitizeFiles(repo, requireStringArray(body, 'files'));
			const result = await locked(repo, async () => {
				const headFiles = await getHeadFiles(files, repo);
				return revertFilesToHead(files, repo, headFiles);
			});
			return ok(result);
		}
		case 'POST /api/stage': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const files = sanitizeFiles(repo, requireStringArray(body, 'files'));
			const staged = await locked(repo, () => stageStagingPaths(repo, files));
			return ok({ staged });
		}
		case 'POST /api/unstage': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const files = sanitizeFiles(repo, requireStringArray(body, 'files'));
			const unstaged = await locked(repo, () => unstageStagingPaths(repo, files));
			return ok({ unstaged });
		}
		case 'POST /api/unstage-all': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			await locked(repo, () => unstageAllStaged(repo));
			return ok({ ok: true });
		}
		case 'POST /api/commit': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const message = requireString(body, 'message');
			let fingerprint: string | undefined;
			if (body.fingerprint !== undefined) {
				if (typeof body.fingerprint !== 'string' || !body.fingerprint) {
					throw new ApiError(400, 'fingerprint must be a non-empty string.');
				}
				fingerprint = body.fingerprint;
			}
			await locked(repo, async () => {
				const state = await detectSpecialGitState(repo);
				if (state) {
					throw new ApiError(409, `Cannot commit while a ${state} is in progress.`, 'SPECIAL_STATE', { state });
				}
				const snapshot = await readStagedSnapshot(repo);
				if (fingerprint !== undefined && fingerprint !== snapshot.fingerprint) {
					throw new ApiError(409, 'Staged changes changed since the snapshot was loaded.', 'FINGERPRINT_MISMATCH', {
						fingerprint: snapshot.fingerprint,
						files: snapshot.files,
					});
				}
				if (snapshot.hasConflicts) {
					throw new ApiError(409, 'Cannot commit while there are unresolved conflicts.', 'CONFLICTS', { files: snapshot.files });
				}
				if (!snapshot.hasStaged) {
					throw new ApiError(400, 'No staged changes to commit.', 'NOTHING_STAGED');
				}
				await commitStagedChanges(repo, message);
			});
			return ok({ ok: true });
		}
		case 'POST /api/commit/generate': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const snapshot = await readStagedSnapshot(repo);
			if (snapshot.hasConflicts) {
				throw new ApiError(409, 'Cannot generate commit message while there are unresolved conflicts.', 'CONFLICTS', { files: snapshot.files });
			}
			if (!snapshot.hasStaged) {
				throw new ApiError(400, 'No staged changes to commit.', 'NOTHING_STAGED');
			}
			const settings = await host.readSettings();
			const command = settings.commitMessageCommand.trim();
			if (!command) {
				throw new ApiError(400, 'Commit message generator command is not configured.', 'COMMIT_GENERATOR_UNCONFIGURED');
			}
			const message = await (host.generateCommitMessage ?? generateCommitMessage)(repo, command);
			return ok({ message });
		}
		case 'POST /api/push': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const state = await detectSpecialGitState(repo);
			if (state) {
				throw new ApiError(409, `Cannot push while a ${state} is in progress.`, 'SPECIAL_STATE', { state });
			}
			const branch = await getCurrentBranch(repo);
			if (!branch) {
				throw new ApiError(409, 'Cannot push from a detached HEAD.', 'DETACHED_HEAD');
			}
			const head = await getHeadCommit(repo);
			if (!head) {
				throw new ApiError(400, 'Cannot push a branch with no commits yet.', 'UNBORN_HEAD');
			}
			const sync = await getBranchSyncStatus(repo, branch, head);
			if (sync.upstream !== null) {
				try {
					await runGitWithEnv(repo, ['push'], { GIT_TERMINAL_PROMPT: '0' });
				} catch (error: unknown) {
					throw new ApiError(400, messageOf(error));
				}
				return ok({ ok: true, branch, upstream: sync.upstream, published: false });
			}
			if (sync.defaultRemote === null) {
				throw new ApiError(400, 'No unique Git remote configured to publish this branch.', 'NO_REMOTE');
			}
			try {
				await runGitWithEnv(repo, ['push', '--set-upstream', sync.defaultRemote, 'HEAD'], { GIT_TERMINAL_PROMPT: '0' });
			} catch (error: unknown) {
				throw new ApiError(400, messageOf(error));
			}
			return ok({ ok: true, branch, upstream: `${sync.defaultRemote}/${branch}`, published: true });
		}
		case 'POST /api/archive/create': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const changelist = validChangelistName(requireString(body, 'changelist'));
			const keepWorkingChanges = optionalBoolean(body, 'keepWorkingChanges');
			if (keepWorkingChanges === true) {
				throw new ApiError(
					400,
					'keepWorkingChanges is not supported: archiving always restores the working tree to HEAD and removes the changelist.',
					'KEEP_WORKING_CHANGES_UNSUPPORTED'
				);
			}
			let archiveName = changelist;
			if (body.archiveName !== undefined) {
				archiveName = requireString(body, 'archiveName').trim();
			}
			const store = await openStore(repo);
			try {
				await archiveChangelist({ changelistStore: store, gitRoot: repo }, changelist, archiveName);
			} catch (error: unknown) {
				if (error instanceof ArchiveNameConflictError) {
					const suggestedName = await suggestArchiveName(repo, archiveName);
					throw new ApiError(409, error.message, 'ARCHIVE_NAME_CONFLICT', { suggestedName });
				}
				throw error;
			}
			return ok({ ok: true, name: archiveName });
		}
		case 'POST /api/archive/push': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const name = requireString(body, 'name');
			try {
				await pushArchive(repo, name);
			} catch (error: unknown) {
				throw new ApiError(400, messageOf(error));
			}
			return ok({ ok: true });
		}
		case 'POST /api/archive/fetch': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			try {
				await fetchArchives(repo);
			} catch (error: unknown) {
				throw new ApiError(400, messageOf(error));
			}
			return ok({ ok: true });
		}
		case 'POST /api/archive/restore-check': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const name = requireString(body, 'name');
			const entry = await findArchiveEntry(repo, name);
			if (!entry) {
				throw new ApiError(404, `Archive not found: ${name}`);
			}
			const workspace: ArchiveWorkspace = { changelistStore: await openStore(repo), gitRoot: repo };
			return ok(await findRestoreRisks(workspace, entry));
		}
		case 'POST /api/archive/restore': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const name = requireString(body, 'name');
			const force = optionalBoolean(body, 'force');
			const entry = await findArchiveEntry(repo, name);
			if (!entry) {
				throw new ApiError(404, `Archive not found: ${name}`);
			}
			const workspace: ArchiveWorkspace = { changelistStore: await openStore(repo), gitRoot: repo };
			if (force !== true) {
				const risks = await findRestoreRisks(workspace, entry);
				if (risks.conflicts.length > 0 || risks.branchMismatch) {
					throw new ApiError(409, 'Restore has risks; confirm with force to proceed.', 'RESTORE_RISKS', risks);
				}
			}
			await restoreArchive(workspace, entry);
			return ok({ ok: true });
		}
		case 'POST /api/archive/delete': {
			const body = requireBody(request);
			const repo = await repoFromBody(host, body);
			const name = requireString(body, 'name');
			const scopeValue = body.scope === undefined ? 'local' : body.scope;
			if (scopeValue !== 'local' && scopeValue !== 'remote' && scopeValue !== 'both') {
				throw new ApiError(400, 'scope must be local, remote, or both.');
			}
			const scope = scopeValue as ArchiveDeleteScope;
			let remoteTarget: { name: string; sha: string } | undefined;
			if (scope !== 'local') {
				const entry = await findArchiveEntry(repo, name);
				if (!entry?.remote || !entry.remoteSha) {
					throw new ApiError(400, `No remote archive branch "${name}" to delete.`);
				}
				remoteTarget = { name: entry.remote, sha: entry.remoteSha };
			}
			try {
				await deleteArchive(repo, name, scope, remoteTarget);
			} catch (error: unknown) {
				throw new ApiError(400, messageOf(error));
			}
			return ok({ ok: true });
		}
		default:
			throw new ApiError(405, `Method ${method} is not allowed for ${pathname}.`);
	}
}

/**
 * Shared API dispatcher for the HTTP server and the VS Code Webview. Validation, locking, git and
 * changelist work stay here; hosts only supply repository sources, settings, favorites and file opening.
 */
export async function dispatchApi(request: ApiRequest, host: ApiHost): Promise<ApiResponse> {
	try {
		return await routeRequest(request, host);
	} catch (error: unknown) {
		return failureResponse(error);
	}
}
