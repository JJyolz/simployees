import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Background, Controls, Handle, Position, ReactFlow, ReactFlowProvider, useNodesState, useReactFlow,
  type Edge, type Node, type NodeProps, type NodeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { Department } from '@simployees/shared';
import { ExternalLink } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { EmployeeView } from '../../lib/types';
import { useInspector } from '../inspector/InspectorProvider';
import { ReparentDialog } from './ReparentDialog';
import { buildFlat, buildHierarchy, CEO_ID, NODE_H, NODE_W, type OrgLayout } from './tree';

/** Never fit smaller than 1:1, so node text stays at its 13-14px design size (a bigger chart is panned, not shrunk). */
const FIT = { padding: 0.2, minZoom: 1, maxZoom: 1 } as const;

type Data = { kind: 'ceo' | 'employee' | 'department'; label: string; sub: string; open?: () => void };

function OrgNodeView({ data }: NodeProps<Node<Data>>) {
  if (data.kind === 'department') {
    return <div className="w-full border-b border-line-strong pb-2 text-small font-medium text-ink">{data.label} <span className="text-muted">({data.sub})</span></div>;
  }
  return (
    <div className={cn('flex h-full w-full flex-col justify-center gap-0.5 rounded-md border bg-bg-sunken px-3',
      data.kind === 'ceo' ? 'border-action' : 'border-line-strong')}>
      <Handle type="target" position={Position.Top} isConnectable={false} className="!opacity-0" />
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-small font-medium text-ink">{data.label}</span>
        {data.open ? (
          <button type="button" aria-label={`Open ${data.label}`} onClick={data.open}
            className="nodrag btn inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-surface-2 hover:text-ink">
            <ExternalLink className="size-3.5" aria-hidden />
          </button>
        ) : null}
      </div>
      <span className="truncate text-label text-muted">{data.sub}</span>
      <Handle type="source" position={Position.Bottom} isConnectable={false} className="!opacity-0" />
    </div>
  );
}
const nodeTypes: NodeTypes = { org: OrgNodeView };

function toFlow(layout: OrgLayout, open: (id: string) => void): { nodes: Node<Data>[]; edges: Edge[] } {
  return {
    nodes: layout.nodes.map((n) => ({
      id: n.id, type: 'org', position: { x: n.x, y: n.y }, width: NODE_W, height: n.kind === 'department' ? 36 : NODE_H,
      draggable: n.kind === 'employee', selectable: n.kind !== 'department', focusable: n.kind !== 'department',
      ariaLabel: n.kind === 'employee' ? `${n.label}, ${n.sub}` : n.label,
      data: { kind: n.kind, label: n.label, sub: n.sub, open: n.kind === 'employee' ? () => open(n.id) : undefined },
    })),
    edges: layout.edges.map((e) => ({ ...e, type: 'smoothstep', style: { stroke: 'var(--line-strong)' } })),
  };
}

function Chart({ employees, departments, mode }: { employees: EmployeeView[]; departments: Department[]; mode: 'hierarchical' | 'flat' }) {
  const inspector = useInspector();
  const { getIntersectingNodes, fitView } = useReactFlow();
  const [pending, setPending] = useState<{ employee: EmployeeView; manager: EmployeeView | null } | null>(null);
  const layout = useMemo(() => (mode === 'flat' ? buildFlat(employees, departments) : buildHierarchy(employees)), [mode, employees, departments]);
  const flow = useMemo(() => toFlow(layout, (id) => inspector.open(id)), [layout, inspector]);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<Data>>(flow.nodes);
  useEffect(() => { setNodes(flow.nodes); const t = setTimeout(() => void fitView(FIT), 50); return () => clearTimeout(t); }, [flow, fitView, setNodes]);

  const onDragStop = useCallback((_: unknown, node: Node) => {
    const target = getIntersectingNodes(node).find((n) => n.id !== node.id && (n.id === CEO_ID || employees.some((e) => e.id === n.id)));
    // snap back: the chart only changes when the server accepted the new line
    setNodes(flow.nodes);
    const employee = employees.find((e) => e.id === node.id);
    if (!employee || !target) return;
    const manager = target.id === CEO_ID ? null : employees.find((e) => e.id === target.id) ?? null;
    if ((manager?.id ?? null) === employee.managerId) return;
    setPending({ employee, manager });
  }, [employees, flow.nodes, getIntersectingNodes, setNodes]);

  return (
    <>
      <ReactFlow nodes={nodes} edges={flow.edges} nodeTypes={nodeTypes} fitView nodesConnectable={false}
        onNodesChange={onNodesChange}
        onNodeDragStop={onDragStop} onNodeClick={(_, n) => { if (n.data.kind === 'employee') inspector.open(n.id); }}
        fitViewOptions={FIT} minZoom={0.2} maxZoom={1.5} aria-label="Organization chart">
        <Background gap={24} color="var(--line)" />
        <Controls showInteractive={false} fitViewOptions={{ padding: 0.2, maxZoom: 1 }} />
      </ReactFlow>
      <ReparentDialog employee={pending?.employee ?? null} manager={pending?.manager ?? null} onClose={() => setPending(null)} />
    </>
  );
}

export function OrgChart(props: { employees: EmployeeView[]; departments: Department[]; mode: 'hierarchical' | 'flat' }) {
  return (
    <div data-testid="org-chart" style={{ colorScheme: 'dark', '--xy-controls-button-background-color': 'var(--surface)', '--xy-controls-button-background-color-hover': 'var(--surface-2)', '--xy-controls-button-color': 'var(--ink-2)', '--xy-controls-button-color-hover': 'var(--ink)', '--xy-controls-button-border-color': 'var(--line-strong)', '--xy-background-color': 'var(--bg)', '--xy-attribution-background-color': 'var(--surface)' } as CSSProperties} className="h-[520px] overflow-hidden rounded-md border border-line bg-bg">
      <ReactFlowProvider><Chart {...props} /></ReactFlowProvider>
    </div>
  );
}
