import { ActionIcon, Box, Group, Menu, Text, Tooltip } from '@mantine/core';
import { useHover } from '@mantine/hooks';
import { ChevronDown, ChevronRight, Ellipsis } from 'lucide-react';
import { createContext, type CSSProperties, type FocusEvent, type ReactNode, useContext, useState } from 'react';
import { statusInk } from '../ui/theme';

/** True on touch/coarse-pointer devices where hover does not exist, keeping row actions visible. */
export const RowRevealContext = createContext(false);

/** Whether a plain click on a file row opens through POST /api/open instead of the editor URL. */
export const EditorOpenContext = createContext(true);

export const ellipsisStyle: CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/** Tracks how the user last interacted so pointer clicks do not leave rows stuck in focus-revealed mode. */
let keyboardNavigation = false;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => { keyboardNavigation = false; }, true);
  window.addEventListener('keydown', () => { keyboardNavigation = true; }, true);
}

export function useRowReveal(menuOpen: boolean) {
  const { hovered, ref } = useHover<HTMLDivElement>();
  const [focused, setFocused] = useState(false);
  const always = useContext(RowRevealContext);
  return {
    ref,
    revealed: always || hovered || focused || menuOpen,
    onFocusCapture: () => {
      if (keyboardNavigation) setFocused(true);
    },
    onPointerDown: () => setFocused(false),
    onBlurCapture: (event: FocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
    },
  };
}

export type RowReveal = ReturnType<typeof useRowReveal>;

export function RowShell({
  reveal,
  selected = false,
  clickable = false,
  onClick,
  title,
  children,
}: {
  readonly reveal: RowReveal;
  readonly selected?: boolean;
  readonly clickable?: boolean;
  readonly onClick?: () => void;
  readonly title?: string;
  readonly children: ReactNode;
}) {
  const background = selected
    ? 'var(--mantine-primary-color-light)'
    : reveal.revealed
      ? 'var(--mantine-color-default-hover)'
      : 'transparent';
  return (
    <Box
      ref={reveal.ref}
      title={title}
      onClick={onClick}
      onPointerDown={reveal.onPointerDown}
      onFocusCapture={reveal.onFocusCapture}
      onBlurCapture={reveal.onBlurCapture}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        minHeight: 24,
        paddingInline: 6,
        borderRadius: 6,
        minWidth: 0,
        cursor: clickable ? 'pointer' : undefined,
        backgroundColor: background,
      }}
    >
      {children}
    </Box>
  );
}

export function RowChevronSlot({ children }: { readonly children?: ReactNode }) {
  return (
    <span style={{ flex: 'none', width: 12, height: 12, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
      {children}
    </span>
  );
}

export function RowChevron({ expanded, hasChildren }: { readonly expanded: boolean; readonly hasChildren: boolean }) {
  if (!hasChildren) return null;
  const Glyph = expanded ? ChevronDown : ChevronRight;
  return <Glyph size={12} strokeWidth={2.2} color="var(--mantine-color-dimmed)" style={{ flex: 'none' }} />;
}

export function DirHint({ dir }: { readonly dir: string }) {
  return <Text span size="xs" c="dimmed" title={dir} style={{ flex: '1 1 auto', ...ellipsisStyle }}>{dir}</Text>;
}

export function RenameHint({ from }: { readonly from: string }) {
  return (
    <Text span size="xs" c="dimmed" title={`原路径 ${from}`} style={{ flexShrink: 0, maxWidth: '38%', ...ellipsisStyle }}>
      ← {from}
    </Text>
  );
}

export function LineStats({ additions, deletions }: { readonly additions: number; readonly deletions: number }) {
  if (additions === 0 && deletions === 0) return null;
  return (
    <Group gap={4} wrap="nowrap" style={{ flex: 'none' }}>
      {additions > 0 && <Text size="xs" ff="monospace" c="var(--git-status-added)">+{additions}</Text>}
      {deletions > 0 && <Text size="xs" ff="monospace" c="var(--git-status-deleted)">-{deletions}</Text>}
    </Group>
  );
}

export function StatusLetter({ label, title }: { readonly label: string; readonly title?: string }) {
  return (
    <Text ff="monospace" size="xs" fw={600} c={statusInk(label)} title={title} style={{ flex: 'none', minWidth: 14, textAlign: 'center' }}>
      {label}
    </Text>
  );
}

export function IconAction({ label, onClick, disabled = false, active = false, children }: {
  readonly label: string; readonly onClick: () => void; readonly disabled?: boolean;
  readonly active?: boolean; readonly children: ReactNode;
}) {
  return (
    <Tooltip label={label} withArrow>
      <ActionIcon
        type="button"
        aria-label={label}
        aria-pressed={active || undefined}
        variant="subtle"
        color="gray"
        size={22}
        disabled={disabled}
        style={active ? { backgroundColor: 'var(--mantine-primary-color-light)' } : undefined}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onClick();
        }}
      >
        {children}
      </ActionIcon>
    </Tooltip>
  );
}

export interface RowAction { readonly label: string; readonly icon: ReactNode; readonly onSelect: () => void; readonly disabled?: boolean; }

export function RowActionBar({ children }: { readonly children: ReactNode }) {
  return (
    <Group gap={6} wrap="nowrap" style={{ flex: 'none' }} onClick={(event) => event.stopPropagation()}>
      {children}
    </Group>
  );
}

export function ActionMenu({ open, onOpenChange, actions, disabled = false }: {
  readonly open: boolean; readonly onOpenChange: (open: boolean) => void;
  readonly actions: readonly (RowAction & { readonly danger?: boolean })[]; readonly disabled?: boolean;
}) {
  if (actions.length === 0) return null;
  return (
    <Menu withinPortal position="bottom-end" offset={4} opened={open} onChange={onOpenChange} disabled={disabled}>
      <Menu.Target>
        <ActionIcon
          type="button"
          aria-label="更多操作"
          title="更多操作"
          variant="subtle"
          color="gray"
          size={22}
          disabled={disabled}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <Ellipsis size={15} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown onClick={(event) => event.stopPropagation()}>
        {actions.map((action) => (
          <Menu.Item
            key={action.label}
            color={action.danger ? 'red' : undefined}
            leftSection={action.icon}
            disabled={action.disabled}
            onClick={(event) => {
              event.stopPropagation();
              onOpenChange(false);
              action.onSelect();
            }}
          >
            {action.label}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

export function RowActions({ actions, busy }: { readonly actions: readonly RowAction[]; readonly busy: boolean }) {
  return (
    <RowActionBar>
      {actions.map((action) => (
        <IconAction key={action.label} label={action.label} disabled={busy || action.disabled} onClick={action.onSelect}>
          {action.icon}
        </IconAction>
      ))}
    </RowActionBar>
  );
}
