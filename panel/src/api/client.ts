/**
 * Mirrors the HTTP contract of `src/server/routes.ts`. The server owns every judgement; the page
 * only lays the data out and forwards user intent.
 */

import { panelFetch } from 'vscode-panel-kit/client';

export const UNASSIGNED_GROUP_KEY = '__unassigned__';

export class ApiFailure extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiFailure';
  }
}

export interface WebConfig {
  editorUrlTemplate: string;
  scanRoots: string[];
  favorites: string[];
  openInCurrentWindow: boolean;
  commitMessageCommand: string;
}

export interface SettingsPatch {
  editorUrlTemplate?: string;
  scanRoots?: string[];
  openInCurrentWindow?: boolean;
  commitMessageCommand?: string;
}

export interface OpenFileResult {
  ok: boolean;
  opened: boolean;
  reason?: string;
}

export interface RepoSummary {
  root: string;
  name: string;
  favorite: boolean;
  branch: string | null;
  changelistCount: number;
  changedCount: number;
}

export interface FavoriteResult {
  ok: true;
  repo: string;
  favorite: boolean;
  favorites: string[];
}

export type PrefixGroupingNode =
  | { type: 'group'; prefix: string; children: PrefixGroupingNode[] }
  | { type: 'item'; item: string };

export interface FileTreeFolder {
  path: string;
  label: string;
  folders: FileTreeFolder[];
  files: string[];
}

export type ChangeKind =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'typechange'
  | 'untracked'
  | 'conflicted';

export interface ChangeEntry {
  path: string;
  origPath?: string;
  kind: ChangeKind;
  status: string;
}

export interface ChangesSnapshot {
  staged: ChangeEntry[];
  unstaged: ChangeEntry[];
}

export interface SnapshotRepoInfo {
  root: string;
  name: string;
  branch: string | null;
  head: string | null;
  specialState: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  defaultRemote: string | null;
}

export interface SnapshotChangelist {
  name: string;
  files: string[];
  stagedCount: number;
  unstagedCount: number;
}

export interface SnapshotFileInfo {
  code: string;
  additions: number;
  deletions: number;
  renameFrom?: string;
  importOnly: boolean;
}

export interface SnapshotStaged {
  fingerprint: string;
  hasStaged: boolean;
  hasConflicts: boolean;
  files: string[];
}

export type ArchiveSyncState = 'local' | 'synced' | 'remote' | 'diverged';

export interface ArchiveSummary {
  name: string;
  syncState: ArchiveSyncState;
  timestamp: string;
  fileCount: number;
}

export type ArchiveFileStatus = 'A' | 'M' | 'D' | 'R';

export interface ArchiveLineStats {
  additions: number;
  deletions: number;
}

export interface ArchiveFileEntry {
  path: string;
  renamedFrom?: string;
  status: ArchiveFileStatus;
  lineStats?: ArchiveLineStats;
}

export interface ChangelistSnapshot {
  repo: SnapshotRepoInfo;
  changelists: SnapshotChangelist[];
  prefixTree: PrefixGroupingNode[];
  unassigned: string[];
  fileTreeByGroup: Record<string, FileTreeFolder>;
  files: Record<string, SnapshotFileInfo>;
  changes: ChangesSnapshot;
  stagedSnapshot: SnapshotStaged;
  archives: ArchiveSummary[];
}

export interface RestoreBranchMismatch {
  sourceBranch: string;
  currentBranch: string;
}

export interface RestoreRisks {
  conflicts: string[];
  branchMismatch?: RestoreBranchMismatch;
}

export type ArchiveDeleteScope = 'local' | 'remote' | 'both';

export interface OkResult {
  ok: true;
}

export interface DeleteChangelistResult {
  ok: true;
  files: string[];
}

export interface PruneResult {
  ok: true;
  removed: Record<string, string[]>;
}

export interface StageResult {
  staged: string[];
}

export interface UnstageResult {
  unstaged: string[];
}

export interface ArchiveCreateResult {
  ok: true;
  name: string;
}

export interface PushResult {
  ok: true;
  branch: string;
  upstream: string;
  published: boolean;
}

function unwrapPayload<T>(status: number, payload: unknown): T {
  if (status < 200 || status >= 300) {
    const record = typeof payload === 'object' && payload !== null
      ? payload as Record<string, unknown>
      : {};
    const message = typeof record.error === 'string' ? record.error : `请求失败（${status}）`;
    throw new ApiFailure(
      message,
      status,
      typeof record.code === 'string' ? record.code : undefined,
      record.details,
    );
  }
  return payload as T;
}

async function readJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  return unwrapPayload<T>(response.status, payload);
}

async function sendRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await panelFetch(path, {
      cache: 'no-store',
      ...(body === undefined ? {} : {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    });
  } catch (caught) {
    const reason = caught instanceof Error ? caught.message : String(caught);
    throw new ApiFailure(`无法连接后端服务：${reason}`, 0);
  }
  return readJson<T>(response);
}

function getJson<T>(path: string): Promise<T> {
  return sendRequest<T>('GET', path);
}

function postJson<T>(path: string, body: unknown): Promise<T> {
  return sendRequest<T>('POST', path, body);
}

export function fetchSettings(): Promise<WebConfig> {
  return getJson('/api/settings');
}

export function saveSettings(patch: SettingsPatch): Promise<WebConfig> {
  return postJson('/api/settings', patch);
}

export function openFileInCurrentWindow(repo: string, file: string, line = 1): Promise<OpenFileResult> {
  return postJson('/api/open', { repo, file, line });
}

export function fetchRepos(): Promise<RepoSummary[]> {
  return getJson('/api/repos');
}

