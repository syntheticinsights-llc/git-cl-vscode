import { Anchor, Box, Text } from '@mantine/core';
import { FileText, FolderInput, Minus, Plus, Undo2, X } from 'lucide-react';
import { useContext, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { openFileInCurrentWindow, type ArchiveFileEntry, type ChangeEntry } from '../api/client';
import {
  openArchiveDiffInHost,
  openChangeDiffInHost,
  openSourceFileInHost,
  openWorkingTreeDiffInHost,
} from '../api/gitClHostActions';
import { isVsCodeHost } from 'vscode-panel-kit/client';
import { buildEditorUrl } from '../ui/editorLink';
import { FileTypeIcon } from '../ui/FileIcon';
import { statusTextColor } from '../ui/theme';
import {
  ActionMenu,
  DirHint,
  EditorOpenContext,
  LineStats,
  RenameHint,
  RowActionBar,
  RowActions,
  RowChevronSlot,
  RowShell,
  StatusLetter,
  ellipsisStyle,
  useRowReveal,
  type RowAction,
} from './RowPrimitives';
import { basename, dirname, entryActionPaths, type TreeRowModel, type WorkbenchActions } from './treeData';

const conflictedCodes = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

function hasStagedChanges(code: string | undefined): boolean {
  if (!code || code.length < 2 || conflictedCodes.has(code)) return false;
  const index = code[0];
  return index !== ' ' && index !== '?' && index !== '!';
}

function hasUnstagedChanges(code: string | undefined): boolean {
  if (!code || code.length < 2 || conflictedCodes.has(code)) return false;
  const [index, worktree] = code;
  if (index === '?' || worktree === '?') return true;
  return worktree !== ' ' && worktree !== '!';
}

function statusLetters(code: string | undefined): string {
  if (!code) return '';
  if (code === '??') return '?';
  return code.split('').filter((letter) => letter !== ' ').join('');
}

function statusTitleOf(status: string): string | undefined {
  switch (status) {
    case 'M':
    case 'T':
      return '已修改';
    case 'A':
      return '已新增';
    case 'D':
      return '已删除';
    case 'R':
    case 'C':
      return '已重命名';
    case 'U':
    case '?':
      return '未跟踪';
    case '!':
      return '冲突';
    default:
      return undefined;
  }
}

export function FileRow({
  path,
  template,
  repoRoot,
  dir = null,
  renameFrom,
  additions = 0,
  deletions = 0,
  status,
  statusTitle,
  showStatusLetter = false,
  actions = [],
  menuActions = [],
  busy = false,
  selected = false,
  reserveChevronSlot = false,
  onSelect,
  onActivate,
}: {
  readonly path: string; readonly template: string; readonly repoRoot: string; readonly dir?: string | null;
  readonly renameFrom?: string; readonly additions?: number; readonly deletions?: number; readonly status: string;
  readonly statusTitle?: string; readonly showStatusLetter?: boolean;
  readonly actions?: readonly RowAction[]; readonly menuActions?: readonly (RowAction & { readonly danger?: boolean })[];
  readonly busy?: boolean;
  readonly selected?: boolean;
  readonly reserveChevronSlot?: boolean;
  readonly onSelect?: () => void;
  /** When set (VS Code host), activation notifies the host instead of navigating or calling /api/open. */
  readonly onActivate?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const reveal = useRowReveal(menuOpen);
  const directOpen = useContext(EditorOpenContext);
  const hostMode = onActivate !== undefined;
  const name = basename(path);
  const interactive = actions.length > 0 || menuActions.length > 0;
  const nameColor = statusTextColor(status);
  const href = hostMode ? undefined : buildEditorUrl(template, repoRoot, path, 1);
  const title = renameFrom !== undefined ? `${path} ← ${renameFrom}` : path;
  const openThroughLink = () => {
    if (href !== undefined) window.location.href = href;
  };
  const handleLinkClick = (event: MouseEvent<HTMLAnchorElement>) => {
    event.stopPropagation();
    onSelect?.();
    if (hostMode) {
      event.preventDefault();
      onActivate?.();
      return;
    }
    if (!directOpen || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void openFileInCurrentWindow(repoRoot, path, 1).then(
      (result) => { if (!result.opened) openThroughLink(); },
      () => openThroughLink(),
    );
  };
  const handleLinkKeyDown = (event: KeyboardEvent<HTMLAnchorElement>) => {
    if (!hostMode || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect?.();
    onActivate?.();
  };
  return (
    <RowShell
      reveal={reveal}
      selected={selected}
      clickable
      title={title}
      onClick={() => {
        if (onActivate !== undefined) {
          onSelect?.();
          onActivate();
        } else {
          linkRef.current?.click();
        }
      }}
    >
      {reserveChevronSlot && <RowChevronSlot />}
      <Anchor
        ref={linkRef}
        component="a"
        href={href}
        role={hostMode ? 'button' : undefined}
        tabIndex={hostMode ? 0 : undefined}
        c="inherit"
        underline="never"
        title={title}
        onClick={handleLinkClick}
        onKeyDown={handleLinkKeyDown}
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          minHeight: 24,
          color: 'inherit',
        }}
      >
        <FileTypeIcon filename={name} />
        <Box style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 4 }}>
          <Text span size="xs" c={nameColor} style={{ display: 'block', flexShrink: 1, ...ellipsisStyle }}>
            {name}
          </Text>
          {dir !== null && <DirHint dir={dir} />}
          {renameFrom !== undefined && <RenameHint from={basename(renameFrom)} />}
        </Box>
      </Anchor>
      {(!reveal.revealed || !interactive) && <LineStats additions={additions} deletions={deletions} />}
      {reveal.revealed && interactive && (
        <RowActionBar>
          <RowActions actions={actions} busy={busy} />
          <ActionMenu open={menuOpen} onOpenChange={setMenuOpen} actions={menuActions} disabled={busy} />
        </RowActionBar>
      )}
      {showStatusLetter && <StatusLetter label={status} title={statusTitle} />}
    </RowShell>
  );
}

