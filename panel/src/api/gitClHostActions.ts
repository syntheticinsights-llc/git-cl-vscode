import { sendHostCustom } from 'vscode-panel-kit/client';
import type { ChangeEntry } from './client';

type HostChangeSection = 'staged' | 'unstaged';

export function notifyHostSelectRepo(repo: string): void {
  sendHostCustom('select-repo', { repo });
}

export function openWorkingTreeDiffInHost(repo: string, path: string, renameFrom?: string): void {
  sendHostCustom('open-working-diff', {
    repo,
    path,
    ...(renameFrom !== undefined ? { renameFrom } : {}),
  });
}

export function openChangeDiffInHost(repo: string, entry: ChangeEntry, section: HostChangeSection): void {
  sendHostCustom('open-change-diff', { repo, entry, section });
}

export function openArchiveDiffInHost(repo: string, archive: string, path: string): void {
  sendHostCustom('open-archive-diff', { repo, archive, path });
}

export function openSourceFileInHost(repo: string, path: string): void {
  sendHostCustom('open-source-file', { repo, path, line: 1 });
}

export function copyTextInHost(text: string): void {
  sendHostCustom('copy-text', { text });
}
