import { useMemo } from 'react';
import type { ChangeEntry } from '../api/client';
import { ChangeFileRow } from './FileRows';
import { ChangeFolderRow } from './GroupRows';
import { buildChangesTree, defaultExpandedState, type ChangeSection, type TreeRowModel } from './treeData';
import { TreeView, useTreeExpansion } from './TreeView';

export function ChangesTreeView({
  entries,
  section,
  listMode,
  resetKey,
  template,
  repoRoot,
  isBusy,
  selectedPath,
  onSelectFile,
  onStage,
  onUnstage,
}: {
  readonly entries: ChangeEntry[];
  readonly section: ChangeSection;
  readonly listMode: boolean;
  readonly resetKey: string;
  readonly template: string;
  readonly repoRoot: string;
  readonly isBusy: boolean;
  readonly selectedPath: string | null;
  readonly onSelectFile: (path: string) => void;
  readonly onStage: (paths: string[]) => void;
  readonly onUnstage: (paths: string[]) => void;
}) {
  const nodes = useMemo(() => buildChangesTree(entries, section, listMode), [entries, section, listMode]);
  const hasExpandable = useMemo(() => nodes.some((node) => (node.children?.length ?? 0) > 0), [nodes]);
  const defaults = useMemo(() => defaultExpandedState(nodes), [nodes]);
  const expansion = useTreeExpansion(defaults, resetKey);

  return (
    <TreeView
      ariaLabel={section === 'staged' ? '已暂存文件树' : '未暂存文件树'}
      nodes={nodes}
      expandedState={expansion.expandedState}
      onExpandedStateChange={expansion.onExpandedStateChange}
      renderRow={({ row, expanded, hasChildren }) =>
        renderChangeRow(row, expanded, hasChildren, {
          template, repoRoot, isBusy, selectedPath, reserveChevronSlot: hasExpandable, onSelectFile, onStage, onUnstage,
        })
      }
    />
  );
}

function renderChangeRow(row: TreeRowModel, expanded: boolean, hasChildren: boolean, context: {
  readonly template: string;
  readonly repoRoot: string;
  readonly isBusy: boolean;
  readonly selectedPath: string | null;
  readonly reserveChevronSlot: boolean;
  readonly onSelectFile: (path: string) => void;
  readonly onStage: (paths: string[]) => void;
  readonly onUnstage: (paths: string[]) => void;
}) {
  switch (row.kind) {
    case 'changeFolder':
      return (
        <ChangeFolderRow
          row={row} expanded={expanded} hasChildren={hasChildren} isBusy={context.isBusy}
          onStage={context.onStage} onUnstage={context.onUnstage}
        />
      );
    case 'changeFile':
      return (
        <ChangeFileRow
          row={row} template={context.template} repoRoot={context.repoRoot} isBusy={context.isBusy}
          selected={context.selectedPath === row.entry.path}
          reserveChevronSlot={context.reserveChevronSlot}
          onSelect={() => context.onSelectFile(row.entry.path)}
          onStage={context.onStage} onUnstage={context.onUnstage}
        />
      );
    default:
      return null;
  }
}
