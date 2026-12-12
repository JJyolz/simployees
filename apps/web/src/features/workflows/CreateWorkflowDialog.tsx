import { PlanReview } from './PlanReview';
import { useId, useLayoutEffect, useRef, useMemo, useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import {
  MEETING_TYPE_LABELS, MEETING_TYPES, MODE_COMPLETIONS, WorkflowDefinitionSchema,
  type MeetingType, type WorkflowCompletion, type WorkflowDefinitionInput, type WorkflowMode,
} from '@simployees/shared';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Field, Input, Select, Textarea } from '../../components/ui/field';
import { ApiError } from '../../lib/api';
import { useEmployees } from '../../lib/queries';
import { useProjectList } from '../projects/useProjects';
import { takesSteps, template } from './template';
import { useModes, useStartWorkflow, type RunDetailView } from './useWorkflows';

const COMPLETION_LABEL: Record<WorkflowCompletion, string> = {
  all_tasks_done: 'All tasks done', manager_reports: 'The manager reports it done', ceo_approves: 'You approve the result', rounds_done: 'The meeting ends',
};
type Step = NonNullable<WorkflowDefinitionInput['steps']>[number];
interface Issue { path: string; message: string }

function issuesOf(def: unknown): Issue[] {
  const r = WorkflowDefinitionSchema.safeParse(def);
  return r.success ? [] : r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

function Issues({ list, label }: { list: Issue[]; label: string }) {
  if (!list.length) return null;
  return (
    <ul aria-label={label} className="flex flex-col gap-1">
      {list.map((i, n) => <li key={n} className="text-label text-danger">{i.path ? <span className="font-mono">{i.path}: </span> : null}{i.message}</li>)}
    </ul>
  );
}

/** Pick a mode, then edit its definition (a form, or the JSON for custom). Errors from the shared schema show inline. */
export interface ObjectivePlan { name: string; definition: WorkflowDefinitionInput; warnings?: string[]; staffing?: { templateId: string; role: string; reason: string }[] }
export function CreateWorkflowDialog({ open, onOpenChange, onStarted, plan }: {
  plan?: ObjectivePlan;
  open: boolean; onOpenChange: (open: boolean) => void; onStarted: (r: RunDetailView) => void;
}) {
  const id = useId();
  const modes = useModes().data ?? [];
  const all = (useEmployees().data ?? []).filter((e) => e.status === 'active');
  const projects = (useProjectList().data ?? []).filter((p) => p.status === 'active');
  const [mode, setMode] = useState<WorkflowMode | null>(plan?.definition.mode ?? null);
  const [name, setName] = useState(plan?.name ?? '');
  const [preview, show] = useState(false);
  const first = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!plan || !first.current) return;
    const dialog = first.current.closest<HTMLElement>('[role="dialog"]');
    if (dialog) { dialog.scrollTop = 0; dialog.focus({ preventScroll: true }); }
  }, [preview, plan]);
  const [def, setDef] = useState<WorkflowDefinitionInput | null>(plan?.definition ?? null);
  const project = projects.find(p => p.id === def?.projectId);
  const employees = plan && def?.projectId ? all.filter(e => project?.members.some(m => m.employeeId === e.id)) : all;
  const [json, setJson] = useState('');
  const [error, setError] = useState<string | null>(null);

  const reset = () => { setMode(null); setName(''); setDef(null); setJson(''); setError(null); };
  const start = useStartWorkflow((r) => { reset(); onOpenChange(false); onStarted(r); });

  const pick = (m: WorkflowMode) => {
    const d = template(m, employees.map((e) => e.id));
    setMode(m); setDef(d); setJson(JSON.stringify(d, null, 2)); setError(null);
  };
  // custom is edited as JSON; the other modes through the form
  const parsedJson = useMemo(() => {
    if (mode !== 'custom') return { value: def, error: null as string | null };
    try { return { value: JSON.parse(json) as WorkflowDefinitionInput, error: null }; } catch (e) { return { value: null, error: `Not valid JSON: ${(e as Error).message}` }; }
  }, [mode, json, def]);
  const current = parsedJson.value;
  const issues = useMemo(() => (current ? issuesOf(current) : []), [current]);
  const at = (prefix: string) => issues.filter((i) => i.path === prefix || i.path.startsWith(`${prefix}.`));
  const other = issues.filter((i) => !['roles', 'steps', 'limits', 'objective'].some((p) => i.path === p || i.path.startsWith(`${p}.`)));
  const staffing = !plan || !def ? '' :
    !modes.some(m => m.mode === mode && m.available) ? 'This workflow is unavailable on the connected server.' :
    def.projectId && !project ? 'Choose an active project.' :
    mode === 'engineering' && (!project?.repoPath || project.kind !== 'code') ? 'Connect a code repository in Projects first.' :
    def.roles.some(r => !employees.some(e => e.id === r.employeeId)) ? 'Assign every role to an active member. Add missing people in Team.' :
    mode === 'team' && (def.roles.length < 2 || new Set(def.roles.map(r => r.employeeId)).size !== def.roles.length) ? 'Choose a manager and at least one other team member. Assign each person once.' :
    plan.warnings && def.roles.find(r => r.key === 'impl')?.employeeId === def.roles.find(r => r.key === 'review')?.employeeId ? 'Choose a reviewer other than the implementer.' :
    !def.acceptanceCriteria?.length ? 'Add an acceptance criterion before preview.' : '';
  const ready = !staffing && !!current && !issues.length && !parsedJson.error && !!name.trim();

  const patch = (p: Partial<WorkflowDefinitionInput>) => setDef((d) => (d ? { ...d, ...p } : d));
  const setRole = (i: number, p: Partial<{ key: string; employeeId: string }>) => patch({ roles: def!.roles.map((r, n) => (n === i ? { ...r, ...p } : r)) });
  const setStep = (i: number, p: Partial<Step>) => patch({ steps: (def!.steps ?? []).map((s, n) => (n === i ? { ...s, ...p } : s)) });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!ready || start.isPending) return;
    if (plan && !preview) { show(true); return; }
    start.mutate({ name: name.trim(), definition: current }, { onError: (e) => setError(e instanceof ApiError ? e.message : String(e)) });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (start.isPending) return; if (!o) reset(); onOpenChange(o); }}>
      <DialogContent size="lg" title={plan ? preview ? 'Review before dispatch' : 'Team objective' : 'New workflow'}
        description={plan ? (plan.warnings ? 'Rules-based proposal · Review the assignments and checks' : 'Manual draft') + ' · Supervised workflow' : 'Each workflow starts real work within a message budget.'}>
        {plan && <div ref={first} />}
        {plan?.staffing?.map(h => <p key={h.templateId} className="mb-2 rounded-md border border-line p-3 text-small"><strong>Suggested hire · {h.role}</strong> {h.reason}</p>)}
        {plan?.warnings?.map((w,i) => <p key={i} className="mb-2 text-small text-ink-2">{w}</p>)}
        {preview && def && plan ? <>
          {ready ? <PlanReview definition={WorkflowDefinitionSchema.parse(def)} project={project?.name} /> : <p role="alert">{staffing || 'Check the draft again.'}</p>}
          {error && <p role="alert">{error}</p>}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button disabled={start.isPending} onClick={() => show(false)}>Edit draft</Button>
            <Button variant="primary" disabled={!ready || start.isPending} onClick={e => {
              if (e.detail < 2) start.mutate({ name: name.trim(), definition: def }, { onError: e => setError(e.message) });
            }}>Dispatch plan</Button>
          </div>
        </> : !mode || !def ? (
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-label font-medium text-ink-2">Mode</legend>
            <div className="grid grid-cols-3 gap-3">
              {modes.map((m) => (
                <button key={m.mode} type="button" disabled={!m.available} onClick={() => pick(m.mode)} aria-label={`${m.label} mode`}
                  title={m.available ? undefined : m.reason}
                  className="flex flex-col gap-1 rounded-sm border border-line-strong bg-bg-sunken p-3 text-left transition-colors duration-150 hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-45">
                  <span className="text-body font-medium text-ink">{m.label}</span>
                  <span className="text-label text-ink-2">{m.description}</span>
                  <span className="text-label text-muted">{m.available ? m.roles : `Unavailable: ${m.reason}`}</span>
                </button>
              ))}
            </div>
            {employees.length < 2 ? <p className="text-small text-muted">Most modes need at least two active employees.</p> : null}
          </fieldset>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-5" noValidate aria-label="Workflow definition">
            <div className="flex items-center justify-between">
              <span className="text-small text-ink-2">Mode: <span className="text-ink">{modes.find((m) => m.mode === mode)?.label}</span></span>
              {plan ? <Button size="sm" variant="quiet" onClick={() => onOpenChange(false)}>Back to brief</Button> :
                <Button size="sm" variant="quiet" onClick={() => { setMode(null); setDef(null); }}>Change mode</Button>}
            </div>
            <Field id={`${id}-name`} label="Name">
              <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="off" placeholder="Launch page" />
            </Field>

            {mode === 'custom' ? (
              <Field id={`${id}-json`} label="Definition (JSON)" hint="With steps it runs as a pipeline; without steps it needs a manager role and runs as a team.">
                <Textarea id={`${id}-json`} value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false}
                  aria-invalid={!!parsedJson.error || issues.length > 0} className="min-h-72 font-mono text-small" />
              </Field>
            ) : (
              <>
                {plan?.warnings && <p className="text-label text-ink-2">Edit the instructions and acceptance criteria. For different roles or dependencies, go back and choose Step by step.</p>}
                <Field id={`${id}-obj`} label="Objective" error={at('objective')[0]?.message}>
                  <Textarea readOnly={!!plan?.warnings} id={`${id}-obj`} value={def.objective} onChange={(e) => patch({ objective: e.target.value })} maxLength={4000} aria-invalid={at('objective').length > 0} />
                </Field>

                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-2 text-label font-medium text-ink-2">Roles</legend>
                  {def.roles.map((r, i) => (
                    <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] items-center gap-2">
                      <Input readOnly={!!plan?.warnings} aria-label={`Role ${i + 1} key`} value={r.key} onChange={(e) => setRole(i, { key: e.target.value })} className="font-mono" />
                      <Select disabled={!!plan?.warnings} aria-label={`Role ${r.key || i + 1} employee`} value={r.employeeId} onChange={(e) => setRole(i, { employeeId: e.target.value })}>
                        <option value="">Choose an employee</option>
                        {employees.map((e) => <option key={e.id} value={e.id}>{e.name}{e.title ? ` — ${e.title}` : ''}</option>)}
                      </Select>
                      <Button size="sm" variant="quiet" disabled={!!plan?.warnings} aria-label={`Remove role ${r.key}`} onClick={() => patch({ roles: def.roles.filter((_, n) => n !== i) })}><X aria-hidden className="size-4" /></Button>
                    </div>
                  ))}
                  <div><Button size="sm" variant="quiet" disabled={!!plan?.warnings} onClick={() => patch({ roles: [...def.roles, { key: `role${def.roles.length + 1}`, employeeId: '' }] })}><Plus aria-hidden className="size-4" />Add role</Button></div>
                  <Issues list={at('roles')} label="Role problems" />
                </fieldset>

                {takesSteps(mode) ? (
                  <fieldset className="flex flex-col gap-3">
                    <legend className="mb-2 text-label font-medium text-ink-2">{mode === 'swarm' ? 'Task pool' : 'Steps'}</legend>
                    {(def.steps ?? []).map((s, i) => {
                      const keys = (def.steps ?? []).map((x, n) => x.key ?? `step${n + 1}`).filter((_, n) => n !== i);
                      return (
                        <div key={i} role="group" aria-label={`Step ${i + 1}`} className="flex flex-col gap-2 rounded-sm border border-line p-3">
                          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] items-center gap-2">
                            <Input readOnly={!!plan?.warnings} aria-label={`Step ${i + 1} key`} value={s.key ?? ''} onChange={(e) => setStep(i, { key: e.target.value })} className="font-mono" />
                            {mode === 'pipeline' ? (
                              <Select disabled={!!plan?.warnings} aria-label={`Step ${i + 1} role`} value={s.roleKey ?? ''} onChange={(e) => setStep(i, { roleKey: e.target.value })}>
                                <option value="">Choose a role</option>
                                {def.roles.map((r) => <option key={r.key} value={r.key}>{r.key}</option>)}
                              </Select>
                            ) : <span className="text-label text-muted">Any member can claim it</span>}
                            <Button size="sm" variant="quiet" disabled={!!plan?.warnings} aria-label={`Remove step ${i + 1}`} onClick={() => patch({ steps: (def.steps ?? []).filter((_, n) => n !== i) })}><X aria-hidden className="size-4" /></Button>
                          </div>
                          {plan && <Input aria-label={`Step ${i + 1} title`} placeholder="Step title" value={s.title ?? ''} maxLength={200} onChange={e => setStep(i, { title: e.target.value || undefined })} />}
                          {plan && <div className="flex flex-wrap gap-3 text-label">
                            {(['file_change','test_result','artifact'] as const).map(kind => <label key={kind}>
                              <input type="checkbox" disabled={!!plan?.warnings} checked={s.requiredEvidence?.includes(kind) ?? false}
                                onChange={e => setStep(i, { requiredEvidence: e.target.checked ? [...(s.requiredEvidence ?? []), kind] : s.requiredEvidence?.filter(x => x !== kind) })} /> {kind.replaceAll('_', ' ')}
                            </label>)}
                          </div>}
                          <Textarea aria-label={`Step ${i + 1} instruction`} value={s.instruction} onChange={(e) => setStep(i, { instruction: e.target.value })} className="min-h-16" />
                          {mode === 'pipeline' && keys.length ? (
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                              <span className="text-label text-muted">Starts after:</span>
                              {keys.map((k) => (
                                <label key={k} className="flex items-center gap-2 text-small">
                                  <input type="checkbox" disabled={!!plan?.warnings} className="size-4 accent-[var(--action)]" checked={(s.dependsOn ?? []).includes(k)}
                                    onChange={(e) => setStep(i, { dependsOn: e.target.checked ? [...(s.dependsOn ?? []), k] : (s.dependsOn ?? []).filter((d) => d !== k) })} />
                                  <span className="font-mono">{k}</span>
                                </label>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                    <div><Button size="sm" variant="quiet" disabled={!!plan?.warnings} onClick={() => patch({ steps: [...(def.steps ?? []), { key: `step${(def.steps ?? []).length + 1}`, instruction: '', ...(mode === 'pipeline' ? { roleKey: def.roles[0]?.key } : {}) }] })}><Plus aria-hidden className="size-4" />Add {mode === 'swarm' ? 'task' : 'step'}</Button></div>
                    <Issues list={at('steps')} label="Step problems" />
                  </fieldset>
                ) : null}

                <div className="grid gap-4 sm:grid-cols-3">
                  {mode === 'meeting' ? (
                    <Field id={`${id}-mt`} label="Meeting type">
                      <Select id={`${id}-mt`} value={def.meetingType ?? 'brainstorm'} onChange={(e) => patch({ meetingType: e.target.value as MeetingType })}>
                        {MEETING_TYPES.filter((t) => t !== 'technical_debate').map((t) => <option key={t} value={t}>{MEETING_TYPE_LABELS[t]}</option>)}
                      </Select>
                    </Field>
                  ) : null}
                  {mode === 'meeting' || mode === 'debate' ? (
                    <Field id={`${id}-rounds`} label="Rounds">
                      <Input id={`${id}-rounds`} type="number" min={1} max={5} value={def.limits.maxRounds ?? 2} onChange={(e) => patch({ limits: { ...def.limits, maxRounds: Number(e.target.value) || 1 } })} />
                    </Field>
                  ) : null}
                  <Field id={`${id}-max`} label="Message budget" hint="Messages and turns the run may cause.">
                    <Input id={`${id}-max`} type="number" min={1} max={500} value={def.limits.maxMessages} aria-describedby={`${id}-max-hint`}
                      onChange={(e) => patch({ limits: { ...def.limits, maxMessages: Number(e.target.value) || 0 } })} />
                  </Field>
                  <Field id={`${id}-time`} label="Time limit (minutes)">
                    <Input id={`${id}-time`} type="number" min={1} value={Math.round(def.limits.timeoutMs / 60_000)}
                      onChange={(e) => patch({ limits: { ...def.limits, timeoutMs: (Number(e.target.value) || 0) * 60_000 } })} />
                  </Field>
                  <Field id={`${id}-done`} label="Completes when">
                    <Select disabled={!!plan} id={`${id}-done`} value={def.completion} onChange={(e) => patch({ completion: e.target.value as WorkflowCompletion })}>
                      {MODE_COMPLETIONS[mode].map((c) => <option key={c} value={c}>{COMPLETION_LABEL[c]}</option>)}
                    </Select>
                  </Field>
                  {projects.length && mode !== 'meeting' && mode !== 'debate' ? (
                    <Field id={`${id}-prj`} label="Project">
                      <Select disabled={!!plan} id={`${id}-prj`} value={def.projectId ?? ''} onChange={(e) => patch({ projectId: e.target.value || undefined })}>
                        <option value="">No project</option>
                        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </Select>
                    </Field>
                  ) : null}
                </div>
                <Issues list={at('limits')} label="Limit problems" />
                {mode !== 'meeting' && mode !== 'debate' ? (
                  <Field id={`${id}-ac`} label="Acceptance criteria" hint="One per line; every task of the run carries them.">
                    <Textarea id={`${id}-ac`} className="min-h-16" defaultValue={(def.acceptanceCriteria ?? []).join('\n')} aria-describedby={`${id}-ac-hint`}
                      onChange={(e) => patch({ acceptanceCriteria: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean) })} />
                  </Field>
                ) : null}
              </>
            )}

            {staffing && <p className="text-small text-ink-2" role="status">{staffing}</p>}
            {parsedJson.error ? <p className="text-label text-danger">{parsedJson.error}</p> : null}
            <Issues list={mode === 'custom' ? issues : other} label="Definition problems" />
            {error ? <p role="alert" className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-small text-danger">{error}</p> : null}
            <div className="flex items-center justify-end gap-3 border-t border-line pt-5">
              {!name.trim() ? <span className="mr-auto text-small text-muted">Name the workflow.</span> : null}
              <Button type="submit" variant="primary" disabled={!ready || start.isPending}>{plan ? 'Preview plan' : start.isPending ? 'Starting…' : 'Start workflow'}</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
