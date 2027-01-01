import type { TreeNodeData } from '@mantine/core';
import {
  UNASSIGNED_GROUP_KEY, type ArchiveFileEntry, type ArchiveSummary, type ChangeEntry,
  type ChangelistSnapshot, type PrefixGroupingNode, type SnapshotFileInfo,
} from '../api/client';
import { aggregateFolderStatus } from '../ui/theme';

export type ChangeSection = 'staged' | 'unstaged';
export type ChangelistViewMode = 'tree' | 'list';

export type WorkbenchSelection =
  | { readonly kind: 'changelist'; readonly name: string }
  | { readonly kind: 'unassigned' }
  | { readonly kind: 'archive'; readonly name: string };

export type TreeRowModel =
  | {
      readonly kind: 'prefix'; readonly prefix: string; readonly label: string; readonly changelistCount: number;
      readonly fileCount: number; readonly additions: number; readonly deletions: number;
    }
  | {
      readonly kind: 'changelist'; readonly name: string; readonly label: string; readonly files: string[]; readonly stagedCount: number;
      readonly fileCount: number; readonly additions: number; readonly deletions: number;
    }
  | { readonly kind: 'unassigned'; readonly files: string[]; readonly fileCount: number; readonly additions: number; readonly deletions: number }
  | { readonly kind: 'archivedSection'; readonly count: number }
  | { readonly kind: 'importOnly'; readonly changelistName: string | null; readonly paths: string[] }
  | { readonly kind: 'folder'; readonly changelistName: string | null; readonly path: string; readonly label: string; readonly paths: string[]; readonly status?: string }
  | {
      readonly kind: 'file'; readonly path: string; readonly renameFrom?: string; readonly originCode?: string;
      readonly info?: SnapshotFileInfo; readonly changelistName: string | null; readonly showDir: boolean;
    }
  | { readonly kind: 'archive'; readonly archive: ArchiveSummary }
  | { readonly kind: 'archiveFolder'; readonly archiveName: string; readonly path: string; readonly label: string; readonly status?: string }
  | { readonly kind: 'archiveFile'; readonly archiveName: string; readonly entry: ArchiveFileEntry }
  | { readonly kind: 'changeFolder'; readonly section: ChangeSection; readonly path: string; readonly label: string; readonly paths: string[]; readonly status?: string }
  | { readonly kind: 'changeFile'; readonly section: ChangeSection; readonly entry: ChangeEntry; readonly showDir: boolean }
  | { readonly kind: 'hint'; readonly text: string; readonly tone: 'dimmed' | 'error' };

export interface WorkbenchActions {
  readonly isBusy: boolean;
  readonly onStage: (paths: string[]) => void;
  readonly onUnstage: (paths: string[]) => void;
  readonly onMove: (paths: string[]) => void;
  readonly onRemove: (paths: string[], changelist: string) => void;
  readonly onRevert: (paths: string[], label: string) => void;
  readonly onArchive: (changelist: string) => void;
  readonly onCopyChangelistName: (name: string) => void;
  readonly onCopyReviewPrompt: (name: string) => void;
  readonly onCopyArchiveName: (name: string) => void;
  readonly onPruneChangelist: (name: string) => void;
  readonly onDisbandChangelist: (name: string) => void;
  readonly onPushArchive: (name: string) => void;
  readonly onRestoreArchive: (name: string) => void;
  readonly onDeleteArchive: (archive: ArchiveSummary) => void;
}

const conflictedCodes = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

export function hasStagedChanges(code: string | undefined): boolean {
  if (!code || code.length < 2 || conflictedCodes.has(code)) return false;
  const index = code[0];
  return index !== ' ' && index !== '?' && index !== '!';
}

export function hasUnstagedChanges(code: string | undefined): boolean {
  if (!code || code.length < 2 || conflictedCodes.has(code)) return false;
  const [index, worktree] = code;
  if (index === '?' || worktree === '?') return true;
  return worktree !== ' ' && worktree !== '!';
}

export type ArchiveLoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly files: ArchiveFileEntry[] };

export function nodeOf(value: string, row: TreeRowModel, children?: TreeNodeData[]): TreeNodeData {
  const node: TreeNodeData = { value, label: value, nodeProps: { row } };
  if (children !== undefined && children.length > 0) node.children = children;
  return node;
}

