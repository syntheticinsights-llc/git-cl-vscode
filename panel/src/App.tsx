import { Box, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as api from './api/client';
import {
  ApiFailure,
  describeFailure,
  type ArchiveDeleteScope,
  type ArchiveSummary,
  type ChangelistSnapshot,
  type RepoSummary,
  type RestoreRisks,
} from './api/client';
import { useWorkbench } from './api/useWorkbench';
import {
  AddToChangelistModal,
  ArchiveCreateModal,
  ConfirmModal,
  DeleteArchiveModal,
  type ActionOutcome,
  RestoreArchiveModal,
  SettingsModal,
} from './workbench/ActionModals';
import { readUiState, writeUiState } from 'vscode-panel-kit/client';
import {
  PaneSplitter,
  dragPaneWidth,
  parsePaneWidthPreference,
  resolvePaneLayout,
  type PaneEdge,
  type PaneLayout,
  type PaneWidthPreference,
} from 'vscode-panel-kit/ui';
import { ChangelistPane } from './workbench/ChangelistPane';
import { FilesPane } from './workbench/FilesPane';
import { EditorOpenContext, RowRevealContext } from './workbench/RowPrimitives';
import { StagingPane } from './workbench/StagingPane';
import { TopBar } from './workbench/TopBar';
import { copyTextSafe } from './ui/clipboard';
import type { ChangeSection, WorkbenchActions, WorkbenchSelection } from './workbench/treeData';

const PANE_WIDTHS_STORAGE_KEY = 'git-cl.paneWidths';

type SelectedFile =
  | { readonly pane: 'files'; readonly path: string }
  | { readonly pane: 'staging'; readonly section: ChangeSection; readonly path: string };

type ModalState =
  | { kind: 'move-files'; files: string[] | null; selectTarget: boolean }
  | { kind: 'confirm-disband'; name: string; fileCount: number }
  | { kind: 'confirm-revert'; files: string[]; label: string }
  | { kind: 'create-archive'; changelist: string }
  | { kind: 'restore-archive'; name: string; risks: RestoreRisks }
  | { kind: 'delete-archive'; archive: ArchiveSummary }
  | { kind: 'settings' };

function suggestedNameOf(details: unknown): string | undefined {
  if (typeof details !== 'object' || details === null) return undefined;
  const value = (details as Record<string, unknown>).suggestedName;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function defaultSelectionOf(snapshot: ChangelistSnapshot): WorkbenchSelection {
  if (snapshot.changelists.length > 0) return { kind: 'changelist', name: snapshot.changelists[0].name };
  return { kind: 'unassigned' };
}

function reconcileSelection(current: WorkbenchSelection | null, snapshot: ChangelistSnapshot): WorkbenchSelection {
  if (current === null) return defaultSelectionOf(snapshot);
  if (current.kind === 'unassigned') return current;
  if (current.kind === 'changelist' && snapshot.changelists.some((item) => item.name === current.name)) return current;
  if (current.kind === 'archive' && snapshot.archives.some((item) => item.name === current.name)) return current;
  return defaultSelectionOf(snapshot);
}

export function App() {
  const {
    repos, settings, selectedRepo, snapshot, error, isRefreshing, isSwitchingRepo, selectRepo, refresh, applySettings,
  } = useWorkbench();
  const isNarrow = useMediaQuery('(max-width: 960px)', false, { getInitialValueInEffect: false });
  const isCoarsePointer = useMediaQuery('(hover: none)', false, { getInitialValueInEffect: false });
  const [modal, setModal] = useState<ModalState | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [selectionsByRepo, setSelectionsByRepo] = useState<Record<string, WorkbenchSelection>>({});
  const [selectedFile, setSelectedFile] = useState<SelectedFile | null>(null);
  const busyRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280));
  const [panePreference, setPanePreference] = useState<PaneWidthPreference>(() => (
    parsePaneWidthPreference(readUiState(PANE_WIDTHS_STORAGE_KEY))
  ));
  const paneLayout = useMemo(
    () => resolvePaneLayout(containerWidth, panePreference),
    [containerWidth, panePreference],
  );
  const ready = snapshot !== null && settings !== null;

  const repoRoot = snapshot?.repo.root ?? null;
  /** While switching to an uncached repo the visible snapshot still belongs to the old repo; writes stay blocked. */
  const writableRepoRoot = snapshot !== null && selectedRepo !== null && snapshot.repo.root === selectedRepo
    ? snapshot.repo.root
    : null;
  const effectiveBusy = isBusy || isSwitchingRepo;
  const activeSelection = useMemo<WorkbenchSelection>(() => {
    if (snapshot === null) return { kind: 'unassigned' };
    return reconcileSelection(selectionsByRepo[snapshot.repo.root] ?? null, snapshot);
  }, [snapshot, selectionsByRepo]);

  const setSelection = (value: WorkbenchSelection) => {
    if (repoRoot === null) return;
    setSelectionsByRepo((current) => ({ ...current, [repoRoot]: value }));
    setSelectedFile(null);
  };

  const selectionScopeKey = snapshot === null
    ? null
    : `${snapshot.repo.root}\u0000${activeSelection.kind === 'unassigned' ? 'unassigned' : `${activeSelection.kind}:${activeSelection.name}`}`;
  useEffect(() => {
    setSelectedFile(null);
  }, [selectionScopeKey]);

  useEffect(() => {
    const element = containerRef.current;
    if (element === null || !ready) return undefined;
    const measure = () => {
      const width = element.getBoundingClientRect().width;
      if (width > 0) setContainerWidth(width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ready]);

  const updatePanePreference = (next: PaneWidthPreference) => {
    setPanePreference(next);
    writeUiState(PANE_WIDTHS_STORAGE_KEY, next);
  };

  const handlePaneResize = (edge: PaneEdge, requestedWidth: number, startLayout: PaneLayout) => {
    if (containerWidth <= 0) return;
    const clamped = dragPaneWidth(containerWidth, startLayout, edge, requestedWidth);
    updatePanePreference(edge === 'left'
      ? { leftRatio: clamped / containerWidth, rightRatio: startLayout.rightRatio }
      : { leftRatio: startLayout.leftRatio, rightRatio: clamped / containerWidth });
  };

  const handlePaneReset = (edge: PaneEdge) => {
    updatePanePreference(edge === 'left'
      ? { leftRatio: null, rightRatio: panePreference.rightRatio ?? null }
      : { leftRatio: panePreference.leftRatio ?? null, rightRatio: null });
  };

  const perform = async (task: () => Promise<unknown>, success: string | null): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setIsBusy(true);
    try {
      await task();
      if (success !== null) notifications.show({ message: success, withCloseButton: true });
      await refresh();
      return true;
    } catch (caught) {
      notifications.show({ color: 'red', title: '操作失败', message: describeFailure(caught), withCloseButton: true });
      if (caught instanceof ApiFailure
        && (caught.code === 'FINGERPRINT_MISMATCH' || caught.code === 'RESTORE_RISKS' || caught.code === 'ARCHIVE_STAGED_CHANGES')) {
        void refresh();
      }
      return false;
    } finally {
      busyRef.current = false;
      setIsBusy(false);
    }
  };

  const withRepo = (task: (root: string) => Promise<unknown>, success: string | null): Promise<boolean> => {
    if (writableRepoRoot === null) return Promise.resolve(false);
    return perform(() => task(writableRepoRoot), success);
  };

  /** Passes the origin half of a rename whenever both sides are known, keeping the move together. */
  const expandPaths = (paths: readonly string[]): string[] => {
    const fileInfo = snapshot?.files ?? {};
    const expanded = new Set<string>();
    for (const path of paths) {
      expanded.add(path);
      const origin = fileInfo[path]?.renameFrom;
      if (origin !== undefined && fileInfo[origin] !== undefined) expanded.add(origin);
    }
    return [...expanded];
  };

  const stage = (paths: string[]) => { void withRepo((root) => api.stageFiles(root, expandPaths(paths)), null); };
  const unstage = (paths: string[]) => { void withRepo((root) => api.unstageFiles(root, expandPaths(paths)), null); };
  const unstageAllFiles = () => { void withRepo((root) => api.unstageAll(root), null); };

  const submitMoveFiles = async (name: string, files: string[], selectTarget: boolean): Promise<ActionOutcome> => {
    if (writableRepoRoot === null) return { ok: false, message: '仓库正在切换，请稍后重试。' };
    try {
      await api.addToChangelist(writableRepoRoot, name, expandPaths(files));
      if (selectTarget) {
        setSelection({ kind: 'changelist', name });
        setModal(null);
      }
      await refresh();
      return { ok: true };
    } catch (caught) {
      return { ok: false, message: describeFailure(caught) };
    }
  };

  const removeFiles = (paths: string[], changelist: string) => {
    void withRepo((root) => api.removeFromChangelist(root, changelist, expandPaths(paths)), null);
  };
  const revertToHead = (paths: string[], label: string) =>
    withRepo((root) => api.revertFiles(root, expandPaths(paths)), null);

  const prune = (name?: string) => {
    void withRepo(async (root) => {
      const result = await api.pruneChangelist(root, name);
      const removedFiles = Object.values(result.removed).flat();
      notifications.show({
        message: removedFiles.length === 0 ? '没有可清理的无变更文件' : `已清理 ${removedFiles.length} 个无变更文件`,
        withCloseButton: true,
      });
    }, null);
  };

  const disbandChangelist = (name: string) => withRepo((root) => api.deleteChangelist(root, name), null);
  const fetchRemoteArchives = () => { void withRepo((root) => api.fetchArchives(root), '已拉取远端归档'); };
  const pushArchive = (name: string) => { void withRepo((root) => api.pushArchive(root, name), `已推送归档 ${name}`); };

  const requestRestore = async (name: string) => {
    if (writableRepoRoot === null) return;
    try {
      const risks = await api.checkArchiveRestore(writableRepoRoot, name);
      if (risks.conflicts.length === 0 && risks.branchMismatch === undefined) {
        void withRepo((root) => api.restoreArchive(root, name), null);
        return;
      }
      setModal({ kind: 'restore-archive', name, risks });
    } catch (caught) {
      notifications.show({ color: 'red', title: '操作失败', message: describeFailure(caught), withCloseButton: true });
    }
  };

  const forceRestore = (name: string) => withRepo((root) => api.restoreArchive(root, name, true), null);
  const deleteArchive = (name: string, scope: ArchiveDeleteScope) => withRepo((root) => api.deleteArchive(root, name, scope), null);

  const createArchive = async (changelist: string, name: string): Promise<ActionOutcome> => {
    if (writableRepoRoot === null) return { ok: false, message: '仓库正在切换，请稍后重试。' };
    try {
      await api.createArchive(writableRepoRoot, changelist, name);
      await refresh();
      return { ok: true };
    } catch (caught) {
      if (caught instanceof ApiFailure && caught.code === 'ARCHIVE_NAME_CONFLICT') {
        return { ok: false, message: describeFailure(caught), suggestedName: suggestedNameOf(caught.details) };
      }
      return { ok: false, message: describeFailure(caught) };
    }
  };

  const saveSettingsPatch = async (patch: { editorUrlTemplate: string; scanRoots: string[]; openInCurrentWindow: boolean; commitMessageCommand: string }): Promise<ActionOutcome> => {
    try {
      const config = await api.saveSettings(patch);
      applySettings(config);
      await refresh();
      return { ok: true };
    } catch (caught) {
      return { ok: false, message: describeFailure(caught) };
    }
  };

  const toggleFavorite = (repo: RepoSummary) => {
    void perform(() => api.setFavorite(repo.root, !repo.favorite), null);
  };

  const commit = (message: string) => {
    if (snapshot === null || writableRepoRoot === null) return Promise.resolve(false);
    const fingerprint = snapshot.stagedSnapshot.fingerprint;
    return withRepo((root) => api.commitChanges(root, message, fingerprint), null);
  };

  const push = () => withRepo(async (root) => {
    const result = await api.pushChanges(root);
    notifications.show({
      message: result.published
        ? `已发布分支 ${result.branch} 至 ${result.upstream}`
        : `已推送至 ${result.upstream}`,
      withCloseButton: true,
    });
  }, null);

  const generateCommitMessage = async (): Promise<string | null> => {
    if (writableRepoRoot === null) return null;
    try {
      const result = await api.generateCommitMessage(writableRepoRoot);
      return result.message;
    } catch (caught) {
      notifications.show({ color: 'red', title: '生成失败', message: describeFailure(caught), withCloseButton: true });
      return null;
    }
  };

  const copyWithNotice = async (text: string, successMessage: string) => {
    const ok = await copyTextSafe(text);
    if (ok) {
      notifications.show({ message: successMessage, withCloseButton: true });
    } else {
      notifications.show({ color: 'red', title: '复制失败', message: '无法写入剪贴板', withCloseButton: true });
    }
  };

  const copyChangelistName = (name: string) => {
    void copyWithNotice(name, `已复制清单名称：${name}`);
  };

  const copyArchiveName = (name: string) => {
    void copyWithNotice(name, `已复制归档分支名：${name}`);
  };

  const copyReviewPrompt = (name: string) => {
    if (writableRepoRoot === null) return;
    const targetRepo = writableRepoRoot;
    void api.fetchReviewPrompt(targetRepo, name).then(
      ({ prompt }) => copyWithNotice(prompt, `已复制评审提示词：${name}`),
      (caught) => {
        notifications.show({ color: 'red', title: '复制失败', message: describeFailure(caught), withCloseButton: true });
      },
    );
  };

  const rowActions: WorkbenchActions = {
    isBusy: effectiveBusy,
    onStage: stage,
    onUnstage: unstage,
    onMove: (paths) => setModal({ kind: 'move-files', files: paths, selectTarget: false }),
    onRemove: removeFiles,
    onRevert: (paths, label) => setModal({ kind: 'confirm-revert', files: paths, label }),
    onArchive: (changelist) => setModal({ kind: 'create-archive', changelist }),
    onCopyChangelistName: copyChangelistName,
    onCopyReviewPrompt: copyReviewPrompt,
    onCopyArchiveName: copyArchiveName,
    onPruneChangelist: (name) => prune(name),
    onDisbandChangelist: (name) => setModal({
      kind: 'confirm-disband',
      name,
      fileCount: snapshot?.changelists.find((item) => item.name === name)?.files.length ?? 0,
    }),
    onPushArchive: pushArchive,
    onRestoreArchive: (name) => void requestRestore(name),
    onDeleteArchive: (archive) => setModal({ kind: 'delete-archive', archive }),
  };

  return (
    <RowRevealContext.Provider value={isCoarsePointer}>
      <EditorOpenContext.Provider value={settings?.openInCurrentWindow ?? true}>
      <Box
        style={{
          minHeight: '100dvh',
          height: isNarrow ? 'auto' : '100dvh',
          display: 'flex',
          flexDirection: 'column',
          overflow: isNarrow ? 'visible' : 'hidden',
          backgroundColor: 'var(--git-cl-surface)',
        }}
      >
        <TopBar
          repos={repos}
          selectedRepo={selectedRepo}
          ahead={writableRepoRoot !== null ? (snapshot?.repo.ahead ?? 0) : 0}
          behind={writableRepoRoot !== null ? (snapshot?.repo.behind ?? 0) : 0}
          showRepoPicker={isNarrow}
          isRefreshing={isRefreshing || isSwitchingRepo}
          isBusy={effectiveBusy}
          onSelectRepo={(root) => void selectRepo(root)}
          onToggleFavorite={toggleFavorite}
          onRefresh={() => void refresh(true)}
          onOpenSettings={() => setModal({ kind: 'settings' })}
        />
        {error !== null && (
          <Text size="xs" c="red" px={12} py={6} role="alert" style={{ flex: 'none', borderBottom: '1px solid var(--git-cl-border)' }}>
            读取失败：{error}
          </Text>
        )}
        {!ready && (
          <Text size="sm" c="dimmed" px={16} py="xl" ta="center">
            {error !== null ? '暂时无法读取仓库状态。' : '正在读取仓库状态…'}
          </Text>
        )}
        {ready && (
          <Box
            ref={containerRef}
            style={{
              flex: 1,
              minHeight: 0,
              minWidth: 0,
              display: 'flex',
              flexDirection: isNarrow ? 'column' : 'row',
              overflow: isNarrow ? 'visible' : 'hidden',
            }}
          >
            <ChangelistPane
              snapshot={snapshot}
              selection={activeSelection}
              actions={rowActions}
              isNarrow={isNarrow}
              width={isNarrow ? undefined : paneLayout.leftWidth}
              onSelect={setSelection}
              onNewChangelist={() => setModal({ kind: 'move-files', files: null, selectTarget: true })}
              onPruneAll={() => prune()}
              onFetchArchives={fetchRemoteArchives}
            />
            {!isNarrow && (
              <PaneSplitter
                edge="left"
                layout={paneLayout}
                onResize={handlePaneResize}
                onReset={handlePaneReset}
              />
            )}
            <FilesPane
              snapshot={snapshot}
              selection={activeSelection}
              template={settings.editorUrlTemplate}
              actions={rowActions}
              isNarrow={isNarrow}
              selectedPath={selectedFile?.pane === 'files' ? selectedFile.path : null}
              onSelectFile={(path) => setSelectedFile({ pane: 'files', path })}
            />
            {!isNarrow && (
              <PaneSplitter
                edge="right"
                layout={paneLayout}
                onResize={handlePaneResize}
                onReset={handlePaneReset}
              />
            )}
            <StagingPane
              snapshot={snapshot}
              template={settings.editorUrlTemplate}
              isBusy={effectiveBusy}
              isNarrow={isNarrow}
              width={isNarrow ? undefined : paneLayout.rightWidth}
              selectedFile={selectedFile?.pane === 'staging'
                ? { section: selectedFile.section, path: selectedFile.path }
                : null}
              onSelectFile={(section, path) => setSelectedFile({ pane: 'staging', section, path })}
              onStage={stage}
              onUnstage={unstage}
              onUnstageAll={unstageAllFiles}
              onCommit={commit}
              onPush={push}
              onGenerateCommitMessage={generateCommitMessage}
            />
          </Box>
        )}

        {modal?.kind === 'move-files' && snapshot !== null && (
          <AddToChangelistModal
            files={modal.files}
            snapshot={snapshot}
            onClose={() => setModal(null)}
            onSubmit={(name, files) => submitMoveFiles(name, files, modal.selectTarget)}
          />
        )}
        {modal?.kind === 'confirm-disband' && (
          <ConfirmModal
            title="解散清单"
            confirmLabel="解散"
            onClose={() => setModal(null)}
            onConfirm={() => disbandChangelist(modal.name)}
          >
            <Text size="sm">
              将解散清单 <Text span fw={600}>{modal.name}</Text>，其中 {modal.fileCount} 个文件回到未分配；文件内容不会改动。
            </Text>
          </ConfirmModal>
        )}
        {modal?.kind === 'confirm-revert' && (
          <ConfirmModal
            title="撤回至 HEAD"
            confirmLabel="撤回"
            danger
            onClose={() => setModal(null)}
            onConfirm={() => revertToHead(modal.files, modal.label)}
          >
            <Text size="sm">
              将丢弃 {modal.label} 的未提交改动（工作区与暂存区均回到 HEAD），此操作不可撤销。
            </Text>
            {modal.files.length <= 8 && (
              <Stack gap={2}>
                {modal.files.map((path) => (
                  <Text key={path} size="xs" ff="monospace" style={{ wordBreak: 'break-all' }}>{path}</Text>
                ))}
              </Stack>
            )}
          </ConfirmModal>
        )}
        {modal?.kind === 'create-archive' && (
          <ArchiveCreateModal
            changelist={modal.changelist}
            onClose={() => setModal(null)}
            onSubmit={(name) => createArchive(modal.changelist, name)}
          />
        )}
        {modal?.kind === 'restore-archive' && (
          <RestoreArchiveModal
            name={modal.name}
            risks={modal.risks}
            onClose={() => setModal(null)}
            onConfirm={() => forceRestore(modal.name)}
          />
        )}
        {modal?.kind === 'delete-archive' && (
          <DeleteArchiveModal
            archive={modal.archive}
            onClose={() => setModal(null)}
            onConfirm={(scope) => deleteArchive(modal.archive.name, scope)}
          />
        )}
        {modal?.kind === 'settings' && settings !== null && (
          <SettingsModal settings={settings} onClose={() => setModal(null)} onSave={saveSettingsPatch} />
        )}
      </Box>
      </EditorOpenContext.Provider>
    </RowRevealContext.Provider>
  );
}
