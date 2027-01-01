import { Box, Group, Text } from '@mantine/core';
import {
  Archive, CloudUpload, FoldVertical, Inbox, Layers, List, ListTree, Minus, Plus, RotateCcw, Trash2, UnfoldVertical,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { describeFailure, fetchArchiveFiles, type ChangelistSnapshot } from '../api/client';
import { ArchiveFileRow, ChangelistFileRow } from './FileRows';
import { ArchiveFolderRow, ScopeGroupRow } from './GroupRows';
import { ellipsisStyle, IconAction, LineStats } from './RowPrimitives';
import {
  archiveLineStatsOf,
  buildArchiveFileTree,
  buildScopeFileTree,
  defaultExpandedState,
  hasStagedChanges,
  hasUnstagedChanges,
  lineStatsOf,
  type ArchiveLoadState,
  type ChangelistViewMode,
  type TreeRowModel,
  type WorkbenchActions,
  type WorkbenchSelection,
} from './treeData';
import { TreeView, useTreeExpansion } from './TreeView';

function selectionKey(selection: WorkbenchSelection): string {
  return selection.kind === 'unassigned' ? 'unassigned' : `${selection.kind}:${selection.name}`;
}

/** Column 3 (Files): focused compact file tree for the currently selected changelist, Unassigned, or archive. */
export function FilesPane({
  snapshot,
  selection,
  template,
  actions,
  isNarrow,
  selectedPath,
  onSelectFile,
}: {
  readonly snapshot: ChangelistSnapshot;
  readonly selection: WorkbenchSelection;
  readonly template: string;
  readonly actions: WorkbenchActions;
  readonly isNarrow: boolean;
  readonly selectedPath: string | null;
  readonly onSelectFile: (path: string) => void;
}) {
  const [viewMode, setViewMode] = useState<ChangelistViewMode>('tree');
  const [archiveLoads, setArchiveLoads] = useState<Record<string, ArchiveLoadState>>({});
  const pending = useRef<Set<string>>(new Set());
  const repoRoot = snapshot.repo.root;
  const listMode = viewMode === 'list';

  useEffect(() => { setArchiveLoads({}); }, [repoRoot, snapshot.archives]);

  const selectedArchive = selection.kind === 'archive'
    ? snapshot.archives.find((item) => item.name === selection.name) ?? null
    : null;
  const selectedChangelist = selection.kind === 'changelist'
    ? snapshot.changelists.find((item) => item.name === selection.name) ?? null
    : null;
  const archiveState = selectedArchive ? archiveLoads[selectedArchive.name] : undefined;

  useEffect(() => {
    if (!selectedArchive) return;
    const archiveName = selectedArchive.name;
    if (archiveLoads[archiveName] !== undefined || pending.current.has(archiveName)) return;
    pending.current.add(archiveName);
    setArchiveLoads((current) => ({ ...current, [archiveName]: { status: 'loading' } }));
    fetchArchiveFiles(repoRoot, archiveName).then(
      (files) => {
        pending.current.delete(archiveName);
        setArchiveLoads((current) => (current[archiveName] === undefined
          ? current
          : { ...current, [archiveName]: { status: 'ready', files } }));
      },
      (caught: unknown) => {
        pending.current.delete(archiveName);
        setArchiveLoads((current) => (current[archiveName] === undefined
          ? current
          : { ...current, [archiveName]: { status: 'error', message: describeFailure(caught) } }));
      },
    );
  }, [repoRoot, selectedArchive, archiveLoads]);

  const nodes = useMemo(() => {
    if (selection.kind === 'changelist') {
      if (!selectedChangelist) return [];
      return buildScopeFileTree(selectedChangelist.name, selectedChangelist.files, snapshot, listMode);
    }
    if (selection.kind === 'unassigned') {
      return buildScopeFileTree(null, snapshot.unassigned, snapshot, listMode);
    }
    if (selectedArchive && archiveState?.status === 'ready') {
      return buildArchiveFileTree(selectedArchive.name, archiveState.files, listMode);
    }
    return [];
  }, [selection, selectedChangelist, selectedArchive, archiveState, snapshot, listMode]);

  const hasExpandable = useMemo(() => nodes.some((node) => (node.children?.length ?? 0) > 0), [nodes]);
  const defaults = useMemo(() => defaultExpandedState(nodes), [nodes]);
  const expansion = useTreeExpansion(defaults, `${repoRoot}:${selectionKey(selection)}`);

  const headerTitle = selection.kind === 'changelist'
    ? (selectedChangelist?.name ?? selection.name)
    : selection.kind === 'archive'
      ? (selectedArchive?.name ?? selection.name)
      : '未分配';
  const activePaths = selection.kind === 'changelist'
    ? (selectedChangelist?.files ?? [])
    : selection.kind === 'unassigned'
      ? snapshot.unassigned
      : [];
  const activeLineStats = lineStatsOf(activePaths, snapshot.files);
  const lineStats = selection.kind === 'archive'
    ? (archiveState?.status === 'ready' ? archiveLineStatsOf(archiveState.files) : null)
    : activeLineStats;
  const fileCount = selection.kind === 'archive'
    ? (selectedArchive?.fileCount ?? 0)
    : activeLineStats.fileCount;
  const stagedCount = selection.kind === 'changelist' ? (selectedChangelist?.stagedCount ?? 0) : 0;
  const canStageAll = selection.kind === 'changelist'
    ? (selectedChangelist?.unstagedCount ?? 0) > 0
    : selection.kind === 'unassigned'
      ? activePaths.some((path) => hasUnstagedChanges(snapshot.files[path]?.code))
      : false;
  const canUnstageAll = selection.kind === 'changelist'
    ? (selectedChangelist?.stagedCount ?? 0) > 0
    : selection.kind === 'unassigned'
      ? activePaths.some((path) => hasStagedChanges(snapshot.files[path]?.code))
      : false;

  return (
    <Box
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: isNarrow ? 'none' : '1 1 0',
        minWidth: isNarrow ? 0 : 220,
        minHeight: 0,
        backgroundColor: 'var(--git-cl-surface)',
      }}
    >
      <Group
        justify="space-between"
        wrap="nowrap"
        gap={8}
        px={10}
        style={{ height: 36, flex: 'none', minWidth: 0, borderBottom: '1px solid var(--git-cl-border)' }}
      >
        <Group gap={6} wrap="nowrap" style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
          {selection.kind === 'changelist' && <Layers size={14} color="var(--mantine-color-dimmed)" style={{ flex: 'none' }} />}
          {selection.kind === 'unassigned' && <Inbox size={14} color="var(--mantine-color-dimmed)" style={{ flex: 'none' }} />}
          {selection.kind === 'archive' && <Archive size={14} color="var(--mantine-color-dimmed)" style={{ flex: 'none' }} />}
          <Text size="xs" fw={600} title={headerTitle} style={{ flexShrink: 1, ...ellipsisStyle }}>
            {headerTitle}
          </Text>
          <Group gap={6} wrap="nowrap" style={{ flex: 'none' }}>
            <Text size="xs" c="dimmed">
              {stagedCount > 0 ? `${stagedCount}/${fileCount} 已暂存` : `${fileCount} 个文件`}
            </Text>
            {lineStats && <LineStats additions={lineStats.additions} deletions={lineStats.deletions} />}
          </Group>
        </Group>
        <Group gap={4} wrap="nowrap" style={{ flex: 'none' }}>
          {selection.kind !== 'archive' && activePaths.length > 0 && (
            <>
              <IconAction label="暂存全部" disabled={actions.isBusy || !canStageAll} onClick={() => actions.onStage(activePaths)}>
                <Plus size={14} />
              </IconAction>
              <IconAction label="取消暂存" disabled={actions.isBusy || !canUnstageAll} onClick={() => actions.onUnstage(activePaths)}>
                <Minus size={14} />
              </IconAction>
              {selection.kind === 'changelist' && selectedChangelist && (
                <IconAction label="归档清单" disabled={actions.isBusy} onClick={() => actions.onArchive(selectedChangelist.name)}>
                  <Archive size={14} />
                </IconAction>
              )}
              <Box style={{ width: 4, flex: 'none' }} />
            </>
          )}
          {selection.kind === 'archive' && selectedArchive && (
            <>
              {selectedArchive.syncState !== 'remote' && (
                <IconAction label="推送归档" disabled={actions.isBusy} onClick={() => actions.onPushArchive(selectedArchive.name)}>
                  <CloudUpload size={14} />
                </IconAction>
              )}
              <IconAction label="恢复归档" disabled={actions.isBusy} onClick={() => actions.onRestoreArchive(selectedArchive.name)}>
                <RotateCcw size={14} />
              </IconAction>
              <IconAction label="删除归档" disabled={actions.isBusy} onClick={() => actions.onDeleteArchive(selectedArchive)}>
                <Trash2 size={14} />
              </IconAction>
              <Box style={{ width: 4, flex: 'none' }} />
            </>
          )}
          <IconAction label="树形视图" active={viewMode === 'tree'} onClick={() => setViewMode('tree')}>
            <ListTree size={14} />
          </IconAction>
          <IconAction label="列表视图" active={viewMode === 'list'} onClick={() => setViewMode('list')}>
            <List size={14} />
          </IconAction>
          {!listMode && (
            <>
              <IconAction label="全部展开" onClick={expansion.expandAll}><UnfoldVertical size={14} /></IconAction>
              <IconAction label="全部收起" onClick={expansion.collapseAll}><FoldVertical size={14} /></IconAction>
            </>
          )}
        </Group>
      </Group>
      <Box style={{ flex: isNarrow ? 'none' : 1, minHeight: 0, minWidth: 0, overflowY: isNarrow ? 'visible' : 'auto', padding: '4px 6px 12px' }}>
        {selection.kind === 'archive' && (archiveState === undefined || archiveState.status === 'loading') ? (
          <Text size="xs" c="dimmed" px={8} py={8}>正在读取归档文件…</Text>
        ) : selection.kind === 'archive' && archiveState?.status === 'error' ? (
          <Text size="xs" c="red" px={8} py={8}>{archiveState.message}</Text>
        ) : nodes.length === 0 ? (
          <Text size="xs" c="dimmed" px={8} py={8}>
            {selection.kind === 'unassigned' ? '没有未分配的变更文件' : '该项没有变更文件'}
          </Text>
        ) : (
          <TreeView
            ariaLabel="文件树"
            nodes={nodes}
            expandedState={expansion.expandedState}
            onExpandedStateChange={expansion.onExpandedStateChange}
            renderRow={({ row, expanded, hasChildren }) =>
              renderFilePaneRow(row, expanded, hasChildren, {
                template, repoRoot, actions, listMode, selectedPath, reserveChevronSlot: hasExpandable, onSelectFile,
              })
            }
          />
        )}
      </Box>
    </Box>
  );
}

