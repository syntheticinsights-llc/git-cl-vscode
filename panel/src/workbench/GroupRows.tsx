import { Box, Text } from '@mantine/core';
import {
  Archive, CloudUpload, Copy, Eraser, Folder, FolderInput, FolderOpen, Import, Inbox, Layers,
  MessageSquareCode, Minus, Plus, RotateCcw, Trash2, Undo2, X,
} from 'lucide-react';
import { useState } from 'react';
import type { ArchiveSummary } from '../api/client';
import { FolderTypeIcon } from '../ui/FileIcon';
import { statusTextColor } from '../ui/theme';
import {
  ActionMenu,
  LineStats,
  RowActionBar,
  RowActions,
  RowChevron,
  RowChevronSlot,
  RowShell,
  ellipsisStyle,
  useRowReveal,
  type RowAction,
} from './RowPrimitives';
import type { TreeRowModel, WorkbenchActions } from './treeData';

const syncLabels: Record<ArchiveSummary['syncState'], string> = { local: '本地', synced: '已同步', remote: '仅远端', diverged: '分叉' };

function formatRelativeTime(timestamp: string): string {
  const numeric = Number(timestamp);
  const date = Number.isFinite(numeric) && numeric > 0 ? new Date(numeric * 1000) : new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  const seconds = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return '刚刚';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days} 天前` : date.toLocaleDateString();
}

function RowLabel({ label, title, dimmed = false, color }: {
  readonly label: string; readonly title?: string; readonly dimmed?: boolean; readonly color?: string;
}) {
  return <Text size="xs" fw={500} c={color ?? (dimmed ? 'dimmed' : undefined)} title={title ?? label} style={{ flex: 1, ...ellipsisStyle }}>{label}</Text>;
}

function lineSummary(additions: number, deletions: number): string {
  const parts: string[] = [];
  if (additions > 0) parts.push(`+${additions}`);
  if (deletions > 0) parts.push(`-${deletions}`);
  return parts.length > 0 ? ` · ${parts.join(' ')}` : '';
}

function countText(stagedCount: number, fileCount: number): string {
  return stagedCount > 0 ? `${stagedCount}/${fileCount}` : `${fileCount}`;
}

function StagedDot() {
  return (
    <span
      aria-hidden="true"
      style={{ flex: 'none', width: 6, height: 6, borderRadius: '50%', backgroundColor: 'var(--mantine-primary-color-filled)' }}
    />
  );
}

export function PrefixRow({ row, expanded, hasChildren }: {
  readonly row: Extract<TreeRowModel, { kind: 'prefix' }>;
  readonly expanded: boolean;
  readonly hasChildren: boolean;
}) {
  const reveal = useRowReveal(false);
  const FolderIcon = expanded ? FolderOpen : Folder;
  const title = `${row.prefix} · ${row.changelistCount} 个清单 · ${row.fileCount} 个文件${lineSummary(row.additions, row.deletions)}`;
  return (
    <RowShell reveal={reveal} clickable title={title}>
      <RowChevronSlot>
        <RowChevron expanded={expanded} hasChildren={hasChildren} />
      </RowChevronSlot>
      <FolderIcon size={14} color="var(--mantine-primary-color-filled)" style={{ flex: 'none' }} />
      <Text size="xs" fw={600} title={title} style={{ flex: 1, ...ellipsisStyle }}>{row.label}</Text>
      <Text size="xs" c="dimmed" style={{ flex: 'none' }}>{row.changelistCount}</Text>
    </RowShell>
  );
}

export function ChangelistRow({ row, selected, onSelect, actions, reserveChevronSlot = false }: {
  readonly row: Extract<TreeRowModel, { kind: 'changelist' }>;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly actions: WorkbenchActions;
  readonly reserveChevronSlot?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const reveal = useRowReveal(menuOpen);
  const empty = row.files.length === 0;
  const rowActions: RowAction[] = [
    { label: '复制清单名称', icon: <Copy size={14} />, onSelect: () => actions.onCopyChangelistName(row.name) },
    { label: '复制评审提示词', icon: <MessageSquareCode size={14} />, onSelect: () => actions.onCopyReviewPrompt(row.name) },
  ];
  const menuActions = [
    { label: '归档清单', icon: <Archive size={13} />, onSelect: () => actions.onArchive(row.name), disabled: empty },
    { label: '清理无变更', icon: <Eraser size={13} />, onSelect: () => actions.onPruneChangelist(row.name) },
    { label: '解散清单', icon: <Trash2 size={13} />, onSelect: () => actions.onDisbandChangelist(row.name) },
    {
      label: '撤回至 HEAD',
      icon: <Undo2 size={13} />,
      danger: true,
      disabled: empty,
      onSelect: () => actions.onRevert(row.files, `清单「${row.name}」中的 ${row.files.length} 个文件`),
    },
  ];
  const hasLines = row.additions + row.deletions > 0;
  const stagedNote = row.stagedCount > 0 ? `（${row.stagedCount} 已暂存）` : '';
  const title = `${row.name} · ${row.fileCount} 个文件${stagedNote}${lineSummary(row.additions, row.deletions)}`;
  return (
    <RowShell reveal={reveal} selected={selected} clickable onClick={onSelect} title={title}>
      {reserveChevronSlot && <RowChevronSlot />}
      <Layers size={14} color={selected ? 'var(--mantine-primary-color-filled)' : 'var(--mantine-color-dimmed)'} style={{ flex: 'none' }} />
      <RowLabel label={row.label} title={title} />
      {!reveal.revealed && (
        hasLines ? (
          <>
            {row.stagedCount > 0 && <StagedDot />}
            <LineStats additions={row.additions} deletions={row.deletions} />
          </>
        ) : (
          <Text size="xs" c="dimmed" style={{ flex: 'none' }}>{countText(row.stagedCount, row.fileCount)}</Text>
        )
      )}
      {reveal.revealed && (
        <RowActionBar>
          <RowActions actions={rowActions} busy={actions.isBusy} />
          <ActionMenu open={menuOpen} onOpenChange={setMenuOpen} actions={menuActions} disabled={actions.isBusy} />
        </RowActionBar>
      )}
    </RowShell>
  );
}

export function UnassignedRow({ row, selected, onSelect, reserveChevronSlot = false }: {
  readonly row: Extract<TreeRowModel, { kind: 'unassigned' }>;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly reserveChevronSlot?: boolean;
}) {
  const reveal = useRowReveal(false);
  const hasLines = row.additions + row.deletions > 0;
  const title = `未分配 · ${row.fileCount} 个文件${lineSummary(row.additions, row.deletions)}`;
  return (
    <RowShell reveal={reveal} selected={selected} clickable onClick={onSelect} title={title}>
      {reserveChevronSlot && <RowChevronSlot />}
      <Inbox size={14} color={selected ? 'var(--mantine-primary-color-filled)' : 'var(--mantine-color-dimmed)'} style={{ flex: 'none' }} />
      <RowLabel label="未分配" title={title} />
      {hasLines ? (
        <LineStats additions={row.additions} deletions={row.deletions} />
      ) : (
        <Text size="xs" c="dimmed" style={{ flex: 'none' }}>{row.fileCount}</Text>
      )}
    </RowShell>
  );
}

export function ArchivedSectionRow({ row, expanded, hasChildren }: {
  readonly row: Extract<TreeRowModel, { kind: 'archivedSection' }>;
  readonly expanded: boolean;
  readonly hasChildren: boolean;
}) {
  const reveal = useRowReveal(false);
  return (
    <RowShell reveal={reveal} clickable>
      <RowChevronSlot>
        <RowChevron expanded={expanded} hasChildren={hasChildren} />
      </RowChevronSlot>
      <Archive size={14} color="var(--mantine-color-dimmed)" style={{ flex: 'none' }} />
      <Text size="xs" fw={600} style={{ flex: 1, ...ellipsisStyle }}>归档分支</Text>
      <Text size="xs" c="dimmed" style={{ flex: 'none' }}>{row.count}</Text>
    </RowShell>
  );
}

export function ScopeGroupRow({ expanded, hasChildren, label, labelDimmed = false, status, paths, changelistName, actions, importOnly = false }: {
  readonly expanded: boolean;
  readonly hasChildren: boolean;
  readonly label: string;
  readonly labelDimmed?: boolean;
  readonly status?: string;
  readonly paths: string[];
  readonly changelistName: string | null;
  readonly actions: WorkbenchActions;
  readonly importOnly?: boolean;
}) {
  const reveal = useRowReveal(false);
  const empty = paths.length === 0;
  const verb = importOnly ? '仅改 import' : '文件夹';
  const rowActions: RowAction[] = [
    { label: `暂存${verb}`, icon: <Plus size={14} />, onSelect: () => actions.onStage(paths), disabled: empty },
    { label: `取消暂存${verb}`, icon: <Minus size={14} />, onSelect: () => actions.onUnstage(paths), disabled: empty },
    { label: '移入清单', icon: <FolderInput size={14} />, onSelect: () => actions.onMove(paths), disabled: empty },
  ];
  if (changelistName !== null) {
    const changelist = changelistName;
    rowActions.push({ label: '移出清单', icon: <X size={14} />, onSelect: () => actions.onRemove(paths, changelist), disabled: empty });
  }
  return (
    <RowShell reveal={reveal} clickable>
      <RowChevronSlot>
        <RowChevron expanded={expanded} hasChildren={hasChildren} />
      </RowChevronSlot>
      {importOnly ? (
        <span style={{ flex: 'none', width: 16, height: 16, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
          <Import size={14} color="var(--mantine-color-dimmed)" />
        </span>
      ) : (
        <FolderTypeIcon open={expanded} />
      )}
      <Box style={{ flex: 1, minWidth: 0, display: 'flex' }}>
        <RowLabel label={label} dimmed={labelDimmed} color={importOnly ? undefined : statusTextColor(status)} />
      </Box>
      {reveal.revealed && <RowActions actions={rowActions} busy={actions.isBusy} />}
    </RowShell>
  );
}

export function ArchiveRow({ row, selected, onSelect, actions, reserveChevronSlot = false }: {
  readonly row: Extract<TreeRowModel, { kind: 'archive' }>;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly actions: WorkbenchActions;
  readonly reserveChevronSlot?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const reveal = useRowReveal(menuOpen);
  const { archive } = row;
  const rowActions: RowAction[] = [
    { label: '复制分支名', icon: <Copy size={14} />, onSelect: () => actions.onCopyArchiveName(archive.name) },
  ];
  const menuActions: (RowAction & { readonly danger?: boolean })[] = [];
  if (archive.syncState !== 'remote') {
    menuActions.push({ label: '推送归档', icon: <CloudUpload size={13} />, onSelect: () => actions.onPushArchive(archive.name) });
  }
  menuActions.push(
    { label: '恢复归档', icon: <RotateCcw size={13} />, onSelect: () => actions.onRestoreArchive(archive.name) },
    { label: '删除归档', icon: <Trash2 size={13} />, danger: true, onSelect: () => actions.onDeleteArchive(archive) },
  );
  return (
    <RowShell reveal={reveal} selected={selected} clickable onClick={onSelect}>
      {reserveChevronSlot && <RowChevronSlot />}
      <Archive size={14} color={selected ? 'var(--mantine-primary-color-filled)' : 'var(--mantine-color-dimmed)'} style={{ flex: 'none' }} />
      <RowLabel label={archive.name} />
      {!reveal.revealed && (
        <Text size="xs" c="dimmed" title={`${syncLabels[archive.syncState]} · ${archive.fileCount} 个文件 · ${formatRelativeTime(archive.timestamp)}`} style={{ flex: 'none' }}>
          {archive.fileCount}
        </Text>
      )}
      {reveal.revealed && (
        <RowActionBar>
          <RowActions actions={rowActions} busy={actions.isBusy} />
          <ActionMenu open={menuOpen} onOpenChange={setMenuOpen} actions={menuActions} disabled={actions.isBusy} />
        </RowActionBar>
      )}
    </RowShell>
  );
}

export function ArchiveFolderRow({ row, expanded, hasChildren }: {
  readonly row: Extract<TreeRowModel, { kind: 'archiveFolder' }>;
  readonly expanded: boolean;
  readonly hasChildren: boolean;
}) {
  const reveal = useRowReveal(false);
  return (
    <RowShell reveal={reveal} clickable>
      <RowChevronSlot>
        <RowChevron expanded={expanded} hasChildren={hasChildren} />
      </RowChevronSlot>
      <FolderTypeIcon open={expanded} />
      <RowLabel label={row.label} color={statusTextColor(row.status)} />
    </RowShell>
  );
}

export function ChangeFolderRow({ row, expanded, hasChildren, isBusy, onStage, onUnstage }: {
  readonly row: Extract<TreeRowModel, { kind: 'changeFolder' }>;
  readonly expanded: boolean;
  readonly hasChildren: boolean;
  readonly isBusy: boolean;
  readonly onStage: (paths: string[]) => void;
  readonly onUnstage: (paths: string[]) => void;
}) {
  const reveal = useRowReveal(false);
  const staged = row.section === 'staged';
  const label = staged ? '取消暂存目录' : '暂存目录';
  return (
    <RowShell reveal={reveal} clickable>
      <RowChevronSlot>
        <RowChevron expanded={expanded} hasChildren={hasChildren} />
      </RowChevronSlot>
      <FolderTypeIcon open={expanded} />
      <RowLabel label={row.label} color={statusTextColor(row.status)} />
      {reveal.revealed && (
        <RowActionBar>
          <RowActions
            actions={[{
              label,
              icon: staged ? <Minus size={14} /> : <Plus size={14} />,
              onSelect: staged ? () => onUnstage(row.paths) : () => onStage(row.paths),
              disabled: row.paths.length === 0,
            }]}
            busy={isBusy}
          />
        </RowActionBar>
      )}
    </RowShell>
  );
}

export function HintRow({ row }: { readonly row: Extract<TreeRowModel, { kind: 'hint' }> }) {
  return (
    <Box py={2} px={6}>
      <Text size="xs" c={row.tone === 'error' ? 'red' : 'dimmed'} style={{ whiteSpace: 'normal' }}>{row.text}</Text>
    </Box>
  );
}
