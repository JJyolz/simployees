import type { ReactNode } from 'react';
import type { UsageKind } from '@simployees/shared';
import { Chip } from '../../components/ui/chip';

export const KIND_LABEL: Record<UsageKind, string> = { measured: 'Measured', estimated: 'Estimated', unavailable: 'Unavailable' };
export const KIND_HELP: Record<UsageKind, string> = {
  measured: 'Counted by the provider and reported back to Simployees.',
  estimated: 'Counted by Simployees from text length; not a provider or billing figure.',
  unavailable: 'This runtime did not report usage for these turns.',
};

export const time = (ts: string) => new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-small text-muted">{children}</p>;
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[150px_minmax(0,1fr)] gap-3 border-b border-line py-2.5 text-small last:border-b-0">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </div>
  );
}

export function KindChip({ kind }: { kind: UsageKind }) {
  return <Chip>{KIND_LABEL[kind]}</Chip>;
}

export function Stat({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-sm bg-bg-sunken px-4 py-3">
      <span className="text-label text-muted">{label}</span>
      <span className="font-mono text-h3 text-ink">{value}</span>
      {note ? <span className="text-label text-muted">{note}</span> : null}
    </div>
  );
}
