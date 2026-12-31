import {
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Code,
  Divider,
  Group,
  Modal,
  Radio,
  Select,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { Check, ChevronDown, ChevronRight, Copy } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import type {
  ArchiveDeleteScope,
  ArchiveSummary,
  ChangelistSnapshot,
  RestoreRisks,
  WebConfig,
} from '../api/client';
import { FramelessButton } from 'vscode-panel-kit/ui';

/** Outcome of a modal submit that the parent performs; the modal keeps itself open on failure. */
export interface ActionOutcome {
  readonly ok: boolean;
  readonly message?: string;
  readonly suggestedName?: string;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function ModalActions({
  onClose,
  confirmLabel,
  busy,
  disabled,
  danger = false,
}: {
  readonly onClose: () => void;
  readonly confirmLabel: string;
  readonly busy: boolean;
  readonly disabled?: boolean;
  readonly danger?: boolean;
}) {
  return (
    <Group justify="flex-end" gap="xs">
      <Button variant="default" size="xs" type="button" disabled={busy} onClick={onClose}>
        取消
      </Button>
      <Button
        size="xs"
        type="submit"
        color={danger ? 'red' : undefined}
        loading={busy}
        disabled={disabled}
      >
        {confirmLabel}
      </Button>
    </Group>
  );
}

export function AddToChangelistModal({
  files,
  snapshot,
  onClose,
  onSubmit,
}: {
  /** Fixed files from a row/folder action; null lets the user pick files from the whole repo. */
  readonly files: string[] | null;
  readonly snapshot: ChangelistSnapshot;
  readonly onClose: () => void;
  readonly onSubmit: (name: string, files: string[]) => Promise<ActionOutcome>;
}) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pickFiles = files === null;
  const changelistNames = snapshot.changelists.map((changelist) => changelist.name);
  const allFiles = useMemo(() => Object.keys(snapshot.files).sort((a, b) => collator.compare(a, b)), [snapshot.files]);
  const ownerByFile = useMemo(() => {
    const owners = new Map<string, string>();
    for (const changelist of snapshot.changelists) {
      for (const file of changelist.files) {
        owners.set(file, changelist.name);
      }
    }
    return owners;
  }, [snapshot.changelists]);
  const targetFiles = pickFiles ? [...picked] : files;

  const togglePicked = (path: string) => {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const submit = async () => {
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      setError('请输入清单名称。');
      return;
    }
    if (targetFiles.length === 0) {
      setError(pickFiles ? '请选择至少一个文件。' : '所选文件为空。');
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await onSubmit(trimmed, targetFiles);
    setBusy(false);
    if (!outcome.ok) {
      setError(outcome.message ?? '操作失败。');
      return;
    }
    onClose();
  };

  return (
    <Modal opened onClose={onClose} title={pickFiles ? '新建清单' : '移入清单'} centered size="md">
      <Box
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Stack gap="sm">
          {!pickFiles && (
            <Text size="xs" c="dimmed">
              将 {files.length} 个文件移入所选清单；文件会自动离开原清单。
            </Text>
          )}
          <Autocomplete
            label="清单名称"
            placeholder="输入或选择清单"
            description="仅限字母、数字、连字符、下划线和点"
            data={changelistNames}
            value={name}
            onChange={setName}
            size="xs"
            maxDropdownHeight={180}
            comboboxProps={{ withinPortal: true }}
          />
          {pickFiles && (
            <Box>
              <Text size="xs" c="dimmed" mb={4}>
                选择要移入的文件（{picked.size} 已选）
              </Text>
              {allFiles.length === 0 ? (
                <Text size="xs" c="dimmed">
                  当前仓库没有变更文件可供分配。
                </Text>
              ) : (
                <Box style={{ maxHeight: 220, overflowY: 'auto', paddingRight: 4 }}>
                  <Stack gap={4}>
                    {allFiles.map((path) => (
                      <Checkbox
                        key={path}
                        size="xs"
                        checked={picked.has(path)}
                        onChange={() => togglePicked(path)}
                        label={
                          <Group gap={6} wrap="nowrap">
                            <Text span size="xs" ff="monospace" style={{ wordBreak: 'break-all' }}>
                              {path}
                            </Text>
                            <Text span size="xs" c="dimmed" style={{ flex: 'none' }}>
                              {ownerByFile.get(path) ?? '未分配'}
                            </Text>
                          </Group>
                        }
                      />
                    ))}
                  </Stack>
                </Box>
              )}
            </Box>
          )}
          {error !== null && (
            <Text size="xs" c="red" role="alert">
              {error}
            </Text>
          )}
          <ModalActions
            onClose={onClose}
            confirmLabel={pickFiles ? '新建清单' : '移入清单'}
            busy={busy}
            disabled={pickFiles && allFiles.length === 0}
          />
        </Stack>
      </Box>
    </Modal>
  );
}

export function ArchiveCreateModal({
  changelist,
  onClose,
  onSubmit,
}: {
  readonly changelist: string;
  readonly onClose: () => void;
  readonly onSubmit: (name: string) => Promise<ActionOutcome>;
}) {
  const [name, setName] = useState(changelist);
  const [error, setError] = useState<string | null>(null);
  const [suggestedName, setSuggestedName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      setError('请输入归档名称。');
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await onSubmit(trimmed);
    setBusy(false);
    if (!outcome.ok) {
      setError(outcome.message ?? '归档失败。');
      setSuggestedName(outcome.suggestedName ?? null);
      return;
    }
    onClose();
  };

  return (
    <Modal opened onClose={onClose} title="归档清单" centered size="sm">
      <Box
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Stack gap="sm">
          <Text size="xs" c="dimmed">
            将清单「{changelist}」的内容快照到 git-cl/ 分支，并把工作区还原到 HEAD；清单随之移除。
          </Text>
          <TextInput
            label="归档名称"
            value={name}
            onChange={(event) => {
              setName(event.currentTarget.value);
              setSuggestedName(null);
            }}
            size="xs"
            error={error !== null}
          />
          {error !== null && (
            <Group gap={8} wrap="wrap" role="alert">
              <Text size="xs" c="red">
                {error}
              </Text>
              {suggestedName !== null && (
                <FramelessButton
                  size="xs"
                  onClick={() => {
                    setName(suggestedName);
                    setError(null);
                    setSuggestedName(null);
                  }}
                >
                  使用建议名 {suggestedName}
                </FramelessButton>
              )}
            </Group>
          )}
          <ModalActions onClose={onClose} confirmLabel="归档" busy={busy} />
        </Stack>
      </Box>
    </Modal>
  );
}

export function RestoreArchiveModal({
  name,
  risks,
  onClose,
  onConfirm,
}: {
  readonly name: string;
  readonly risks: RestoreRisks;
  readonly onClose: () => void;
  readonly onConfirm: () => Promise<boolean>;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!confirmed) {
      return;
    }
    setBusy(true);
    const ok = await onConfirm();
    setBusy(false);
    if (ok) {
      onClose();
    }
  };

  return (
    <Modal opened onClose={onClose} title="恢复归档存在风险" centered size="md">
      <Stack gap="sm">
        <Text size="sm">
          恢复归档 <Text span fw={600}>{name}</Text> 会覆盖当前工作区的部分内容：
        </Text>
        {risks.branchMismatch !== undefined && (
          <Text size="sm" c="orange">
            归档源自分支 {risks.branchMismatch.sourceBranch}，当前分支为 {risks.branchMismatch.currentBranch}；恢复将应用到当前分支。
          </Text>
        )}
        {risks.conflicts.length > 0 && (
          <Box>
            <Text size="sm" mb={4}>
              以下文件当前有未提交改动，恢复会覆盖它们：
            </Text>
            <Box style={{ maxHeight: 150, overflowY: 'auto' }}>
              {risks.conflicts.map((file) => (
                <Text key={file} size="xs" ff="monospace" style={{ wordBreak: 'break-all' }}>
                  {file}
                </Text>
              ))}
            </Box>
          </Box>
        )}
        <Checkbox
          size="xs"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.currentTarget.checked)}
          label="我已了解风险，仍要强制恢复"
        />
        <Group justify="flex-end" gap="xs">
          <Button variant="default" size="xs" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button color="red" size="xs" loading={busy} disabled={!confirmed} onClick={() => void submit()}>
            强制恢复
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

export function DeleteArchiveModal({
  archive,
  onClose,
  onConfirm,
}: {
  readonly archive: ArchiveSummary;
  readonly onClose: () => void;
  readonly onConfirm: (scope: ArchiveDeleteScope) => Promise<boolean>;
}) {
  const canChooseRemote = archive.syncState === 'synced' || archive.syncState === 'diverged';
  const remoteOnly = archive.syncState === 'remote';
  const [scope, setScope] = useState<ArchiveDeleteScope>(remoteOnly ? 'remote' : 'local');
  const [busy, setBusy] = useState(false);
  const branch = `git-cl/${archive.name}`;

  const submit = async () => {
    setBusy(true);
    const ok = await onConfirm(scope);
    setBusy(false);
    if (ok) {
      onClose();
    }
  };

  const confirmLabel = scope === 'both'
    ? '删除本地与远端归档'
    : remoteOnly
      ? '删除远端归档'
      : '删除本地归档';

  return (
    <Modal opened onClose={onClose} title="删除归档" centered size="sm">
      <Stack gap="sm">
        <Text size="sm">
          将删除归档 <Text span fw={600}>{archive.name}</Text>（分支 {branch}）。此操作不可撤销。
        </Text>
        {remoteOnly && (
          <Text size="sm" c="dimmed">
            该归档只存在于远端，将删除远端的 {branch} 分支。
          </Text>
        )}
        {canChooseRemote && (
          <Radio.Group
            label="删除范围"
            value={scope}
            onChange={(value) => setScope(value as ArchiveDeleteScope)}
          >
            <Stack gap={6} mt={4}>
              <Radio size="xs" value="local" label={`仅删除本地分支 ${branch}`} />
              <Radio size="xs" value="both" label={`同时删除远端分支 ${branch}`} />
            </Stack>
          </Radio.Group>
        )}
        <Group justify="flex-end" gap="xs">
          <Button variant="default" size="xs" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button color="red" size="xs" loading={busy} onClick={() => void submit()}>
            {confirmLabel}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

export function ConfirmModal({
  title,
  confirmLabel,
  danger = false,
  onClose,
  onConfirm,
  children,
}: {
  readonly title: string;
  readonly confirmLabel: string;
  readonly danger?: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => Promise<boolean>;
  readonly children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    const ok = await onConfirm();
    setBusy(false);
    if (ok) {
      onClose();
    }
  };
  return (
    <Modal opened onClose={onClose} title={title} centered size="sm">
      <Stack gap="sm">
        {children}
        <Group justify="flex-end" gap="xs">
          <Button variant="default" size="xs" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button color={danger ? 'red' : undefined} size="xs" loading={busy} onClick={() => void submit()}>
            {confirmLabel}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

const browserPolicyPresets = [
  { value: 'com.citrolabs.ego.lite', label: 'Ego Lite' },
  { value: 'com.google.Chrome', label: 'Google Chrome' },
  { value: 'company.thebrowser.Browser', label: 'Arc' },
  { value: 'com.microsoft.edgemac', label: 'Microsoft Edge' },
  { value: 'com.brave.Browser', label: 'Brave' },
  { value: 'custom', label: '自定义 Bundle ID' },
];

function extractProtocol(template: string): string {
  const match = template.trim().match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
  return match?.[1] ?? 'vscode';
}

function buildAutoLaunchCommand(bundleId: string, protocol: string, origin: string): string {
  const targetBundle = bundleId.trim() || 'com.google.Chrome';
  const targetProtocol = protocol.trim() || 'vscode';
  const origins = Array.from(new Set([
    origin,
    ...(origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')
      ? []
      : [`http://localhost:${window.location.port || '47700'}`]),
  ].filter((item) => item.length > 0)));
  const originLines = origins.map((item) => `    <string>${item}</string>`).join('\n');
  return [
    `defaults write ${targetBundle} AutoLaunchProtocolsFromOrigins -array '<dict>`,
    '  <key>protocol</key>',
    `  <string>${targetProtocol}</string>`,
    '  <key>allowed_origins</key>',
    '  <array>',
    originLines,
    '  </array>',
    "</dict>'",
  ].join('\n');
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Plain HTTP LAN origins block navigator.clipboard; fall back to execCommand.
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  return ok;
}

export function SettingsModal({
  settings,
  onClose,
  onSave,
}: {
  readonly settings: WebConfig;
  readonly onClose: () => void;
  readonly onSave: (patch: { editorUrlTemplate: string; scanRoots: string[]; openInCurrentWindow: boolean; commitMessageCommand: string }) => Promise<ActionOutcome>;
}) {
  const [editorUrlTemplate, setEditorUrlTemplate] = useState(settings.editorUrlTemplate);
  const [openInCurrentWindow, setOpenInCurrentWindow] = useState(settings.openInCurrentWindow);
  const [commitMessageCommand, setCommitMessageCommand] = useState(settings.commitMessageCommand);
  const [rootsText, setRootsText] = useState(settings.scanRoots.join('\n'));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [browserPreset, setBrowserPreset] = useState<string>('com.citrolabs.ego.lite');
  const [customBundleId, setCustomBundleId] = useState('');
  const [copied, setCopied] = useState(false);

  const currentOrigin = typeof window === 'undefined' ? 'http://localhost:47700' : window.location.origin.toLowerCase();
  const protocol = extractProtocol(editorUrlTemplate);
  const bundleId = browserPreset === 'custom' ? customBundleId : browserPreset;
  const policyCommand = useMemo(
    () => buildAutoLaunchCommand(bundleId, protocol, currentOrigin),
    [bundleId, protocol, currentOrigin],
  );

  const handleCopyCommand = async () => {
    const ok = await copyTextSafe(policyCommand);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const submit = async () => {
    const template = editorUrlTemplate.trim();
    const command = commitMessageCommand.trim();
    const roots = rootsText.split(/[\n,]+/).map((root) => root.trim()).filter((root) => root.length > 0);
    if (template.length === 0) {
      setError('跳转模板不能为空。');
      return;
    }
    if (roots.length === 0) {
      setError('至少需要一个扫描目录。');
      return;
    }
    if (command.length === 0) {
      setError('提交信息生成命令不能为空。');
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await onSave({ editorUrlTemplate: template, scanRoots: roots, openInCurrentWindow, commitMessageCommand: command });
    setBusy(false);
    if (!outcome.ok) {
      setError(outcome.message ?? '保存失败。');
      return;
    }
    onClose();
  };

  return (
    <Modal opened onClose={onClose} title="设置" centered size="md">
      <Box
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Stack gap="sm">
          <Switch
            label="在当前 VS Code 窗口直接打开"
            description="通过本机 VS Code IPC 在已打开的窗口中打开文件；关闭时用下方模板跳转"
            checked={openInCurrentWindow}
            onChange={(event) => setOpenInCurrentWindow(event.currentTarget.checked)}
            size="xs"
          />
          <TextInput
            label="编辑器跳转模板"
            description="支持 {path} 与 {line} 占位符，点击文件名时按此模板打开编辑器"
            value={editorUrlTemplate}
            onChange={(event) => setEditorUrlTemplate(event.currentTarget.value)}
            size="xs"
          />
          <TextInput
            label="提交信息生成命令"
            description="通过 stdin 接收已暂存 diff 提示词并读取 stdout 作为提交信息，默认 opencode run --archived"
            value={commitMessageCommand}
            onChange={(event) => setCommitMessageCommand(event.currentTarget.value)}
            size="xs"
          />
          <Box>
            <FramelessButton
              size="xs"
              leftSection={guideOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              onClick={() => setGuideOpen((open) => !open)}
            >
              消除浏览器跳转确认弹窗（macOS）
            </FramelessButton>
            {guideOpen && (
              <Stack gap="xs" mt="xs" p="xs" style={{ borderRadius: 6, border: '1px solid var(--git-cl-border)', backgroundColor: 'var(--git-cl-rail)' }}>
                <Text size="xs" c="dimmed">
                  内网 HTTP 页面不会记住外部协议放行。复制下方命令在运行浏览器的 Mac 终端执行一次，再打开{' '}
                  <Code fz={11}>chrome://policy</Code> 点 Reload policies（或重启浏览器）即可直跳 <Code fz={11}>{protocol}://</Code>。
                </Text>
                <Group gap="xs" align="flex-end" wrap="nowrap">
                  <Select
                    label="浏览器"
                    size="xs"
                    data={browserPolicyPresets}
                    value={browserPreset}
                    onChange={(value) => { if (value !== null) setBrowserPreset(value); }}
                    allowDeselect={false}
                    comboboxProps={{ withinPortal: true }}
                    style={{ flex: 1 }}
                  />
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    leftSection={copied ? <Check size={13} /> : <Copy size={13} />}
                    onClick={() => void handleCopyCommand()}
                  >
                    {copied ? '已复制' : '复制命令'}
                  </Button>
                </Group>
                {browserPreset === 'custom' && (
                  <TextInput
                    label="应用 Bundle ID"
                    placeholder="例如 com.google.Chrome"
                    value={customBundleId}
                    onChange={(event) => setCustomBundleId(event.currentTarget.value)}
                    size="xs"
                  />
                )}
                <Code block fz={11} style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                  {policyCommand}
                </Code>
              </Stack>
            )}
          </Box>
          <Divider />
          <Textarea
            label="扫描目录"
            description="每行一个目录，也可用逗号分隔"
            autosize
            minRows={3}
            value={rootsText}
            onChange={(event) => setRootsText(event.currentTarget.value)}
            size="xs"
          />
          {error !== null && (
            <Text size="xs" c="red" role="alert">
              {error}
            </Text>
          )}
          <Group justify="flex-end" gap="xs">
            <Button variant="default" size="xs" type="button" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button size="xs" type="submit" loading={busy}>
              保存
            </Button>
          </Group>
        </Stack>
      </Box>
    </Modal>
  );
}