function renderFilePaneRow(
  row: TreeRowModel,
  expanded: boolean,
  hasChildren: boolean,
  context: {
    readonly template: string;
    readonly repoRoot: string;
    readonly actions: WorkbenchActions;
    readonly listMode: boolean;
    readonly selectedPath: string | null;
    readonly reserveChevronSlot: boolean;
    readonly onSelectFile: (path: string) => void;
  },
) {
  const { actions, template, repoRoot, listMode, selectedPath, reserveChevronSlot, onSelectFile } = context;
  switch (row.kind) {
    case 'folder':
      return (
        <ScopeGroupRow
          expanded={expanded} hasChildren={hasChildren} label={row.label} status={row.status}
          paths={row.paths} changelistName={row.changelistName} actions={actions}
        />
      );
    case 'importOnly':
      return (
        <ScopeGroupRow
          expanded={expanded} hasChildren={hasChildren} label={`仅改 import (${row.paths.length})`}
          labelDimmed importOnly paths={row.paths} changelistName={row.changelistName} actions={actions}
        />
      );
    case 'file':
      return (
        <ChangelistFileRow
          row={row} actions={actions} template={template} repoRoot={repoRoot}
          selected={selectedPath === row.path} reserveChevronSlot={reserveChevronSlot}
          onSelect={() => onSelectFile(row.path)}
        />
      );
    case 'archiveFolder':
      return <ArchiveFolderRow row={row} expanded={expanded} hasChildren={hasChildren} />;
    case 'archiveFile':
      return (
        <ArchiveFileRow
          entry={row.entry} archiveName={row.archiveName} showDir={listMode} template={template} repoRoot={repoRoot}
          selected={selectedPath === row.entry.path} reserveChevronSlot={reserveChevronSlot}
          onSelect={() => onSelectFile(row.entry.path)}
        />
      );
    default:
      return null;
  }
}