export function setFavorite(repo: string, favorite: boolean): Promise<FavoriteResult> {
  return postJson('/api/repos/favorite', { repo, favorite });
}

export function fetchSnapshot(repo: string): Promise<ChangelistSnapshot> {
  return getJson(`/api/snapshot?${new URLSearchParams({ repo })}`);
}

export function fetchArchiveFiles(repo: string, name: string): Promise<ArchiveFileEntry[]> {
  return getJson(`/api/archive/files?${new URLSearchParams({ repo, name })}`);
}

export function fetchReviewPrompt(repo: string, name: string): Promise<{ prompt: string }> {
  return getJson(`/api/changelist/review-prompt?${new URLSearchParams({ repo, name })}`);
}

export function addToChangelist(repo: string, name: string, files: string[]): Promise<OkResult> {
  return postJson('/api/changelist/add', { repo, name, files });
}

export function removeFromChangelist(repo: string, name: string, files: string[]): Promise<OkResult> {
  return postJson('/api/changelist/remove', { repo, name, files });
}

export function deleteChangelist(repo: string, name: string): Promise<DeleteChangelistResult> {
  return postJson('/api/changelist/delete', { repo, name });
}

export function pruneChangelist(repo: string, name?: string): Promise<PruneResult> {
  return postJson('/api/changelist/prune', name === undefined ? { repo } : { repo, name });
}

export function revertFiles(repo: string, files: string[]): Promise<unknown> {
  return postJson('/api/changelist/revert', { repo, files });
}

export function stageFiles(repo: string, files: string[]): Promise<StageResult> {
  return postJson('/api/stage', { repo, files });
}

export function unstageFiles(repo: string, files: string[]): Promise<UnstageResult> {
  return postJson('/api/unstage', { repo, files });
}

export function unstageAll(repo: string): Promise<OkResult> {
  return postJson('/api/unstage-all', { repo });
}

export function commitChanges(repo: string, message: string, fingerprint: string): Promise<OkResult> {
  return postJson('/api/commit', { repo, message, fingerprint });
}

export function generateCommitMessage(repo: string): Promise<{ message: string }> {
  return postJson('/api/commit/generate', { repo });
}

export function pushChanges(repo: string): Promise<PushResult> {
  return postJson('/api/push', { repo });
}

export function createArchive(
  repo: string,
  changelist: string,
  archiveName: string,
): Promise<ArchiveCreateResult> {
  return postJson('/api/archive/create', { repo, changelist, archiveName });
}

export function pushArchive(repo: string, name: string): Promise<OkResult> {
  return postJson('/api/archive/push', { repo, name });
}

export function fetchArchives(repo: string): Promise<OkResult> {
  return postJson('/api/archive/fetch', { repo });
}

export function checkArchiveRestore(repo: string, name: string): Promise<RestoreRisks> {
  return postJson('/api/archive/restore-check', { repo, name });
}

export function restoreArchive(repo: string, name: string, force = false): Promise<OkResult> {
  return postJson('/api/archive/restore', force ? { repo, name, force: true } : { repo, name });
}

export function deleteArchive(repo: string, name: string, scope: ArchiveDeleteScope): Promise<OkResult> {
  return postJson('/api/archive/delete', { repo, name, scope });
}

function detailString(details: unknown, key: string): string | undefined {
  if (typeof details !== 'object' || details === null) {
    return undefined;
  }
  const value = (details as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

function detailStringArray(details: unknown, key: string): string[] {
  if (typeof details !== 'object' || details === null) {
    return [];
  }
  const value = (details as Record<string, unknown>)[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** Turns an API failure into a concise Chinese explanation, falling back to the server message. */
export function describeFailure(caught: unknown): string {
  if (!(caught instanceof ApiFailure)) {
    return caught instanceof Error ? caught.message : String(caught);
  }
  switch (caught.code) {
    case 'FINGERPRINT_MISMATCH':
      return '暂存区已发生变化，已刷新最新状态，请确认后重试。';
    case 'SPECIAL_STATE': {
      const state = detailString(caught.details, 'state');
      return state ? `仓库正处于 ${state} 状态，暂不能执行该操作。` : caught.message;
    }
    case 'DETACHED_HEAD':
      return '当前处于游离 HEAD 状态，无法推送。';
    case 'UNBORN_HEAD':
      return '当前分支还没有任何提交，无法推送。';
    case 'NO_REMOTE':
      return '仓库未配置唯一可用的远端（origin 或单个远端），无法发布分支。';
    case 'CONFLICTS':
      return '存在未解决的冲突，请先处理冲突后再试。';
    case 'NOTHING_STAGED':
      return '没有已暂存的更改可提交。';
    case 'COMMIT_GENERATOR_UNCONFIGURED':
      return '尚未配置提交信息生成命令，请先在设置中填写。';
    case 'ARCHIVE_NAME_CONFLICT':
      return '归档名称已存在，请换一个名称。';
    case 'ARCHIVE_STAGED_CHANGES': {
      const paths = detailStringArray(caught.details, 'paths');
      return paths.length > 0
        ? `这些文件仍有暂存改动，请先取消暂存：${paths.join('、')}`
        : caught.message;
    }
    case 'RESTORE_RISKS':
      return '恢复归档存在风险，请确认后再试。';
    case 'ARCHIVE_RESTORE_CONFLICT': {
      const conflicts = detailStringArray(caught.details, 'conflicts');
      return conflicts.length > 0
        ? `恢复归档时发生冲突：${conflicts.join('、')}；请先撤回或提交这些文件的本地改动再试。`
        : caught.message;
    }
    default:
      return caught.message;
  }
}
