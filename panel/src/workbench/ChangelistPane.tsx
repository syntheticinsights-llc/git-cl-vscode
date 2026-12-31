import { Box, Group, Text } from '@mantine/core';
import { CloudDownload, Eraser, LayersPlus } from 'lucide-react';
import { useMemo } from 'react';
import type { ChangelistSnapshot } from '../api/client';
import { ArchivedSectionRow, ArchiveRow, ChangelistRow, PrefixRow, UnassignedRow } from './GroupRows';
import { IconAction } from './RowPrimitives';
import {
  buildChangelistIndexTree,
  defaultExpandedState,
  type TreeRowModel,
  type WorkbenchActions,
  type WorkbenchSelection,
} from './treeData';
import { TreeView, useTreeExpansion } from './TreeView';

function isSelectedRow(row: TreeRowModel, selection: WorkbenchSelection): boolean {
  if (row.kind === 'changelist') return selection.kind === 'changelist' && selection.name === row.name;
  if (row.kind === 'unassigned') return selection.kind === 'unassigned';
  if (row.kind === 'archive') return selection.kind === 'archive' && selection.name === row.archive.name;
  return false;
}

/** Column 2 (Changelists): clean index of prefix groups, changelists, Unassigned, and collapsible Archives. */
export function ChangelistPane({
  snapshot,
  selection,
  actions,
  isNarrow,
  width,
  onSelect,
  onNewChangelist,
  onPruneAll,
  onFetchArchives,
}: {
  readonly snapshot: ChangelistSnapshot;
  readonly selection: WorkbenchSelection;
  readonly actions: WorkbenchActions;
  readonly isNarrow: boolean;
  readonly width?: number;
  readonly onSelect: (selection: WorkbenchSelection) => void;
  readonly onNewChangelist: () => void;
  readonly onPruneAll: () => void;
  readonly onFetchArchives: () => void;
}) {
  const nodes = useMemo(() => buildChangelistIndexTree(snapshot), [snapshot]);
  const hasExpandable = useMemo(() => nodes.some((node) => (node.children?.length ?? 0) > 0), [nodes]);
  const defaults = useMemo(() => defaultExpandedState(nodes), [nodes]);
  const expansion = useTreeExpansion(defaults, `${snapshot.repo.root}:index`);
  const isBusy = actions.isBusy;

  return (
    <Box
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 'none',
        width: isNarrow ? '100%' : width,
        minWidth: 0,
        minHeight: 0,
        backgroundColor: 'var(--git-cl-surface)',
        borderBottom: isNarrow ? '1px solid var(--git-cl-border)' : undefined,
      }}
    >
      <Group
        justify="space-between"
        wrap="nowrap"
        gap={6}
        px={10}
        style={{ height: 36, flex: 'none', borderBottom: '1px solid var(--git-cl-border)' }}
      >
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <Text size="xs" fw={600} c="dimmed">清单</Text>
          <Text size="xs" c="dimmed">{snapshot.changelists.length}</Text>
        </Group>
        <Group gap={4} wrap="nowrap" style={{ flex: 'none' }}>
          <IconAction
            label="清理全部无变更"
            disabled={isBusy || snapshot.changelists.length === 0}
            onClick={onPruneAll}
          >
            <Eraser size={14} />
          </IconAction>
          <IconAction
            label="拉取远端归档"
            disabled={isBusy}
            onClick={onFetchArchives}
          >
            <CloudDownload size={14} />
          </IconAction>
          <IconAction
            label="新建清单"
            disabled={isBusy || Object.keys(snapshot.files).length === 0}
            onClick={onNewChangelist}
          >
            <LayersPlus size={14} />
          </IconAction>
        </Group>
      </Group>
      <Box style={{ flex: isNarrow ? 'none' : 1, minHeight: 0, overflowY: isNarrow ? 'visible' : 'auto', padding: '4px 6px 12px' }}>
        <TreeView
          ariaLabel="改动清单列表"
          nodes={nodes}
          expandedState={expansion.expandedState}
          onExpandedStateChange={expansion.onExpandedStateChange}
          levelOffset={20}
          renderRow={({ row, expanded, hasChildren }) => {
            const selected = isSelectedRow(row, selection);
            switch (row.kind) {
              case 'prefix':
                return <PrefixRow row={row} expanded={expanded} hasChildren={hasChildren} />;
              case 'changelist':
                return (
                  <ChangelistRow
                    row={row}
                    selected={selected}
                    onSelect={() => onSelect({ kind: 'changelist', name: row.name })}
                    actions={actions}
                    reserveChevronSlot={hasExpandable}
                  />
                );
              case 'unassigned':
                return (
                  <UnassignedRow
                    row={row}
                    selected={selected}
                    onSelect={() => onSelect({ kind: 'unassigned' })}
                    reserveChevronSlot={hasExpandable}
                  />
                );
              case 'archivedSection':
                return <ArchivedSectionRow row={row} expanded={expanded} hasChildren={hasChildren} />;
              case 'archive':
                return (
                  <ArchiveRow
                    row={row}
                    selected={selected}
                    onSelect={() => onSelect({ kind: 'archive', name: row.archive.name })}
                    actions={actions}
                    reserveChevronSlot={hasExpandable}
                  />
                );
              default:
                return null;
            }
          }}
        />
      </Box>
    </Box>
  );
}