export function rowOf(node: TreeNodeData): TreeRowModel {
  return (node.nodeProps as { row: TreeRowModel } | undefined)?.row ?? { kind: 'hint', text: '', tone: 'dimmed' };
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function basename(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? path : path.slice(index + 1);
}

export function dirname(path: string): string | null {
  const index = path.lastIndexOf('/');
  return index === -1 ? null : path.slice(0, index);
}

export function entryActionPaths(entry: ChangeEntry): string[] {
  return entry.origPath && entry.origPath !== entry.path ? [entry.path, entry.origPath] : [entry.path];
}

function visibleFilesOf(
  paths: readonly string[],
  files: Record<string, SnapshotFileInfo>,
): { visible: string[]; renameFrom: Map<string, string> } {
  const pathSet = new Set(paths);
  const renameFrom = new Map<string, string>();
  for (const path of paths) {
    const origin = files[path]?.renameFrom;
    if (origin !== undefined && pathSet.has(origin)) renameFrom.set(path, origin);
  }
  const hidden = new Set(renameFrom.values());
  return { visible: paths.filter((path) => !hidden.has(path)), renameFrom };
}

export interface LineStats {
  readonly fileCount: number;
  readonly additions: number;
  readonly deletions: number;
}

/** Aggregates line stats over visible files, folding renamed-away paths so a rename counts once. */
export function lineStatsOf(paths: readonly string[], files: Record<string, SnapshotFileInfo>): LineStats {
  const { visible } = visibleFilesOf(paths, files);
  let additions = 0;
  let deletions = 0;
  for (const path of visible) {
    additions += files[path]?.additions ?? 0;
    deletions += files[path]?.deletions ?? 0;
  }
  return { fileCount: visible.length, additions, deletions };
}

export function archiveLineStatsOf(entries: readonly ArchiveFileEntry[]): { readonly additions: number; readonly deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const entry of entries) {
    additions += entry.lineStats?.additions ?? 0;
    deletions += entry.lineStats?.deletions ?? 0;
  }
  return { additions, deletions };
}

interface FolderTree { readonly path: string; readonly label: string; folders: FolderTree[]; files: string[]; }

function collectFolderFiles(folder: FolderTree): string[] {
  return [...folder.files, ...folder.folders.flatMap(collectFolderFiles)];
}

function compactFolder(folder: FolderTree): FolderTree {
  let current: FolderTree = { ...folder, folders: folder.folders.map(compactFolder) };
  if (current.path !== '') {
    while (current.files.length === 0 && current.folders.length === 1) {
      const onlyChild = current.folders[0];
      current = {
        path: onlyChild.path,
        label: `${current.label}/${onlyChild.label}`,
        folders: onlyChild.folders,
        files: onlyChild.files,
      };
    }
  }
  current.folders.sort((left, right) => collator.compare(left.label, right.label));
  current.files.sort((left, right) => collator.compare(basename(left), basename(right)) || collator.compare(left, right));
  return current;
}

function buildFolderTree(paths: readonly string[]): FolderTree {
  const root: FolderTree = { path: '', label: '', folders: [], files: [] };
  for (const path of paths) {
    const parts = path.split('/');
    let current = root;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const label = parts[index];
      let child = current.folders.find((folder) => folder.label === label);
      if (!child) {
        child = { path: parts.slice(0, index + 1).join('/'), label, folders: [], files: [] };
        current.folders.push(child);
      }
      current = child;
    }
    current.files.push(path);
  }
  return compactFolder(root);
}

function defaultOpen(row: TreeRowModel): boolean {
  return row.kind === 'prefix'
    || row.kind === 'folder'
    || row.kind === 'archiveFolder'
    || row.kind === 'changeFolder';
}

/** Expandable nodes default open for folders/groups and closed for import-only and archives. */
export function defaultExpandedState(nodes: readonly TreeNodeData[]): Record<string, boolean> {
  const state: Record<string, boolean> = {};
  const visit = (node: TreeNodeData): void => {
    if (node.children !== undefined && node.children.length > 0) {
      state[node.value] = defaultOpen(rowOf(node));
      node.children.forEach(visit);
    }
  };
  nodes.forEach(visit);
  return state;
}

interface ScopeFiles {
  readonly scopeKey: string; readonly changelistName: string | null; readonly mainPaths: string[];
  readonly importOnlyPaths: string[]; readonly files: Record<string, SnapshotFileInfo>;
  readonly renameFrom: Map<string, string>; readonly listMode: boolean;
}

