export const PANE_WIDTHS_STORAGE_KEY = 'git-cl.paneWidths';
export const PANE_SPLITTER_WIDTH = 7;
export const PANE_MIN_WIDTHS = { left: 160, center: 220, right: 220 } as const;

const SPLITTERS_TOTAL = PANE_SPLITTER_WIDTH * 2;
const FALLBACK_CONTAINER_WIDTH = 1280;

export type PaneEdge = 'left' | 'right';

export interface PaneWidthPreference {
  readonly leftRatio?: number | null;
  readonly rightRatio?: number | null;
}

export interface PaneLayout {
  readonly leftWidth: number;
  readonly centerWidth: number;
  readonly rightWidth: number;
  readonly leftRatio: number;
  readonly rightRatio: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function isUsableRatio(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1;
}

export function parsePaneWidthPreference(raw: unknown): PaneWidthPreference {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  return {
    ...(isUsableRatio(record.leftRatio) ? { leftRatio: record.leftRatio } : {}),
    ...(isUsableRatio(record.rightRatio) ? { rightRatio: record.rightRatio } : {}),
  };
}

export function defaultPaneWidths(containerWidth: number): { leftWidth: number; rightWidth: number } {
  const width = containerWidth > 0 ? containerWidth : FALLBACK_CONTAINER_WIDTH;
  return {
    leftWidth: clamp(width * 0.2, 210, 270),
    rightWidth: clamp(width * 0.28, 280, 390),
  };
}

function fitPaneWidths(containerWidth: number, leftCandidate: number, rightCandidate: number): {
  leftWidth: number;
  rightWidth: number;
} {
  const width = containerWidth > 0 ? containerWidth : FALLBACK_CONTAINER_WIDTH;
  const minTotal = PANE_MIN_WIDTHS.left + PANE_MIN_WIDTHS.right;
  const available = Math.max(minTotal, width - SPLITTERS_TOTAL - PANE_MIN_WIDTHS.center);
  let left = Math.max(PANE_MIN_WIDTHS.left, leftCandidate);
  let right = Math.max(PANE_MIN_WIDTHS.right, rightCandidate);
  if (left + right > available) {
    const flex = available - minTotal;
    const excessLeft = left - PANE_MIN_WIDTHS.left;
    const excessRight = right - PANE_MIN_WIDTHS.right;
    const totalExcess = excessLeft + excessRight;
    if (totalExcess <= 0) {
      left = PANE_MIN_WIDTHS.left;
      right = PANE_MIN_WIDTHS.right;
    } else {
      left = PANE_MIN_WIDTHS.left + (excessLeft / totalExcess) * flex;
      right = PANE_MIN_WIDTHS.right + (excessRight / totalExcess) * flex;
    }
  }
  return { leftWidth: left, rightWidth: right };
}

/** Resolves effective pane widths for the current container width, scaling both sides proportionally when tight. */
export function resolvePaneLayout(containerWidth: number, preference: PaneWidthPreference = {}): PaneLayout {
  const width = containerWidth > 0 ? containerWidth : FALLBACK_CONTAINER_WIDTH;
  const defaults = defaultPaneWidths(width);
  const leftCandidate = isUsableRatio(preference.leftRatio) ? width * preference.leftRatio : defaults.leftWidth;
  const rightCandidate = isUsableRatio(preference.rightRatio) ? width * preference.rightRatio : defaults.rightWidth;
  const { leftWidth, rightWidth } = fitPaneWidths(width, leftCandidate, rightCandidate);
  return {
    leftWidth,
    rightWidth,
    centerWidth: Math.max(PANE_MIN_WIDTHS.center, width - SPLITTERS_TOTAL - leftWidth - rightWidth),
    leftRatio: leftWidth / width,
    rightRatio: rightWidth / width,
  };
}

/** Clamps one side of a drag so the dragged pane and the remaining center pane keep their minimum widths. */
export function dragPaneWidth(
  containerWidth: number,
  layout: PaneLayout,
  edge: PaneEdge,
  requestedWidth: number
): number {
  const width = containerWidth > 0 ? containerWidth : FALLBACK_CONTAINER_WIDTH;
  if (edge === 'left') {
    const maxLeft = Math.max(
      PANE_MIN_WIDTHS.left,
      width - SPLITTERS_TOTAL - layout.rightWidth - PANE_MIN_WIDTHS.center
    );
    return clamp(requestedWidth, PANE_MIN_WIDTHS.left, maxLeft);
  }
  const maxRight = Math.max(
    PANE_MIN_WIDTHS.right,
    width - SPLITTERS_TOTAL - layout.leftWidth - PANE_MIN_WIDTHS.center
  );
  return clamp(requestedWidth, PANE_MIN_WIDTHS.right, maxRight);
}
