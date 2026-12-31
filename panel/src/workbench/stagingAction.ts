import type { SnapshotRepoInfo } from '../api/client';

export type StagingPrimaryAction =
  | { readonly kind: 'commit'; readonly disabled: boolean; readonly label: string }
  | { readonly kind: 'push'; readonly disabled: boolean; readonly label: string; readonly tooltip: string }
  | { readonly kind: 'publish'; readonly disabled: boolean; readonly label: string; readonly tooltip: string };

export function resolvePrimaryAction({
  message,
  hasStaged,
  repo,
  hasConflicts,
  isBusy,
  submitting,
}: {
  readonly message: string;
  readonly hasStaged: boolean;
  readonly repo: SnapshotRepoInfo;
  readonly hasConflicts: boolean;
  readonly isBusy: boolean;
  readonly submitting: boolean;
}): StagingPrimaryAction {
  const blocked = repo.specialState !== null || hasConflicts || isBusy || submitting;
  if (message.trim().length > 0) {
    return { kind: 'commit', disabled: blocked || !hasStaged, label: '提交' };
  }
  if (repo.branch !== null && repo.head !== null) {
    if (repo.upstream !== null && repo.ahead > 0) {
      return {
        kind: 'push',
        disabled: blocked,
        label: `推送 ${repo.ahead}`,
        tooltip: `推送 ${repo.ahead} 个提交到 ${repo.upstream}`,
      };
    }
    if (repo.upstream === null && repo.defaultRemote !== null) {
      return {
        kind: 'publish',
        disabled: blocked,
        label: '发布分支',
        tooltip: `将分支 ${repo.branch} 推送到 ${repo.defaultRemote} 并设置上游跟踪`,
      };
    }
  }
  return { kind: 'commit', disabled: true, label: '提交' };
}

export function syncSummaryText(stagedCount: number, repo: SnapshotRepoInfo): string {
  if (stagedCount > 0) return `已暂存 ${stagedCount} 项`;
  if (repo.ahead > 0 && repo.behind > 0) return `待推送 ${repo.ahead} · 落后 ${repo.behind}`;
  if (repo.ahead > 0) return `待推送 ${repo.ahead} 个提交`;
  if (repo.branch !== null && repo.head !== null && repo.upstream === null && repo.defaultRemote !== null) {
    return '分支尚未推送到远端';
  }
  if (repo.behind > 0) return `落后远端 ${repo.behind} 个提交`;
  return '已暂存 0 项';
}
