import { Evidence } from '../projects/Deliverables';
import { SimulatedBadge } from '../../components/SimulatedBadge';
import { ClipboardCheck, ShieldQuestion } from 'lucide-react';
import { useNames, usePendingApprovals, useTasks } from '../../lib/queries';
import { Button } from '../../components/ui/button';
import { useApprovalDecision, useTaskDecision } from './decide';
import { FullContent } from './FullContent';
import { impact, runsOnYourMachine, sandboxNote } from './noSandbox';
import { useContext } from 'react';
import { ServerContracts } from '../../lib/contracts';

const ROW = 'flex items-start gap-3 border-b border-line py-3 first:pt-0 last:border-b-0 last:pb-0';

/** Everything waiting on the CEO: tool approvals and tasks reported done (awaiting approval). */
export function ApprovalsPanel() {
  const isolation = useContext(ServerContracts).isolation;
  const name = useNames();
  const approvals = usePendingApprovals();
  const tasks = useTasks();
  const tool = useApprovalDecision();
  const task = useTaskDecision();
  const waiting = (tasks.data ?? []).filter((t) => t.status === 'awaiting_approval');
  const pending = approvals.data ?? [];

  if (approvals.isLoading || tasks.isLoading) return <p className="text-small text-muted">Loading…</p>;
  if (approvals.isError || tasks.isError) return <p role="alert" className="text-small text-danger">Could not load what is waiting for you.</p>;
  if (!pending.length && !waiting.length) return <p className="text-small text-muted">Nothing needs your decision.</p>;

  return (
    <ul aria-label="Waiting for your decision" className="flex flex-col">
      {pending.map((a) => (
        <li key={a.id} className={ROW}>
          <ShieldQuestion aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--act-awaiting-approval)]" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p className="text-small font-medium text-ink">{a.kind === 'merge' ? `Merge request: ${name(a.employeeId)}'s work` : `${name(a.employeeId)} asks to use ${a.detail.tool ?? 'a tool'}`}</p>
            <p className="break-words text-small text-ink-2">{a.summary}</p>
            <p className="text-label text-ink-2"><strong>Impact</strong> · {impact(a)}</p>
            {runsOnYourMachine(a) ? <p className="text-label text-muted">{sandboxNote(isolation)}</p> : null}
            {a.simulated ? <span><SimulatedBadge /></span> : null}
            <p className="text-label text-muted">{a.detail.risk ?? 'Review required'} · {new Date(a.createdAt).toLocaleString()}</p>
            <FullContent a={a} />
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="secondary" disabled={tool.isPending} onClick={() => tool.decide({ id: a.id, decision: 'approve' })}>Approve</Button>
              <Button size="sm" variant="danger" disabled={tool.isPending} onClick={() => tool.decide({ id: a.id, decision: 'deny' })}>Deny</Button>
            </div>
          </div>
        </li>
      ))}
      {waiting.map((t) => (
        <li key={t.id} className={ROW}>
          <ClipboardCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--act-completed)]" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p className="flex flex-wrap items-center gap-1.5 text-small font-medium text-ink">{t.title}{t.simulated ? <SimulatedBadge /> : null}</p>
            <p className="text-small text-ink-2">{name(t.assigneeId)} reported it done. It is complete only when you approve it.</p>
            <Evidence id={t.id} compact />
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="secondary" disabled={task.isPending} onClick={() => task.decide({ id: t.id, decision: 'approve' })}>Approve task</Button>
              <Button size="sm" variant="quiet" disabled={task.isPending} onClick={() => task.decide({ id: t.id, decision: 'reject' })}>Send back</Button>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
