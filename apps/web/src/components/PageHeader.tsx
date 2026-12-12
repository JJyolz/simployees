import type { ReactNode } from 'react';
import { useMode } from '../features/demo/mode';
import { SimulatedBadge } from './SimulatedBadge';

export function PageHeader({ title, lead, actions }: { title: string; lead?: ReactNode; actions?: ReactNode }) {
  // in the demo company every figure and row on the page is simulated
  const demo = useMode((s) => s.mode) === 'demo';
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4 min-[900px]:mb-8 min-[900px]:gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="flex items-center gap-3 text-h1">{title}{demo ? <SimulatedBadge /> : null}</h1>
        {lead ? <p className="max-w-[62ch] text-read text-ink-2">{lead}</p> : null}
      </div>
      {actions}
    </div>
  );
}
