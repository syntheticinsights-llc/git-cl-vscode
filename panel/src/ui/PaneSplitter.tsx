import { Box } from '@mantine/core';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { PANE_SPLITTER_WIDTH, type PaneEdge, type PaneLayout } from './paneLayout';

interface DragState {
  readonly pointerId: number;
  readonly startX: number;
  readonly startWidth: number;
  readonly layout: PaneLayout;
}

/** Draggable vertical divider between panes: 1px line, wider transparent hit area, double-click resets. */
export function PaneSplitter({
  edge,
  layout,
  onResize,
  onReset,
}: {
  readonly edge: PaneEdge;
  readonly layout: PaneLayout;
  readonly onResize: (edge: PaneEdge, requestedWidth: number, startLayout: PaneLayout) => void;
  readonly onReset: (edge: PaneEdge) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<DragState | null>(null);
  const bodyStyleRef = useRef<{ userSelect: string; cursor: string } | null>(null);

  const restoreBody = () => {
    const previous = bodyStyleRef.current;
    if (previous === null) return;
    document.body.style.userSelect = previous.userSelect;
    document.body.style.cursor = previous.cursor;
    bodyStyleRef.current = null;
  };

  useEffect(() => () => restoreBody(), []);

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    restoreBody();
    setDragging(false);
  };

  const active = hovered || dragging;
  return (
    <Box
      role="separator"
      aria-orientation="vertical"
      aria-label={edge === 'left' ? '调整左栏宽度' : '调整右栏宽度'}
      title="拖动调整宽度，双击恢复默认"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const startWidth = edge === 'left' ? layout.leftWidth : layout.rightWidth;
        dragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startWidth,
          layout,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        bodyStyleRef.current = {
          userSelect: document.body.style.userSelect,
          cursor: document.body.style.cursor,
        };
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'col-resize';
        setDragging(true);
      }}
      onPointerMove={(event: ReactPointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (drag === null || drag.pointerId !== event.pointerId) return;
        const deltaX = event.clientX - drag.startX;
        const requested = drag.startWidth + (edge === 'left' ? deltaX : -deltaX);
        onResize(edge, requested, drag.layout);
      }}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
      onDoubleClick={(event) => {
        event.preventDefault();
        onReset(edge);
      }}
      style={{
        flex: 'none',
        width: PANE_SPLITTER_WIDTH,
        alignSelf: 'stretch',
        position: 'relative',
        cursor: 'col-resize',
        touchAction: 'none',
        userSelect: 'none',
        backgroundColor: 'transparent',
      }}
    >
      <Box
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: '50%',
          transform: 'translateX(-50%)',
          width: active ? 2 : 1,
          backgroundColor: active ? 'var(--mantine-primary-color-filled)' : 'var(--git-cl-border)',
          transition: 'background-color 120ms ease, width 120ms ease',
        }}
      />
    </Box>
  );
}
