import { useContext, useId, useState } from 'react';
import { ShieldQuestion } from 'lucide-react';
import { useNames, usePendingApprovals } from '../../lib/queries';
import type { ApprovalView } from '../../lib/types';
import { Button } from '../../components/ui/button';
import { SimulatedBadge } from '../../components/SimulatedBadge';
import { useApprovalDecision } from './decide';
import { FullContent } from './FullContent';
import { impact, runsOnYourMachine, sandboxNote } from './noSandbox';
import { ServerContracts } from '../../lib/contracts';

/** "Later" is remembered per approval id, so a reload does not bring a dismissed toast back. It stays in the approvals panel. */
const LATER_KEY = 'simployees.approvals.later';
const MAX_REMEMBERED = 200;
const readLater = (): string[] => {
  try { const v = JSON.parse(localStorage.getItem(LATER_KEY) ?? localStorage.getItem('nexus.approvals.later') /* saved before the rename */ ?? '[]'); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
};
const writeLater = (ids: string[]) => { try { localStorage.setItem(LATER_KEY, JSON.stringify(ids.slice(-MAX_REMEMBERED))); } catch { /* storage full or blocked: Later lasts until reload */ } };

function ApprovalCard({ a, onLater }: { a: ApprovalView; onLater: () => void }) {
  const isolation = useContext(ServerContracts).isolation;
  const id = useId();
  const name = useNames()(a.employeeId);
  const [note, setNote] = useState('');
  const decide = useApprovalDecision();
  const send = (decision: 'approve' | 'deny') => decide.decide({ id: a.id, decision, note });
  return (
    <div role="group" aria-label={`Approval request from ${name}`}
      className="toast flex min-w-[min(300px,100%)] flex-1 basis-[300px] flex-col gap-2 rounded-md border border-line-strong bg-surface p-3 shadow-[0_16px_40px_rgb(0_0_0/0.45)]">
      <div className="flex gap-3">
        <ShieldQuestion aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--act-awaiting-approval)]" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="flex flex-wrap items-center gap-1.5 text-small font-medium text-ink">{a.kind === 'merge' ? `Merge request: ${name}'s work` : `${name} asks for your approval`}{a.simulated ? <SimulatedBadge /> : null}</p>
          <p className="line-clamp-2 break-words text-small text-ink-2" title={a.summary}>{a.summary}</p>
          <p className="text-label text-ink-2"><strong>Impact</strong> · {impact(a)}</p>
          {a.detail.tool && a.kind !== 'merge' ? <p className="font-mono text-label text-muted">{a.detail.tool} · {a.detail.risk}</p> : null}
          {runsOnYourMachine(a) ? <p className="text-label text-ink-2">{sandboxNote(isolation)}</p> : null}
          <FullContent a={a} />
        </div>
      </div>
      <label htmlFor={`${id}-note`} className="sr-only">Note (optional)</label>
      <input id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} autoComplete="off" placeholder="Note (optional)"
        className="h-8 w-full rounded-sm border border-line-strong bg-bg-sunken px-2.5 text-small text-ink placeholder:text-muted focus-visible:border-action focus-visible:outline-none" />
      <div className="flex items-center justify-end gap-2">
        <Button size="sm" variant="quiet" onClick={onLater}>Later</Button>
        <Button size="sm" variant="danger" disabled={decide.isPending} onClick={() => send('deny')}>Deny</Button>
        <Button size="sm" variant="secondary" disabled={decide.isPending} onClick={() => send('approve')}>Approve</Button>
      </div>
    </div>
  );
}

/**
 * Pending tool approvals as a compact dock under the page content (in the layout, so it never covers a page's controls); formerly a stack in the bottom-right corner (never over the top bar or a page's main actions).
 * The stack is capped in height and scrolls; "Later" hides one here for good (it stays in the approvals panel).
 */
export function ApprovalToasts() {
  const pending = usePendingApprovals();
  const [later, setLater] = useState<string[]>(readLater);
  const shown = (pending.data ?? []).filter((a) => !later.includes(a.id));
  const dismiss = (id: string) => setLater((l) => { const next = [...l, id]; writeLater(next); return next; });
  if (!shown.length) return null;
  return (
    <div aria-label="Approval requests" role="region"
      className="flex max-h-[min(40vh,360px)] shrink-0 flex-wrap items-start gap-2 overflow-y-auto border-t border-line bg-bg-sunken p-2">
      {shown.map((a) => <ApprovalCard key={a.id} a={a} onLater={() => dismiss(a.id)} />)}
    </div>
  );
}
