import { ActionIcon, Box, Group, Select, Text, Tooltip } from '@mantine/core';
import { GitBranch, RefreshCw, Settings, Star } from 'lucide-react';
import type { ReactNode } from 'react';
import type { RepoSummary } from '../api/client';
import { isVsCodeHost } from '../host/vscodeHost';
import { RepoCapsules } from './RepoCapsules';
import { ellipsisStyle } from './RowPrimitives';

function BranchBadge({ branch }: { readonly branch: string | null }) {
  return (
    <Group gap={4} wrap="nowrap" style={{ flex: 'none', padding: '1px 7px', borderRadius: 999, border: '1px solid var(--git-cl-border)' }}>
      <GitBranch size={12} color="var(--mantine-color-dimmed)" style={{ flex: 'none' }} />
      <Text size="xs" c="dimmed" style={{ ...ellipsisStyle, whiteSpace: 'nowrap' }}>{branch ?? '无分支'}</Text>
    </Group>
  );
}

export function TopBar({
  repos,
  selectedRepo,
  showRepoPicker,
  isRefreshing,
  isBusy,
  onSelectRepo,
  onToggleFavorite,
  onRefresh,
  onOpenSettings,
}: {
  readonly repos: RepoSummary[] | null;
  readonly selectedRepo: string | null;
  /** Shown on narrow screens when the capsule strip is hidden. */
  readonly showRepoPicker: boolean;
  readonly isRefreshing: boolean;
  readonly isBusy: boolean;
  readonly onSelectRepo: (root: string) => void;
  readonly onToggleFavorite: (repo: RepoSummary) => void;
  readonly onRefresh: () => void;
  readonly onOpenSettings: () => void;
}) {
  const hostMode = isVsCodeHost();
  const repoList = repos ?? [];
  const data = repoList.map((repo) => ({
    value: repo.root,
    label: `${repo.favorite ? '★ ' : ''}${repo.name} (${repo.branch ?? '无分支'} · ${repo.changedCount})`,
  }));
  const current = repoList.find((repo) => repo.root === selectedRepo) ?? null;
  const favoriteLabel = current?.favorite ? '取消收藏' : '收藏仓库';
  const hasCapsules = !showRepoPicker && repoList.length > 1 && repos !== null;

  const headerStyle = {
    minHeight: 40,
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '4px 12px',
    minWidth: 0,
    backgroundColor: 'var(--git-cl-surface)',
    borderBottom: '1px solid var(--git-cl-border)',
  } as const;

  const action = (label: string, icon: ReactNode, onClick: () => void, disabled = false, loading = false) => (
    <Tooltip label={label} withArrow>
      <ActionIcon
        type="button"
        aria-label={label}
        variant="subtle"
        color="gray"
        size={26}
        disabled={disabled}
        loading={loading}
        onClick={onClick}
      >
        {icon}
      </ActionIcon>
    </Tooltip>
  );

  return (
    <Box component="header" style={headerStyle}>
      <Group gap={10} wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
        {!hostMode && <Text component="h1" size="sm" fw={700} style={{ whiteSpace: 'nowrap', flex: 'none' }}>改动清单</Text>}
        {showRepoPicker && repoList.length > 1 ? (
          <Box style={{ flex: '0 1 220px', minWidth: 130 }}>
            <Select
              aria-label="切换仓库"
              placeholder="选择仓库"
              data={data}
              value={current?.root ?? null}
              onChange={(value) => { if (value !== null) onSelectRepo(value); }}
              allowDeselect={false}
              searchable={data.length > 6}
              nothingFoundMessage="没有匹配的仓库"
              size="xs"
              comboboxProps={{ withinPortal: true }}
            />
          </Box>
        ) : hasCapsules ? (
          <>
            <RepoCapsules
              repos={repoList}
              selectedRepo={selectedRepo}
              isBusy={isBusy}
              onSelectRepo={onSelectRepo}
              onToggleFavorite={onToggleFavorite}
            />
            {current !== null && <BranchBadge branch={current.branch} />}
          </>
        ) : current !== null ? (
          <Group gap={8} wrap="nowrap" style={{ minWidth: 0 }}>
            <Text size="xs" c="dimmed" style={{ flex: 'none' }}>/</Text>
            <Text size="xs" fw={600} title={current.root} style={{ ...ellipsisStyle }}>{current.name}</Text>
            <BranchBadge branch={current.branch} />
          </Group>
        ) : null}
      </Group>
      <Group gap={4} wrap="nowrap" style={{ flex: 'none' }}>
        {(showRepoPicker || repoList.length <= 1) && current !== null && action(
          favoriteLabel,
          <Star size={15} fill={current.favorite ? 'currentColor' : 'none'} />,
          () => onToggleFavorite(current),
          isBusy,
        )}
        {action('刷新', <RefreshCw size={15} />, onRefresh, false, isRefreshing)}
        {!hostMode && action('设置', <Settings size={15} />, onOpenSettings)}
      </Group>
    </Box>
  );
}
