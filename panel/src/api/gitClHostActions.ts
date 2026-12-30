import { postHostMessage } from '../host/vscodeHost';
import type { ChangeEntry } from './client';

type HostChangeSection = 'staged' | 'unstaged';

export function notifyHostSelectRepo(repo: string): void {
  postHostMessage({ type: 'select-repo', repo });
}

export function openWorkingTreeDiffInHost(repo: string, path: string, renameFrom?: string): void {
  postHostMessage({
    type: 'open-working-diff',
    repo,
    path,
    ...(renameFrom !== undefined ? { renameFrom } : {}),
  });
}

export function openChangeDiffInHost(repo: string, entry: ChangeEntry, section: HostChangeSection): void {
  postHostMessage({ type: 'open-change-diff', repo, entry, section });
}

export function openArchiveDiffInHost(repo: string, archive: string, path: string): void {
  postHostMessage({ type: 'open-archive-diff', repo, archive, path });
}

export function openSourceFileInHost(repo: string, path: string): void {
  postHostMessage({ type: 'open-source-file', repo, path, line: 1 });
}