function scopeFileNode(path: string, scope: ScopeFiles, showDir: boolean, prefix = 'file'): TreeNodeData {
  const renameFrom = scope.renameFrom.get(path);
  return nodeOf(`${prefix}:${scope.scopeKey}:${path}`, {
    kind: 'file',
    path,
    renameFrom,
    originCode: renameFrom === undefined ? undefined : scope.files[renameFrom]?.code,
    info: scope.files[path],
    changelistName: scope.changelistName,
    showDir,
  });
}

function scopeFolderNodes(folder: FolderTree, scope: ScopeFiles): TreeNodeData[] {
  const nodes: TreeNodeData[] = folder.folders.map((child) => {
    const prefix = `${child.path}/`;
    const paths = [
      ...collectFolderFiles(child),
      ...scope.importOnlyPaths.filter((filePath) => filePath.startsWith(prefix)),
    ];
    const status = aggregateFolderStatus(paths.map((path) => (scope.renameFrom.has(path) ? 'R' : scope.files[path]?.code)));
    return nodeOf(
      `folder:${scope.scopeKey}:${child.path}`,
      { kind: 'folder', changelistName: scope.changelistName, path: child.path, label: child.label, paths, status },
      scopeFolderNodes(child, scope),
    );
  });
  folder.files.forEach((path) => nodes.push(scopeFileNode(path, scope, false)));
  return nodes;
}

export function buildScopeFileTree(
  changelistName: string | null,
  paths: readonly string[],
  snapshot: ChangelistSnapshot,
  listMode: boolean,
): TreeNodeData[] {
  const scopeKey = changelistName ?? UNASSIGNED_GROUP_KEY;
  const { visible, renameFrom } = visibleFilesOf(paths, snapshot.files);
  const importOnlyPaths = visible.filter((path) => snapshot.files[path]?.importOnly === true);
  const mainPaths = visible.filter((path) => snapshot.files[path]?.importOnly !== true);
  const scope: ScopeFiles = { scopeKey, changelistName, mainPaths, importOnlyPaths, files: snapshot.files, renameFrom, listMode };
  const children = listMode
    ? [...mainPaths].sort((a, b) => collator.compare(a, b)).map((path) => scopeFileNode(path, scope, true))
    : scopeFolderNodes(buildFolderTree(mainPaths), scope);
  if (importOnlyPaths.length > 0) {
    const sorted = [...importOnlyPaths].sort((a, b) => collator.compare(a, b));
    children.push(nodeOf(
      `import:${scopeKey}`,
      { kind: 'importOnly', changelistName, paths: sorted },
      sorted.map((path) => scopeFileNode(path, scope, true, 'importFile')),
    ));
  }
  return children;
}

/** Drops the parent prefix from a nested group or changelist label; an empty remainder keeps the full name. */
export function stripGroupPrefix(parentPrefix: string, name: string): string {
  if (!name.startsWith(`${parentPrefix}-`)) return name;
  return name.slice(parentPrefix.length + 1) || name;
}

function countChangelists(nodes: readonly TreeNodeData[]): number {
  let total = 0;
  for (const node of nodes) {
    if (rowOf(node).kind === 'changelist') total += 1;
    if (node.children !== undefined) total += countChangelists(node.children);
  }
  return total;
}

function sumDescendantStats(nodes: readonly TreeNodeData[]): LineStats {
  let fileCount = 0;
  let additions = 0;
  let deletions = 0;
  const visit = (node: TreeNodeData): void => {
    const row = rowOf(node);
    if (row.kind === 'changelist' || row.kind === 'prefix') {
      fileCount += row.fileCount;
      additions += row.additions;
      deletions += row.deletions;
      return;
    }
    node.children?.forEach(visit);
  };
  nodes.forEach(visit);
  return { fileCount, additions, deletions };
}

function indexPrefixNodes(
  nodes: readonly PrefixGroupingNode[],
  path: string,
  snapshot: ChangelistSnapshot,
  parentPrefix: string | null = null,
): TreeNodeData[] {
  const result: TreeNodeData[] = [];
  for (const node of nodes) {
    if (node.type === 'item') {
      const changelist = snapshot.changelists.find((item) => item.name === node.item);
      if (changelist) {
        result.push(nodeOf(`cl:${changelist.name}`, {
          kind: 'changelist',
          name: changelist.name,
          label: parentPrefix === null ? changelist.name : stripGroupPrefix(parentPrefix, changelist.name),
          files: changelist.files,
          stagedCount: changelist.stagedCount,
          ...lineStatsOf(changelist.files, snapshot.files),
        }));
      }
      continue;
    }
    const groupPath = `${path}/${node.prefix}`;
    const children = indexPrefixNodes(node.children, groupPath, snapshot, node.prefix);
    if (children.length > 0) {
      result.push(nodeOf(`prefix:${groupPath}`, {
        kind: 'prefix',
        prefix: node.prefix,
        label: parentPrefix === null ? node.prefix : stripGroupPrefix(parentPrefix, node.prefix),
        changelistCount: countChangelists(children),
        ...sumDescendantStats(children),
      }, children));
    }
  }
  return result;
}

