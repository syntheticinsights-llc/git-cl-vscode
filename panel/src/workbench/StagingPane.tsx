import { ActionIcon, Box, Button, Group, Text, Textarea, Tooltip } from '@mantine/core';
import { ArrowUp, CloudUpload, List, ListTree, Minus, Sparkles, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ChangeEntry, ChangelistSnapshot } from '../api/client';
import { ChangesTreeView } from './ChangesTree';
import { IconAction } from './RowPrimitives';
import { resolvePrimaryAction, syncSummaryText } from './stagingAction';
import type { ChangeSection } from './treeData';

type StagingViewMode = 'tree' | 'list';

function Warning({ tone, children }: { readonly tone: 'orange' | 'red'; readonly children: ReactNode }) {
  return (
    <Group gap={5} wrap="nowrap">
      <TriangleAlert size={13} color={`var(--mantine-color-${tone}-text)`} style={{ flex: 'none' }} />
      <Text size="xs" c={tone}>{children}</Text>
    </Group>
  );
}

export function StagingPane({
  snapshot,
  template,
  isBusy,
  isNarrow,
  width,
  selectedFile,
  onSelectFile,
  onStage,
  onUnstage,
  onUnstageAll,
  onCommit,
  onPush,
  onGenerateCommitMessage,
}: {
  readonly snapshot: ChangelistSnapshot;
  readonly template: string;
  readonly isBusy: boolean;
  readonly isNarrow: boolean;
  readonly width?: number;
  readonly selectedFile: { readonly section: ChangeSection; readonly path: string } | null;
  readonly onSelectFile: (section: ChangeSection, path: string) => void;
  readonly onStage: (paths: string[]) => void;
  readonly onUnstage: (paths: string[]) => void;
  readonly onUnstageAll: () => void;
  readonly onCommit: (message: string) => Promise<boolean>;
  readonly onPush: () => Promise<boolean>;
  readonly onGenerateCommitMessage: () => Promise<string | null>;
}) {
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [viewMode, setViewMode] = useState<StagingViewMode>('tree');
  const repoRoot = snapshot.repo.root;
  const repoRootRef = useRef(repoRoot);
  repoRootRef.current = repoRoot;
  useEffect(() => { setMessage(''); }, [repoRoot]);

  const staged = snapshot.changes.staged;
  const unstaged = snapshot.changes.unstaged;
  const hasConflicts = snapshot.stagedSnapshot.hasConflicts || unstaged.some((entry) => entry.kind === 'conflicted');
  const specialState = snapshot.repo.specialState;
  const primaryAction = resolvePrimaryAction({
    message,
    hasStaged: snapshot.stagedSnapshot.hasStaged,
    repo: snapshot.repo,
    hasConflicts,
    isBusy,
    submitting,
  });
  const canGenerate = snapshot.stagedSnapshot.hasStaged
    && specialState === null && !hasConflicts && !isBusy && !submitting && !generating;

  const submitCommit = async () => {
    if (primaryAction.kind !== 'commit' || primaryAction.disabled) return;
    setSubmitting(true);
    const ok = await onCommit(message.trim());
    setSubmitting(false);
    if (ok) setMessage('');
  };

  const runPrimaryAction = async () => {
    if (primaryAction.disabled) return;
    if (primaryAction.kind === 'commit') {
      await submitCommit();
      return;
    }
    setSubmitting(true);
    await onPush();
    setSubmitting(false);
  };

  const generate = async () => {
    if (!canGenerate) return;
    const originRepoRoot = repoRoot;
    setGenerating(true);
    const generated = await onGenerateCommitMessage();
    setGenerating(false);
    if (generated !== null && repoRootRef.current === originRepoRoot) setMessage(generated);
  };

  const primaryButton = (
    <Button
      size="xs"
      loading={submitting}
      disabled={primaryAction.disabled}
      leftSection={
        primaryAction.kind === 'push'
          ? <ArrowUp size={13} />
          : primaryAction.kind === 'publish'
            ? <CloudUpload size={13} />
            : undefined
      }
      onClick={() => void runPrimaryAction()}
    >
      {primaryAction.label}
    </Button>
  );

  const listMode = viewMode === 'list';
  const paneStyle = {
    display: 'flex',
    flexDirection: 'column',
    flex: 'none',
    width: isNarrow ? '100%' : width,
    minWidth: 0,
    minHeight: 0,
    backgroundColor: 'var(--git-cl-rail)',
    borderTop: isNarrow ? '1px solid var(--git-cl-border)' : undefined,
  } as const;

  return (
    <Box style={paneStyle}>
      <Box style={{ flex: 'none', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8, borderBottom: '1px solid var(--git-cl-border)' }}>
        <Textarea
          aria-label="提交信息"
          placeholder="提交信息（⌘/Ctrl + Enter 提交）"
          autosize
          minRows={3}
          maxRows={8}
          size="xs"
          value={message}
          onChange={(event) => setMessage(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submitCommit();
            }
          }}
        />
        <Group justify="space-between" wrap="nowrap" gap={8}>
          <Box style={{ flex: 1, minWidth: 0 }}>
            {specialState !== null ? (
              <Warning tone="orange">仓库正处于 {specialState} 状态，暂不能提交或推送。</Warning>
            ) : hasConflicts ? (
              <Warning tone="red">存在未解决的冲突，请先解决后再继续。</Warning>
            ) : (
              <Text size="xs" c="dimmed">{syncSummaryText(staged.length, snapshot.repo)}</Text>
            )}
          </Box>
          <Group gap={6} wrap="nowrap" style={{ flex: 'none' }}>
            {primaryAction.kind === 'commit' && <Text size="xs" c="dimmed">⌘↵</Text>}
            <Tooltip label="AI 生成提交信息" withArrow>
              <ActionIcon
                type="button"
                aria-label="AI 生成提交信息"
                variant="subtle"
                color="gray"
                size={26}
                disabled={!canGenerate}
                loading={generating}
                onClick={() => void generate()}
              >
                <Sparkles size={14} />
              </ActionIcon>
            </Tooltip>
            {primaryAction.kind === 'commit' ? primaryButton : (
              <Tooltip label={primaryAction.tooltip} withArrow>{primaryButton}</Tooltip>
            )}
          </Group>
        </Group>
      </Box>
      <Box style={{ flex: isNarrow ? 'none' : 1, minHeight: 0, minWidth: 0, overflowY: isNarrow ? 'visible' : 'auto', padding: '2px 6px 12px' }}>
        <Group justify="space-between" wrap="nowrap" gap={8} px={4} py={4}>
          <Text size="xs" fw={600} c="dimmed">暂存与变更</Text>
          <Group gap={4} wrap="nowrap" style={{ flex: 'none' }}>
            <IconAction label="树形视图" active={viewMode === 'tree'} onClick={() => setViewMode('tree')}><ListTree size={14} /></IconAction>
            <IconAction label="列表视图" active={viewMode === 'list'} onClick={() => setViewMode('list')}><List size={14} /></IconAction>
          </Group>
        </Group>
        <ChangeSectionView
          title={`已暂存 (${staged.length})`} emptyText="暂无已暂存文件" entries={staged} section="staged"
          listMode={listMode} resetKey={`${repoRoot}:staged`} template={template} repoRoot={repoRoot}
          isBusy={isBusy} onStage={onStage} onUnstage={onUnstage}
          selectedPath={selectedFile?.section === 'staged' ? selectedFile.path : null}
          onSelectFile={(path) => onSelectFile('staged', path)}
          headerAction={staged.length > 0 ? (
            <Button variant="subtle" color="gray" size="xs" px={6} leftSection={<Minus size={13} />} disabled={isBusy} onClick={onUnstageAll}>
              全部取消暂存
            </Button>
          ) : null}
        />
        <ChangeSectionView
          title={`未暂存 (${unstaged.length})`} emptyText="没有未暂存文件" entries={unstaged} section="unstaged"
          listMode={listMode} resetKey={`${repoRoot}:unstaged`} template={template} repoRoot={repoRoot}
          isBusy={isBusy} onStage={onStage} onUnstage={onUnstage} topGap={12}
          selectedPath={selectedFile?.section === 'unstaged' ? selectedFile.path : null}
          onSelectFile={(path) => onSelectFile('unstaged', path)}
        />
      </Box>
    </Box>
  );
}

