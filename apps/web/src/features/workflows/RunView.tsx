import { Evidence } from '../projects/Deliverables';
import { Link } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import { MODE_INFO } from '@simployees/shared';
import { SIMULATED_PROVIDERS, SimulatedBadge } from '../../components/SimulatedBadge';
import { Button } from '../../components/ui/button';
import { Chip } from '../../components/ui/chip';
import { ApiError } from '../../lib/api';
import { useEmployees, useNames } from '../../lib/queries';
import { useTaskDecision } from '../approvals/decide';
import { STATUS_LABEL } from '../projects/useProjects';
import { RunGraph } from './RunGraph';
import { BudgetMeter, RunStatusChip } from './status';
import { useRun, useRunAction } from './useWorkflows';

/** One run: status, budget, controls, the live graph, and links to what it is made of. */
export function RunView({ id, onBack }: { id: string; onBack: () => void }) {
  const q = useRun(id);
  const act = useRunAction(id);
  const task = useTaskDecision();
  const name = useNames();
  const employees = useEmployees().data ?? [];
  const r = q.data;
  if (!r) return q.isError ? <p className="px-4 py-6 text-danger min-[900px]:px-8 min-[900px]:py-10">{q.error instanceof ApiError ? q.error.message : 'Could not load the run.'}</p> : null;
  const live = r.status === 'running' || r.status === 'paused';
  // work done by mock or demo agents is not real agent output
  const simulated = r.definition.roles.some((x) => SIMULATED_PROVIDERS.includes(employees.find((e) => e.id === x.employeeId)?.provider ?? ''));

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <button type="button" onClick={onBack} className="mb-6 inline-flex items-center gap-2 text-small text-ink-2 hover:text-ink">
        <ArrowLeft aria-hidden className="size-4" />All workflows
      </button>
      <section aria-label={r.name} className="flex flex-col gap-6">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="break-words text-h1">{r.name}</h1>
              <Chip>{MODE_INFO[r.mode].label}</Chip>
              <RunStatusChip status={r.status} />
              {simulated ? <SimulatedBadge /> : null}
            </div>
            <p className="max-w-[70ch] text-read text-ink-2">{r.definition.objective}</p>
            {r.note ? <p className="text-small text-muted" aria-label="Run note">{r.note}</p> : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {r.status === 'running' ? <Button size="sm" disabled={act.isPending} onClick={() => act.mutate('pause')}>Pause</Button> : null}
            {r.status === 'paused' ? <Button size="sm" disabled={act.isPending} onClick={() => act.mutate('resume')}>Resume</Button> : null}
            {live ? <Button size="sm" variant="danger" disabled={act.isPending} onClick={() => act.mutate('cancel')}>Cancel run</Button> : null}
          </div>
        </div>
        {act.error ? <p role="alert" className="text-small text-danger">{act.error instanceof ApiError ? act.error.message : String(act.error)}</p> : null}

        <dl className="grid gap-4 sm:grid-cols-3 rounded-md border border-line bg-surface px-5 py-4">
          <div className="flex flex-col gap-1"><dt className="text-label text-muted">Progress</dt><dd className="font-mono text-body text-ink">{r.progress.done} of {r.progress.total}</dd></div>
          <div className="flex flex-col gap-1"><dt className="text-label text-muted">Message budget</dt><dd><BudgetMeter used={r.budget.used} limit={r.budget.limit} /></dd></div>
          <div className="flex flex-col gap-1"><dt className="text-label text-muted">Roles</dt><dd className="break-words text-small text-ink-2">{r.definition.roles.map((x) => `${x.key}: ${name(x.employeeId)}`).join(', ')}</dd></div>
        </dl>

        <RunGraph run={r} />

        {r.tasks.length ? (
          <section aria-label="Run tasks" className="rounded-md border border-line bg-surface">
            <h2 className="border-b border-line px-5 py-3 text-h3">Tasks</h2>
            <ul>
              {r.tasks.map((t) => (
                <li key={t.id} className="grid min-w-0 lg:grid-cols-[minmax(0,1.6fr)_160px_150px_auto] items-center gap-4 border-b border-line px-5 py-3 last:border-b-0">
                  <a className="break-words text-body text-ink underline" href={'/deliverables?task=' + t.id}>{t.title}</a>
                  <span className="truncate text-small text-ink-2">{t.assigneeId ? name(t.assigneeId) : 'Unclaimed'}</span>
                  <span className="text-small text-ink-2">{STATUS_LABEL[t.status]}</span>
                  <span className="flex justify-end gap-2">
                    {t.status === 'awaiting_approval' ? (
                      <>
                        <Button size="sm" disabled={task.isPending} onClick={() => task.decide({ id: t.id, decision: 'approve' })} aria-label={`Approve ${t.title}`}>Approve</Button>
                        <Button size="sm" variant="quiet" disabled={task.isPending} onClick={() => task.decide({ id: t.id, decision: 'reject' })} aria-label={`Send back ${t.title}`}>Send back</Button>
                      </>
                    ) : null}
                  </span>
                  {t.dependsOn.map(id => r.tasks.find(d => d.id === id && d.status !== 'completed')).map(d => d &&
                    <a key={d.id} className="text-small text-action underline lg:col-span-4" href={'/deliverables?task=' + d.id}>
                      Waiting on {d.title} · {d.assigneeId ? name(d.assigneeId) : 'Unassigned'} · Review evidence
                    </a>)}
                  {t.status === 'awaiting_approval' && <div className="min-w-0 lg:col-span-4"><Evidence id={t.id} compact /></div>}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {r.state.gauntlet?.verdicts.length ? (
          <section aria-label="Gauntlet verdicts" className="rounded-md border border-line bg-surface px-5 py-4">
            <h2 className="mb-3 text-h3">Verdicts</h2>
            <ol className="flex flex-col gap-2">
              {r.state.gauntlet.verdicts.map((v, i) => (
                <li key={i} className="text-small text-ink-2"><span className="text-ink">{name(v.reviewerId)}</span> — {v.verdict === 'approve' ? 'approved' : 'asked for changes'}: {v.note}</li>
              ))}
            </ol>
          </section>
        ) : null}

        {r.meeting ? (
          <p className="text-small text-ink-2">Meeting: <Link className="text-ink underline underline-offset-4" to={`/meetings/${r.meeting.id}`}>{r.meeting.title}</Link> ({r.meeting.status})
            {r.meeting.summary ? <> — {r.meeting.summary.summary}</> : null}</p>
        ) : null}

        {r.findings.length ? (
          <section aria-label="Findings" className="rounded-md border border-line bg-surface px-5 py-4">
            <h2 className="mb-3 text-h3">Findings</h2>
            <ul className="flex flex-col gap-1">
              {r.findings.map((f) => <li key={f.id} className="text-small text-ink-2"><Link className="text-ink underline underline-offset-4" to="/knowledge">{f.title}</Link> — {name(f.createdBy)}</li>)}
            </ul>
          </section>
        ) : null}
      </section>
    </div>
  );
}
