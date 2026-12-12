import { useMemo } from 'react';
import { Background, Controls, MarkerType, Position, ReactFlow, type Edge, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { TaskView } from '../../lib/types';
import { STATUS_LABEL, type Dependency } from './useProjects';

const W = 220; const H = 64; const GAP_X = 60; const GAP_Y = 24;

/** Depth = the longest chain of dependencies below a task, so every arrow points right. */
function depths(tasks: TaskView[], deps: Dependency[]): Map<string, number> {
  const ids = new Set(tasks.map((t) => t.id));
  const below = new Map<string, string[]>();
  for (const d of deps) if (ids.has(d.taskId) && ids.has(d.dependsOnId)) below.set(d.taskId, [...(below.get(d.taskId) ?? []), d.dependsOnId]);
  const memo = new Map<string, number>();
  const depth = (id: string, seen: Set<string>): number => {
    if (memo.has(id)) return memo.get(id)!;
    if (seen.has(id)) return 0; // a cycle cannot be created, but never loop
    seen.add(id);
    const d = Math.max(-1, ...(below.get(id) ?? []).map((x) => depth(x, seen))) + 1;
    memo.set(id, d);
    return d;
  };
  for (const t of tasks) depth(t.id, new Set());
  return memo;
}

/** Tasks laid out by dependency depth; an arrow goes from a dependency to the task that waits for it. */
export function DependencyGraph({ tasks, deps }: { tasks: TaskView[]; deps: Dependency[] }) {
  const { nodes, edges } = useMemo(() => {
    const d = depths(tasks, deps);
    const rows = new Map<number, number>();
    const nodes: Node[] = tasks.map((t) => {
      const col = d.get(t.id) ?? 0;
      const row = rows.get(col) ?? 0;
      rows.set(col, row + 1);
      return {
        id: t.id, position: { x: col * (W + GAP_X), y: row * (H + GAP_Y) }, width: W, height: H, draggable: false, connectable: false,
        ariaLabel: `${t.title}, ${STATUS_LABEL[t.status]}`,
        data: { label: <div className="flex flex-col gap-0.5 text-left"><span className="truncate text-small font-medium text-ink">{t.title}</span><span className="text-label text-muted">{STATUS_LABEL[t.status]}</span></div> },
        style: { width: W, height: H, background: 'var(--bg-sunken)', border: '1px solid var(--line-strong)', borderRadius: 6, padding: '8px 12px' },
        sourcePosition: Position.Right, targetPosition: Position.Left,
      };
    });
    const ids = new Set(tasks.map((t) => t.id));
    const edges: Edge[] = deps.filter((x) => ids.has(x.taskId) && ids.has(x.dependsOnId)).map((x) => ({
      id: `${x.dependsOnId}-${x.taskId}`, source: x.dependsOnId, target: x.taskId, type: 'smoothstep',
      markerEnd: { type: MarkerType.ArrowClosed }, style: { stroke: 'var(--line-strong)' },
    }));
    return { nodes, edges };
  }, [tasks, deps]);

  return (
    <div className="h-[460px] rounded-md border border-line bg-surface" aria-label="Dependency graph">
      <ReactFlow nodes={nodes} edges={edges} fitView proOptions={{ hideAttribution: true }} nodesDraggable={false} nodesConnectable={false}>
        <Background gap={24} color="var(--line)" />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