function ChangeSectionView({
  title, emptyText, entries, section, listMode, resetKey, template, repoRoot, isBusy, onStage, onUnstage,
  selectedPath, onSelectFile, headerAction = null, topGap = 2,
}: {
  readonly title: string; readonly emptyText: string; readonly entries: ChangeEntry[];
  readonly section: ChangeSection; readonly listMode: boolean; readonly resetKey: string;
  readonly template: string; readonly repoRoot: string; readonly isBusy: boolean;
  readonly onStage: (paths: string[]) => void; readonly onUnstage: (paths: string[]) => void;
  readonly selectedPath: string | null; readonly onSelectFile: (path: string) => void;
  readonly headerAction?: ReactNode; readonly topGap?: number;
}) {
  return (
    <>
      <Group justify="space-between" wrap="nowrap" gap={8} px={4} pt={topGap} pb={2}>
        <Text size="xs" fw={600} c="dimmed">{title}</Text>
        {headerAction}
      </Group>
      {entries.length === 0 ? (
        <Text size="xs" c="dimmed" px={6} py={2}>{emptyText}</Text>
      ) : (
        <ChangesTreeView
          entries={entries} section={section} listMode={listMode} resetKey={resetKey}
          template={template} repoRoot={repoRoot} isBusy={isBusy} onStage={onStage} onUnstage={onUnstage}
          selectedPath={selectedPath} onSelectFile={onSelectFile}
        />
      )}
    </>
  );
}