/** Builds Column 2 (Changelists): prefix groups, active changelists, Unassigned, and collapsible Archived section. */
export function buildChangelistIndexTree(snapshot: ChangelistSnapshot): TreeNodeData[] {
  const nodes = indexPrefixNodes(snapshot.prefixTree, '', snapshot);
  nodes.push(nodeOf('unassigned', {
    kind: 'unassigned',
    files: snapshot.unassigned,
    ...lineStatsOf(snapshot.unassigned, snapshot.files),
  }));
  if (snapshot.archives.length > 0) {
    nodes.push(nodeOf(
      'archivedSection',
      { kind: 'archivedSection', count: snapshot.archives.length },
      snapshot.archives.map((archive) => nodeOf(`archive:${archive.name}`, { kind: 'archive', archive })),
    ));
  }
  return nodes;
}

function archiveFolderNodes(folder: FolderTree, archiveName: string, entries: ReadonlyMap<string, ArchiveFileEntry>): TreeNodeData[] {
  const nodes: TreeNodeData[] = folder.folders.map((child) => {
    const status = aggregateFolderStatus(collectFolderFiles(child).map((path) => entries.get(path)?.status));
    return nodeOf(
      `archiveFolder:${archiveName}:${child.path}`,
      { kind: 'archiveFolder', archiveName, path: child.path, label: child.label, status },
      archiveFolderNodes(child, archiveName, entries),
    );
  });
  for (const path of folder.files) {
    const entry = entries.get(path);
    if (entry) nodes.push(nodeOf(`archiveFile:${archiveName}:${entry.path}`, { kind: 'archiveFile', archiveName, entry }));
  }
  return nodes;
}

/** Builds Column 3 (Files) for a selected archive branch. */
export function buildArchiveFileTree(archiveName: string, files: readonly ArchiveFileEntry[], listMode: boolean): TreeNodeData[] {
  if (files.length === 0) return [];
  if (listMode) {
    return [...files]
      .sort((left, right) => collator.compare(left.path, right.path))
      .map((entry) => nodeOf(`archiveFile:${archiveName}:${entry.path}`, { kind: 'archiveFile', archiveName, entry }));
  }
  return archiveFolderNodes(
    buildFolderTree(files.map((entry) => entry.path)),
    archiveName,
    new Map(files.map((entry) => [entry.path, entry])),
  );
}

function changeFolderNodes(folder: FolderTree, section: ChangeSection, entries: ReadonlyMap<string, ChangeEntry>): TreeNodeData[] {
  const collect = (tree: FolderTree): ChangeEntry[] => [
    ...tree.files.flatMap((path) => {
      const entry = entries.get(path);
      return entry ? [entry] : [];
    }),
    ...tree.folders.flatMap(collect),
  ];
  const nodes: TreeNodeData[] = folder.folders.map((child) => {
    const childEntries = collect(child);
    const paths = [...new Set(childEntries.flatMap(entryActionPaths))];
    const status = aggregateFolderStatus(childEntries.map((entry) => entry.status));
    return nodeOf(
      `changeFolder:${section}:${child.path}`,
      { kind: 'changeFolder', section, path: child.path, label: child.label, paths, status },
      changeFolderNodes(child, section, entries),
    );
  });
  for (const path of folder.files) {
    const entry = entries.get(path);
    if (entry) nodes.push(nodeOf(`changeFile:${section}:${entry.path}`, { kind: 'changeFile', section, entry, showDir: false }));
  }
  return nodes;
}

export function buildChangesTree(entries: readonly ChangeEntry[], section: ChangeSection, listMode: boolean): TreeNodeData[] {
  if (entries.length === 0) return [];
  if (listMode) {
    return [...entries]
      .sort((left, right) => collator.compare(left.path, right.path))
      .map((entry) => nodeOf(`changeFile:${section}:${entry.path}`, { kind: 'changeFile', section, entry, showDir: true }));
  }
  return changeFolderNodes(buildFolderTree(entries.map((entry) => entry.path)), section, new Map(entries.map((entry) => [entry.path, entry])));
}
