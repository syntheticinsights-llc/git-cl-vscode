import { Tree, type TreeNodeData, useTree } from '@mantine/core';
import { type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { rowOf, type TreeRowModel } from './treeData';

export interface TreeRowRenderInfo {
  readonly row: TreeRowModel;
  readonly value: string;
  readonly expanded: boolean;
  readonly hasChildren: boolean;
  readonly level: number;
}

/** Controlled Mantine tree expansion with default-open groups and user overrides kept per repository. */
export function useTreeExpansion(defaults: Record<string, boolean>, resetKey: string) {
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  useEffect(() => { setOverrides({}); }, [resetKey]);
  const expandedState = useMemo(() => ({ ...defaults, ...overrides }), [defaults, overrides]);

  const onExpandedStateChange = useCallback((next: Record<string, boolean>) => {
    const updated: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(next)) {
      if ((defaults[key] ?? false) !== value) updated[key] = value;
    }
    setOverrides(updated);
  }, [defaults]);

  const expandAll = useCallback(() => {
    const next: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(defaults)) if (!value) next[key] = true;
    setOverrides(next);
  }, [defaults]);

  const collapseAll = useCallback(() => {
    const next: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(defaults)) if (value) next[key] = false;
    setOverrides(next);
  }, [defaults]);

  return { expandedState, onExpandedStateChange, expandAll, collapseAll };
}

/** Thin Mantine Tree wrapper shared by changelist, archive and staging trees. */
export function TreeView({
  nodes,
  expandedState,
  onExpandedStateChange,
  renderRow,
  ariaLabel,
  levelOffset = 22,
  withLines = true,
}: {
  readonly nodes: TreeNodeData[];
  readonly expandedState: Record<string, boolean>;
  readonly onExpandedStateChange: (state: Record<string, boolean>) => void;
  readonly renderRow: (info: TreeRowRenderInfo) => ReactNode;
  readonly ariaLabel: string;
  readonly levelOffset?: number;
  readonly withLines?: boolean;
}) {
  const tree = useTree({ expandedState, onExpandedStateChange });
  const lineStyle = { '--tree-line-color': 'var(--git-cl-tree-line)' } as CSSProperties;
  return (
    <Tree
      aria-label={ariaLabel}
      data={nodes}
      tree={tree}
      withLines={withLines}
      levelOffset={levelOffset}
      expandOnClick
      allowRangeSelection={false}
      style={lineStyle}
      renderNode={({ node, expanded, hasChildren, level, elementProps }) => (
        <div {...elementProps} style={{ paddingTop: 0, paddingBottom: 0 }}>
          {renderRow({ row: rowOf(node), value: node.value, expanded, hasChildren, level })}
        </div>
      )}
    />
  );
}
