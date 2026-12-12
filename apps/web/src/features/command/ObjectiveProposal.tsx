import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, ApiError } from '../../lib/api';
import { useEmployees } from '../../lib/queries';
import { Button } from '../../components/ui/button';
import { Field, Input, Select, Textarea } from '../../components/ui/field';
import { useProjectList } from '../projects/useProjects';

/**
 * P1 items 11–14 and 21: the CEO writes a company objective; the Chief of Staff (a local model) drafts a plan across
 * projects; the server checks it; the CEO edits it and dispatches it once. Nothing runs and nobody is hired before that.
 */
type Step = { key: string; title: string; ownerId: string; instruction: string; dependsOn?: string[]; acceptanceCriteria?: string[]; requiredEvidence?: string[]; budgetUsd?: number };
type Plan = { projectId: string; managerId: string; reviewerId: string; steps: Step[] };
type Gap = { role: string; skill?: string; reason: string; templateId?: string; skillId?: string; skillName?: string };
export interface ProposalView {
  id: string; objective: string; status: 'draft' | 'dispatched' | 'cancelled'; source: 'model' | 'fallback' | 'edited'; model: string;
  proposal: { summary: string; projects: Plan[]; staffingGaps: Gap[] }; errors: string[]; warnings: string[];
  runs: { projectId: string; runId: string }[] | null;
}

const SOURCE: Record<ProposalView['source'], string> = {
  model: 'Written by the Chief of Staff', fallback: 'Fallback draft: not written by a model', edited: 'Edited by you',
};

