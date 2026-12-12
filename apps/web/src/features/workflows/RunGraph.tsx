import { useMemo, type CSSProperties } from 'react';
import { Background, Controls, MarkerType, Position, ReactFlow, type Edge, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { TaskStatus } from '@simployees/shared';
import { useNames } from '../../lib/queries';
import { STATUS_LABEL } from '../projects/useProjects';
import type { RunDetailView } from './useWorkflows';

const W = 230; const H = 70; const GAP_X = 70; const GAP_Y = 24;

type Tone = 'done' | 'bad' | 'live' | 'wait' | 'idle';
const TONE: Record<Tone, { border: string; background: string }> = {
  done: { border: 'var(--act-completed)', background: 'color-mix(in srgb, var(--act-completed) 12%, var(--bg-sunken))' },
  bad: { border: 'var(--act-failed)', background: 'var(--danger-soft)' },
  live: { border: 'var(--act-thinking)', background: 'var(--bg-sunken)' },
  wait: { border: 'var(--act-awaiting-approval)', background: 'var(--bg-sunken)' },
  idle: { border: 'var(--line-strong)', background: 'var(--bg-sunken)' },
};
const taskTone = (s: TaskStatus): Tone =>
  s === 'completed' ? 'done' : s === 'failed' || s === 'cancelled' ? 'bad'
    : s === 'awaiting_approval' || s === 'in_review' ? 'wait' : s === 'in_progress' || s === 'assigned' ? 'live' : 'idle';

/** React Flow's own controls in the app's dark tokens (as in the org chart). */
const FLOW_THEME = {
  colorScheme: 'dark', '--xy-controls-button-background-color': 'var(--surface)', '--xy-controls-button-background-color-hover': 'var(--surface-2)',
  '--xy-controls-button-color': 'var(--ink-2)', '--xy-controls-button-color-hover': 'var(--ink)', '--xy-controls-button-border-color': 'var(--line-strong)',
  '--xy-background-color': 'var(--surface)', '--xy-attribution-background-color': 'var(--surface)',
} as CSSProperties;

interface Box { id: string; title: string; sub: string; tone: Tone; after: string[] }

/** The run as a graph: its tasks by dependency depth, plus the meeting or the gauntlet reviewers. Colours follow the status tokens. */
export function RunGraph({ run }: { run: RunDetailView }) {
  const name = useNames();
  const { nodes, edges } = useMemo(() => {
    const boxes: Box[] = run.tasks.map((t) => ({
      id: t.id, title: t.title, sub: `${STATUS_LABEL[t.status]}${t.assigneeId ? ` · ${name(t.assigneeId)}` : ' · unclaimed'}`,
      tone: taskTone(t.status), after: t.dependsOn.filter((d) => run.tasks.some((x) => x.id === d)),
    }));
    const g = run.state.gauntlet;
    if (g) {
      g.reviewers.forEach((rid, i) => {
        const last = [...g.verdicts].reverse().find((v) => v.reviewerId === rid);
        const approved = g.approvals.includes(rid);
        boxes.push({
          id: `rev:${rid}`, title: `Reviewer ${i + 1}: ${name(rid)}`, after: [g.taskId],
          sub: approved ? 'Approved this version' : last?.verdict === 'changes' ? 'Asked for changes' : i === g.current ? 'Reviewing next' : 'Waiting',
          tone: approved ? 'done' : last?.verdict === 'changes' ? 'bad' : 'idle',
        });
      });
    }
    if (run.meeting) {
      const m = run.meeting;
      boxes.push({
        id: `mtg:${m.id}`, title: m.title, after: [], sub: `Meeting · ${m.status}`,
        tone: m.status === 'ended' ? 'done' : m.status === 'failed' ? 'bad' : m.status === 'paused' ? 'wait' : 'live',
      });
    }
    const depth = new Map<string, number>();
    const d = (b: Box, seen = new Set<string>()): number => {
      if (depth.has(b.id)) return depth.get(b.id)!;
      if (seen.has(b.id)) return 0;
      seen.add(b.id);
      const v = Math.max(-1, ...b.after.map((a) => { const x = boxes.find((y) => y.id === a); return x ? d(x, seen) : -1; })) + 1;
      depth.set(b.id, v);
      return v;
    };
    const rows = new Map<number, number>();
    const nodes: Node[] = boxes.map((b) => {
      const col = d(b);
      const row = rows.get(col) ?? 0;
      rows.set(col, row + 1);
      return {
        id: b.id, position: { x: col * (W + GAP_X), y: row * (H + GAP_Y) }, width: W, height: H, draggable: false, connectable: false,
        ariaLabel: `${b.title}, ${b.sub}`, className: `run-node run-node-${b.tone}`,
        data: { label: <div className="flex flex-col gap-0.5 text-left"><span className="truncate text-small font-medium text-ink">{b.title}</span><span className="truncate text-label text-ink-2">{b.sub}</span></div> },
        style: { width: W, height: H, border: `1px solid ${TONE[b.tone].border}`, background: TONE[b.tone].background, borderRadius: 6, padding: '8px 12px' },
        sourcePosition: Position.Right, targetPosition: Position.Left,
      };
    });
    const edges: Edge[] = boxes.flatMap((b) => b.after.map((a) => ({
      id: `${a}-${b.id}`, source: a, target: b.id, type: 'smoothstep', markerEnd: { type: MarkerType.ArrowClosed }, style: { stroke: 'var(--line-strong)' },
    })));
    return { nodes, edges };
  }, [run, name]);

  return (
    <div className="h-[380px] overflow-hidden rounded-md border border-line bg-surface" role="figure" aria-label="Workflow graph" style={FLOW_THEME}>
      <ReactFlow nodes={nodes} edges={edges} fitView proOptions={{ hideAttribution: true }} nodesDraggable={false} nodesConnectable={false}>
        <Background gap={24} color="var(--line)" />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