export function ChangelistFileRow({
  row,
  actions,
  template,
  repoRoot,
  selected = false,
  reserveChevronSlot = false,
  onSelect,
}: {
  readonly row: Extract<TreeRowModel, { kind: 'file' }>; readonly actions: WorkbenchActions;
  readonly template: string; readonly repoRoot: string;
  readonly selected?: boolean; readonly reserveChevronSlot?: boolean; readonly onSelect?: () => void;
}) {
  const hostMode = isVsCodeHost();
  const code = row.info?.code;
  const canStage = [code, row.originCode].some(hasUnstagedChanges);
  const canUnstage = [code, row.originCode].some(hasStagedChanges);
  const fileActions: RowAction[] = [];
  if (canStage) fileActions.push({ label: '暂存', icon: <Plus size={14} />, onSelect: () => actions.onStage([row.path]) });
  if (canUnstage) fileActions.push({ label: '取消暂存', icon: <Minus size={14} />, onSelect: () => actions.onUnstage([row.path]) });
  fileActions.push({ label: '移入清单', icon: <FolderInput size={14} />, onSelect: () => actions.onMove([row.path]) });
  const menuActions: (RowAction & { readonly danger?: boolean })[] = [];
  if (hostMode) {
    menuActions.push({
      label: '打开源文件',
      icon: <FileText size={13} />,
      onSelect: () => openSourceFileInHost(repoRoot, row.path),
    });
  }
  if (row.changelistName !== null) {
    const changelist = row.changelistName;
    menuActions.push({ label: '移出清单', icon: <X size={13} />, onSelect: () => actions.onRemove([row.path], changelist) });
  }
  menuActions.push({
    label: '撤回至 HEAD',
    icon: <Undo2 size={13} />,
    danger: true,
    onSelect: () => actions.onRevert([row.path], `文件 ${row.path}`),
  });
  return (
    <FileRow
      path={row.path}
      template={template}
      repoRoot={repoRoot}
      dir={row.showDir ? dirname(row.path) : null}
      renameFrom={row.renameFrom}
      additions={row.info?.additions ?? 0}
      deletions={row.info?.deletions ?? 0}
      status={row.renameFrom !== undefined ? 'R' : statusLetters(code)}
      actions={fileActions}
      menuActions={menuActions}
      busy={actions.isBusy}
      selected={selected}
      reserveChevronSlot={reserveChevronSlot}
      onSelect={onSelect}
      onActivate={hostMode ? () => openWorkingTreeDiffInHost(repoRoot, row.path, row.renameFrom) : undefined}
    />
  );
}