export function ObjectiveProposal() {
  const qc = useQueryClient();
  const projects = useProjectList();
  const employees = useEmployees();
  const name = (id: string) => employees.data?.find((e) => e.id === id)?.name ?? id;
  const [objective, setObjective] = useState('');
  const [view, setView] = useState<ProposalView | null>(null);
  const [draft, setDraft] = useState<ProposalView['proposal'] | null>(null);
  const show = (v: ProposalView) => { setView(v); setDraft(structuredClone(v.proposal)); };
  const fail = (e: unknown) => (e instanceof ApiError ? e.message : String(e));

  const propose = useMutation({ mutationFn: () => api<ProposalView>('POST', '/api/objectives/propose', { objective }), onSuccess: show });
  const save = useMutation({ mutationFn: () => api<ProposalView>('PUT', `/api/objectives/proposals/${view!.id}`, { proposal: draft }), onSuccess: show });
  const cancel = useMutation({ mutationFn: () => api<ProposalView>('POST', `/api/objectives/proposals/${view!.id}/cancel`, {}), onSuccess: show });
  const dispatch = useMutation({
    mutationFn: () => api<ProposalView>('POST', `/api/objectives/proposals/${view!.id}/dispatch`, {}),
    onSuccess: (v) => { show(v); void qc.invalidateQueries({ queryKey: ['workflows'] }); void qc.invalidateQueries({ queryKey: ['projects'] }); },
  });
  const busy = propose.isPending || save.isPending || cancel.isPending || dispatch.isPending;
  const error = [propose, save, cancel, dispatch].find((m) => m.isError)?.error;
  const dirty = !!view && JSON.stringify(draft) !== JSON.stringify(view.proposal);

  const setPlan = (i: number, patch: Partial<Plan>) => setDraft((d) => d && { ...d, projects: d.projects.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const setStep = (i: number, k: number, patch: Partial<Step>) =>
    setPlan(i, { steps: draft!.projects[i]!.steps.map((s, j) => (j === k ? { ...s, ...patch } : s)) });

  const submit = (e: FormEvent) => { e.preventDefault(); if (objective.trim()) propose.mutate(); };
  return (
    <div className="flex flex-col gap-4 text-small">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field id="cos-objective" label="Company objective" hint="The Chief of Staff plans it across your active projects. Nothing starts until you dispatch.">
          <Textarea id="cos-objective" value={objective} onChange={(e) => setObjective(e.target.value)} className="min-h-20" maxLength={4000} />
        </Field>
        <div><Button type="submit" variant="primary" disabled={busy || !objective.trim()}>{propose.isPending ? 'The Chief of Staff is planning…' : 'Ask the Chief of Staff'}</Button></div>
      </form>
      {error ? <p role="alert" className="text-danger">{fail(error)}</p> : null}
      {view && draft ? (
        <section aria-label="Proposal" className="flex flex-col gap-3 border-t border-line pt-4">
          <p className={view.source === 'fallback' ? 'font-medium text-danger' : 'font-medium text-ink'}>{SOURCE[view.source]} · {view.model} · {view.status}</p>
          <p className="whitespace-pre-wrap break-words text-ink-2">{draft.summary}</p>
          {draft.projects.map((p, i) => {
            const project = projects.data?.find((x) => x.id === p.projectId);
            const members = project?.members.map((m) => m.employeeId) ?? [];
            const people = (value: string, onChange: (v: string) => void, label: string, id: string) => (
              <Select id={id} aria-label={label} value={value} disabled={view.status !== 'draft'} onChange={(e) => onChange(e.target.value)}>
                {!members.includes(value) ? <option value={value}>{name(value)} (not a member)</option> : null}
                {members.map((m) => <option key={m} value={m}>{name(m)}</option>)}
              </Select>
            );
            return (
              <article key={p.projectId} aria-label={`Plan for ${project?.name ?? p.projectId}`} className="rounded-md border border-line p-3">
                <h3 className="mb-2 font-medium text-ink">{project?.name ?? p.projectId}</h3>
                <div className="mb-3 grid grid-cols-2 gap-2">
                  <div><p className="text-label text-muted">Manager</p>{people(p.managerId, (v) => setPlan(i, { managerId: v }), `Manager of ${project?.name}`, `mgr-${i}`)}</div>
                  <div><p className="text-label text-muted">Independent reviewer</p>{people(p.reviewerId, (v) => setPlan(i, { reviewerId: v }), `Reviewer of ${project?.name}`, `rev-${i}`)}</div>
                </div>
                <ol className="flex flex-col gap-2">
                  {p.steps.map((s, k) => (
                    <li key={s.key} className="grid grid-cols-[minmax(0,1fr)_10rem] gap-2 border-t border-line pt-2">
                      <Input aria-label={`Step ${s.key} title`} value={s.title} disabled={view.status !== 'draft'} onChange={(e) => setStep(i, k, { title: e.target.value })} />
                      {people(s.ownerId, (v) => setStep(i, k, { ownerId: v }), `Owner of step ${s.key}`, `own-${i}-${k}`)}
                      <p className="col-span-2 text-label text-muted">
                        {s.key}{s.dependsOn?.length ? ` · after ${s.dependsOn.join(', ')}` : ''}{s.requiredEvidence?.length ? ` · needs ${s.requiredEvidence.join(', ')}` : ''}
                      </p>
                    </li>
                  ))}
                </ol>
                <p className="mt-2 text-label text-muted">Simployees adds an independent review step owned by the reviewer.</p>
              </article>
            );
          })}
          {view.errors.length ? (
            <div role="alert" className="rounded-md border border-danger p-3">
              <p className="font-medium text-danger">Fix these before dispatch</p>
              <ul className="list-disc pl-5">{view.errors.map((e) => <li key={e}>{e}</li>)}</ul>
            </div>
          ) : null}
          {view.warnings.length ? <ul aria-label="Warnings" className="list-disc pl-5 text-ink-2">{view.warnings.map((w) => <li key={w}>{w}</li>)}</ul> : null}
          {draft.staffingGaps.length ? (
            <div aria-label="Staffing recommendations">
              <p className="font-medium text-ink">Recommendations (nothing is hired or switched on for you)</p>
              <ul className="list-disc pl-5">
                {draft.staffingGaps.map((g) => (
                  <li key={g.role}>
                    <strong>{g.role}</strong>{g.skill ? ` · ${g.skill}` : ''}: {g.reason}
                    {g.skillName ? <> · <Link className="underline" to="/skills">Skill: {g.skillName}</Link></> : null}
                    {g.templateId ? <> · <Link className="underline" to="/employees">Hire template: {g.templateId}</Link></> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {view.runs ? (
            <p role="status">Dispatched once: {view.runs.map((r) => <Link key={r.runId} className="mr-2 underline" to={`/workflows/${r.runId}`}>{projects.data?.find((x) => x.id === r.projectId)?.name ?? r.projectId}</Link>)}</p>
          ) : null}
          {view.status === 'draft' ? (
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy || !dirty} onClick={() => save.mutate()}>Save changes</Button>
              <Button variant="primary" disabled={busy || dirty || view.errors.length > 0} onClick={() => dispatch.mutate()}
                title={dirty ? 'Save your changes first' : view.errors.length ? 'Fix the errors first' : undefined}>Dispatch</Button>
              <Button variant="quiet" disabled={busy} onClick={() => cancel.mutate()}>Cancel proposal</Button>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
