import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { Field, Input, Select } from '../../components/ui/field';

/**
 * P1 item 22: bounded overnight runs, off by default. The server checks every gate (sandbox, local models only, the
 * exact opt-in, and for unattended runs a passed supervised rehearsal) and refuses with the reasons; this panel shows
 * them, starts a run with limits, stops it, and shows the reconciled report when it ends.
 */
export const OPT_IN = 'I understand Simployees will run my employees without me until the limits are reached';
type Mode = 'rehearsal' | 'unattended';
interface Run {
  id: string; mode: Mode; status: 'running' | 'completed' | 'stopped'; started_at: string; ends_at: string; ended_at: string | null; end_reason: string | null;
  limits: { maxMinutes: number; maxTurns: number; maxCostUsd: number; maxConcurrent: number };
  progress: { turns: number; costUsd: number; open: number } | null;
  report: null | {
    endReason: string; reconciliation: { matches: boolean; counted: { turns: number; costUsd: number }; recorded: { turns: number; costUsd: number } };
    tasks: { completed: unknown[]; failed: unknown[]; awaitingApproval: unknown[] }; approvals: unknown[]; uncertain: unknown[];
    missingChecks: { taskId: string; title: string; reasons: string[] }[];
    unfinished?: { taskId: string; title: string; status: string; employeeName: string | null }[];
  };
}
interface State { runs: Run[]; gates: Record<Mode, string[]> }

export function OvernightPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['overnight'], queryFn: () => api<State>('GET', '/api/overnight'), refetchInterval: 15000 });
  const [mode, setMode] = useState<Mode>('rehearsal');
  const [limits, setLimits] = useState({ maxMinutes: 20, maxTurns: 40, maxCostUsd: 0, maxConcurrent: 1 });
  const [confirm, setConfirm] = useState('');
  const done = () => void qc.invalidateQueries({ queryKey: ['overnight'] });
  const start = useMutation({ mutationFn: () => api<Run>('POST', '/api/overnight', { mode, confirm, ...limits }), onSuccess: () => { setConfirm(''); done(); } });
  const stop = useMutation({ mutationFn: (id: string) => api<Run>('POST', `/api/overnight/${id}/stop`, {}), onSuccess: done });
  if (q.isError) return <p role="alert" className="text-small text-danger">Overnight runs are unavailable on this server.</p>;
  if (!q.data) return <p className="text-small text-muted">Loading…</p>;
  const running = q.data.runs.find((r) => r.status === 'running');
  const gates = q.data.gates[mode];
  const num = (k: keyof typeof limits, label: string, min: number, max: number, step = 1) => (
    <Field id={`ovn-${k}`} label={label}>
      <Input id={`ovn-${k}`} type="number" min={min} max={max} step={step} value={limits[k]} onChange={(e) => setLimits({ ...limits, [k]: Number(e.target.value) })} />
    </Field>
  );
  return (
    <div className="flex flex-col gap-4 text-small">
      {running ? (
        <section aria-label="Overnight run in progress" className="rounded-md border border-action p-3">
          <p className="font-medium text-ink">{running.mode === 'rehearsal' ? 'Supervised rehearsal' : 'Unattended run'} is on, until {new Date(running.ends_at).toLocaleTimeString()}</p>
          {running.progress ? <p className="text-ink-2">{running.progress.turns} of {running.limits.maxTurns} turns · ${running.progress.costUsd.toFixed(4)} of ${running.limits.maxCostUsd} · {running.progress.open} open</p> : null}
          <Button variant="danger" className="mt-2" disabled={stop.isPending} onClick={() => stop.mutate(running.id)}>Stop the overnight run</Button>
        </section>
      ) : (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); start.mutate(); }}>
          <p className="text-ink-2">Off unless you start it. Employees work until the window or a limit ends the run; approvals wait for you in the morning.</p>
          <Field id="ovn-mode" label="Kind">
            <Select id="ovn-mode" value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
              <option value="rehearsal">Supervised rehearsal (you watch, at most 30 minutes)</option>
              <option value="unattended">Unattended run</option>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            {num('maxMinutes', 'Window (minutes)', 1, mode === 'rehearsal' ? 30 : 720)}
            {num('maxTurns', 'Turn limit', 1, 500)}
            {num('maxCostUsd', 'Cost limit ($)', 0, 1000, 0.01)}
            {num('maxConcurrent', 'At the same time', 1, 8)}
          </div>
          {gates.length ? (
            <div role="alert" className="rounded-md border border-danger p-3">
              <p className="font-medium text-danger">Not allowed yet</p>
              <ul className="list-disc pl-5">{gates.map((g) => <li key={g}>{g}</li>)}</ul>
            </div>
          ) : <p className="text-ink-2">Every safety check passes for this kind of run.</p>}
          <Field id="ovn-confirm" label="To start, type this sentence exactly" hint={OPT_IN}>
            <Input id="ovn-confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
          </Field>
          {start.isError ? <p role="alert" className="text-danger">{start.error instanceof ApiError ? start.error.message : String(start.error)}</p> : null}
          <div><Button type="submit" variant="primary" disabled={start.isPending || gates.length > 0 || confirm !== OPT_IN}>Start</Button></div>
        </form>
      )}
      {q.data.runs.filter((r) => r.report).slice(0, 3).map((r) => (
        <article key={r.id} aria-label={`Overnight ${r.mode} report`} className="border-t border-line pt-3">
          <p className="font-medium text-ink">{r.mode === 'rehearsal' ? 'Rehearsal' : 'Unattended run'} · {new Date(r.started_at).toLocaleString()} · {r.status}</p>
          <p className="text-ink-2">{r.report!.endReason}</p>
          <p className={r.report!.reconciliation.matches ? 'text-ink-2' : 'text-danger'}>
            {r.report!.reconciliation.matches ? 'Counts reconcile' : 'Counts do not reconcile'}: {r.report!.reconciliation.recorded.turns} turns recorded, ${r.report!.reconciliation.recorded.costUsd.toFixed(4)} cost.
          </p>
          <p className="text-ink-2">{r.report!.tasks.completed.length} completed · {r.report!.tasks.failed.length} failed · {r.report!.tasks.awaitingApproval.length + r.report!.approvals.length} waiting for you · {r.report!.uncertain.length} may have run before a restart</p>
          {r.report!.missingChecks.map((m) => <p key={m.taskId} className="text-danger">{m.title}: {m.reasons.join(' ')}</p>)}
          {r.report!.unfinished?.map((u) => <p key={u.taskId} className="text-danger">Left unfinished: {u.title} ({u.status}{u.employeeName ? `, ${u.employeeName}` : ''})</p>)}
        </article>
      ))}
    </div>
  );
}
