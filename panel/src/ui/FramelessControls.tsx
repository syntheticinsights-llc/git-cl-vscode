// TODO: Isomorphic to steward/panel/src/ui/FramelessControls.tsx and mule/panel/src/ui/FramelessControls.tsx; extract a shared panel UI package once more tools reuse it or it grows.
import { ActionIcon, type ActionIconProps, Badge, Button, type ButtonProps } from '@mantine/core';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';

const neutralText = 'var(--mantine-color-text)';
// Frameless controls keep content edges flush and stay transparent even when disabled.
const framelessButton = { variant: 'transparent', bd: 0, px: 0 } as const;
const framelessIcon = { variant: 'transparent', bd: 0, w: 'auto', miw: 0 } as const;
const framelessRoot = { background: 'transparent', border: 0 } as const;
const framelessButtonStyles = { root: framelessRoot, inner: { gap: 5 }, section: { margin: 0 } } as const;
const framelessIconStyles = { root: framelessRoot } as const;
type ButtonLikeProps = ButtonProps & ComponentPropsWithoutRef<'button'>;
type ActionIconLikeProps = ActionIconProps & ComponentPropsWithoutRef<'button'>;

export function FramelessButton({ color = neutralText, styles, ...props }: ButtonLikeProps) {
  const mergedStyles = [framelessButtonStyles, styles] as ButtonProps['styles'];
  return <Button {...framelessButton} {...props} color={color} styles={mergedStyles} />;
}

export function FramelessActionIcon({ color = neutralText, styles, ...props }: ActionIconLikeProps) {
  const mergedStyles = [framelessIconStyles, styles] as ActionIconProps['styles'];
  return <ActionIcon {...framelessIcon} size={24} color={color} {...props} styles={mergedStyles} />;
}

type StatusBadgeProps = { readonly color: string; readonly children: ReactNode };

export function StatusBadge({ color, children }: StatusBadgeProps) {
  return (
    <Badge variant="dot" color={color} bd={0} bg="transparent" px={0} tt="none" flex="none">
      {children}
    </Badge>
  );
}