export function ArchiveFileRow({
  entry,
  archiveName,
  showDir = false,
  template,
  repoRoot,
  selected = false,
  reserveChevronSlot = false,
  onSelect,
}: {
  readonly entry: ArchiveFileEntry;
  readonly archiveName: string;
  readonly showDir?: boolean;
  readonly template: string;
  readonly repoRoot: string;
  readonly selected?: boolean; readonly reserveChevronSlot?: boolean; readonly onSelect?: () => void;
}) {
  const hostMode = isVsCodeHost();
  return (
    <FileRow
      path={entry.path}
      template={template}
      repoRoot={repoRoot}
      dir={showDir ? dirname(entry.path) : null}
      renameFrom={entry.renamedFrom}
      additions={entry.lineStats?.additions ?? 0}
      deletions={entry.lineStats?.deletions ?? 0}
      status={entry.status}
      selected={selected}
      reserveChevronSlot={reserveChevronSlot}
      onSelect={onSelect}
      onActivate={hostMode ? () => openArchiveDiffInHost(repoRoot, archiveName, entry.path) : undefined}
    />
  );
}

export function ChangeFileRow({
  row,
  template,
  repoRoot,
  isBusy,
  onStage,
  onUnstage,
  selected = false,
  reserveChevronSlot = false,
  onSelect,
}: {
  readonly row: Extract<TreeRowModel, { kind: 'changeFile' }>; readonly template: string; readonly repoRoot: string;
  readonly isBusy: boolean; readonly onStage: (paths: string[]) => void; readonly onUnstage: (paths: string[]) => void;
  readonly selected?: boolean; readonly reserveChevronSlot?: boolean; readonly onSelect?: () => void;
}) {
  const hostMode = isVsCodeHost();
  const entry: ChangeEntry = row.entry;
  const paths = entryActionPaths(entry);
  const staged = row.section === 'staged';
  const action: RowAction = staged
    ? { label: '取消暂存', icon: <Minus size={14} />, onSelect: () => onUnstage(paths) }
    : { label: '暂存', icon: <Plus size={14} />, onSelect: () => onStage(paths) };
  const menuActions: RowAction[] = hostMode
    ? [{
      label: '打开源文件',
      icon: <FileText size={13} />,
      onSelect: () => openSourceFileInHost(repoRoot, entry.path),
    }]
    : [];
  const displayStatus = entry.kind === 'untracked'
    ? 'U'
    : entry.kind === 'conflicted'
      ? '!'
      : entry.status;
  const displayTitle = entry.kind === 'untracked'
    ? '未跟踪'
    : entry.kind === 'conflicted'
      ? '冲突'
      : statusTitleOf(entry.status);
  return (
    <FileRow
      path={entry.path}
      template={template}
      repoRoot={repoRoot}
      dir={row.showDir ? dirname(entry.path) : null}
      renameFrom={entry.origPath !== undefined && entry.origPath !== entry.path ? entry.origPath : undefined}
      status={displayStatus}
      statusTitle={displayTitle}
      showStatusLetter
      actions={[action]}
      menuActions={menuActions}
      busy={isBusy}
      selected={selected}
      reserveChevronSlot={reserveChevronSlot}
      onSelect={onSelect}
      onActivate={hostMode ? () => openChangeDiffInHost(repoRoot, entry, row.section) : undefined}
    />
  );
}

