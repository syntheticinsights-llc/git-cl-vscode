import { ActionIcon, Box, Button, Group, Menu, Text } from '@mantine/core';
import { ChevronDown, ChevronUp, Star } from 'lucide-react';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RepoSummary } from '../api/client';
import { useRowReveal } from './RowPrimitives';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const TOGGLE_FALLBACK_WIDTH = 44;
const GAP = 4;

function sortRepos(repos: readonly RepoSummary[]): RepoSummary[] {
  return [...repos].sort((left, right) =>
    Number(right.favorite) - Number(left.favorite)
    || Number(right.changedCount > 0) - Number(left.changedCount > 0)
    || right.changedCount - left.changedCount
    || collator.compare(left.name, right.name));
}

function RepoCapsule({
  repo,
  selected,
  hidden,
  isBusy,
  onSelect,
  onToggleFavorite,
}: {
  readonly repo: RepoSummary;
  readonly selected: boolean;
  readonly hidden: boolean;
  readonly isBusy: boolean;
  readonly onSelect: () => void;
  readonly onToggleFavorite: () => void;
}) {
  const reveal = useRowReveal(false);
  const showStar = !hidden && repo.favorite;
  const branchText = repo.branch ?? '无分支';
  const background = selected
    ? 'var(--mantine-primary-color-light)'
    : reveal.revealed
      ? 'var(--mantine-color-default-hover)'
      : 'transparent';
  return (
    <Menu withinPortal disabled={isBusy}>
      <Menu.ContextMenu>
        <Box
          ref={reveal.ref}
          data-repo-root={repo.root}
          role="button"
          tabIndex={hidden ? -1 : 0}
          aria-pressed={selected}
          aria-hidden={hidden || undefined}
          title={`${repo.name} (${branchText}) · ${repo.changedCount} 个变更\n${repo.root}`}
          onClick={hidden ? undefined : onSelect}
          onKeyDown={(event) => {
            if (hidden || (event.key !== 'Enter' && event.key !== ' ')) return;
            event.preventDefault();
            onSelect();
          }}
          onFocusCapture={reveal.onFocusCapture}
          onBlurCapture={reveal.onBlurCapture}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            height: 26,
            padding: '0 8px',
            flex: 'none',
            maxWidth: 220,
            borderRadius: 999,
            border: `1px solid ${selected ? 'var(--mantine-primary-color-filled)' : 'var(--git-cl-border)'}`,
            backgroundColor: background,
            cursor: hidden ? undefined : 'pointer',
            userSelect: 'none',
            whiteSpace: 'nowrap',
            outline: 'none',
            visibility: hidden ? 'hidden' : 'visible',
            pointerEvents: hidden ? 'none' : undefined,
          }}
        >
          {showStar && (
            <ActionIcon
              type="button"
              aria-label="取消收藏"
              variant="subtle"
              color="yellow"
              size={16}
              disabled={isBusy}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onToggleFavorite();
              }}
            >
              <Star size={11} fill="currentColor" />
            </ActionIcon>
          )}
          <Text size="xs" fw={500} style={{ whiteSpace: 'nowrap', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {repo.name}
          </Text>
          {repo.changedCount > 0 && (
            <Text size="xs" c="dimmed" style={{ flex: 'none', fontVariantNumeric: 'tabular-nums' }}>
              {repo.changedCount}
            </Text>
          )}
        </Box>
      </Menu.ContextMenu>
      <Menu.Dropdown onClick={(event) => event.stopPropagation()}>
        <Menu.Item
          leftSection={<Star size={13} fill={repo.favorite ? 'currentColor' : 'none'} />}
          disabled={isBusy}
          onClick={onToggleFavorite}
        >
          {repo.favorite ? '取消收藏' : '收藏仓库'}
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

/** Compact repo switcher: fits one row with a +N overflow toggle, expanding to wrapped rows on demand. */
export function RepoCapsules({
  repos,
  selectedRepo,
  isBusy,
  onSelectRepo,
  onToggleFavorite,
}: {
  readonly repos: readonly RepoSummary[];
  readonly selectedRepo: string | null;
  readonly isBusy: boolean;
  readonly onSelectRepo: (root: string) => void;
  readonly onToggleFavorite: (repo: RepoSummary) => void;
}) {
  const sorted = useMemo(() => sortRepos(repos), [repos]);
  const [expanded, setExpanded] = useState(false);
  const [fitCount, setFitCount] = useState(Number.MAX_SAFE_INTEGER);
  const listRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const selectedIndex = sorted.findIndex((repo) => repo.root === selectedRepo);

  const measure = useCallback(() => {
    const list = listRef.current;
    if (!list || expanded) return;
    const widths = new Map<string, number>();
    for (const child of Array.from(list.children)) {
      const node = child as HTMLElement;
      widths.set(node.dataset.repoRoot ?? '', node.offsetWidth);
    }
    const toggleWidth = toggleRef.current?.offsetWidth ?? TOGGLE_FALLBACK_WIDTH;
    const available = Math.max(0, list.clientWidth - toggleWidth - GAP);
    const widthOf = (repo: RepoSummary): number => widths.get(repo.root) ?? 0;
    let used = 0;
    let fit = 0;
    for (const repo of sorted) {
      const width = widthOf(repo);
      if (fit > 0 && used + width > available) break;
      used += width + GAP;
      fit += 1;
    }
    if (selectedIndex >= fit && fit > 0 && selectedIndex < sorted.length) {
      let chosen = fit;
      while (chosen > 1) {
        const visible = [...sorted.slice(0, chosen - 1), sorted[selectedIndex]];
        const total = visible.reduce((sum, repo) => sum + widthOf(repo), 0) + GAP * (visible.length - 1);
        if (total <= available) break;
        chosen -= 1;
      }
      fit = chosen;
    }
    setFitCount(fit);
  }, [expanded, sorted, selectedIndex]);

  const visibleCount = expanded ? sorted.length : Math.min(fitCount, sorted.length);
  const hiddenCount = sorted.length - visibleCount;
  const showToggle = expanded || hiddenCount > 0;

  useLayoutEffect(() => {
    measure();
    const list = listRef.current;
    if (!list) return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    if (toggleRef.current) observer.observe(toggleRef.current);
    return () => observer.disconnect();
  }, [measure, showToggle]);

  let display = sorted;
  if (!expanded && hiddenCount > 0 && selectedIndex >= visibleCount) {
    display = [...sorted];
    const [selected] = display.splice(selectedIndex, 1);
    display.splice(visibleCount - 1, 0, selected);
  }

  return (
    <Box style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: GAP }}>
      <Box
        ref={listRef}
        role="tablist"
        aria-label="仓库列表"
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          flexWrap: expanded ? 'wrap' : 'nowrap',
          alignItems: 'center',
          gap: GAP,
          overflow: 'hidden',
          padding: '1px 0',
        }}
      >
        {display.map((repo, index) => (
          <RepoCapsule
            key={repo.root}
            repo={repo}
            selected={repo.root === selectedRepo}
            hidden={!expanded && index >= visibleCount}
            isBusy={isBusy}
            onSelect={() => onSelectRepo(repo.root)}
            onToggleFavorite={() => onToggleFavorite(repo)}
          />
        ))}
      </Box>
      {showToggle && (
        <Button
          ref={toggleRef}
          type="button"
          variant="subtle"
          color="gray"
          size="xs"
          aria-expanded={expanded}
          aria-label={expanded ? '收起仓库列表' : `显示其余 ${hiddenCount} 个仓库`}
          onClick={() => setExpanded((value) => !value)}
          style={{ flex: 'none', height: 26, paddingInline: 6, fontWeight: 500 }}
        >
          <Group gap={3} wrap="nowrap">
            {expanded ? '收起' : `+${hiddenCount}`}
            {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </Group>
        </Button>
      )}
    </Box>
  );
}
