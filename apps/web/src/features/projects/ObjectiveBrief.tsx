import { WorkflowDefinitionSchema } from '@simployees/shared';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { CreateWorkflowDialog, type ObjectivePlan } from '../workflows/CreateWorkflowDialog';
import { template } from '../workflows/template';
import { useContext, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Field, Input, Select, Textarea } from '../../components/ui/field';
import { toast } from '../../components/ui/toast';
import { api } from '../../lib/api';
import { ServerContracts } from '../../lib/contracts';
import { useEmployees, useTasks } from '../../lib/queries';
import type { TaskView } from '../../lib/types';
import { useMode } from '../demo/mode';
import { useProjectList, useProjectMutation } from './useProjects';

function TeamDraft({ plan, back, close }: { plan: ObjectivePlan; back: () => void; close: () => void }) {
  const navigate = useNavigate();
  return <CreateWorkflowDialog open plan={plan} onOpenChange={open => { if (!open) back(); }}
    onStarted={run => { close(); navigate('/workflows/' + run.id); }} />;
}

const engineering = ['file_change', 'test_result'];
const toggle = (list: string[], id: string) => list.includes(id) ? list.filter(x => x !== id) : [...list, id];

export function ObjectiveBrief({ initial = '', projectId, close }: { initial?: string; projectId?: string; close: () => void }) {
  const projects = useProjectList();
  const employees = useEmployees();
  const tasks = useTasks();
  const demo = useMode(s => s.mode === 'demo');
  const contract = useContext(ServerContracts);
  const [project, select] = useState(projectId ?? '');
  const [title, setTitle] = useState(initial);
  const [description, describe] = useState('');
  const [owner, assign] = useState('');
  const [reviewer, review] = useState('');
  const [criteria, setCriteria] = useState('');
  const [deps, depend] = useState<string[]>([]);
  const [proof, requireProof] = useState<string[]>([]);
  const [mode, setMode] = useState<'task' | 'planner' | 'team' | 'pipeline' | 'engineering'>('task');
  const [manager, setManager] = useState('');
  const [plan, editPlan] = useState<ObjectivePlan>();
  const [preview, show] = useState(false);
  const active = projects.data?.filter(p => p.status === 'active') ?? [];
  const chosen = active.find(p => p.id === project);
  const code = chosen?.kind === 'code' && !!chosen.repoPath;
  const people = employees.data?.filter(e => e.status === 'active' && ((!project && mode !== 'task') || chosen?.members.some(m => m.employeeId === e.id))) ?? [];
  const steps = tasks.data?.filter(t => t.projectId === project && t.status !== 'cancelled') ?? [];
  const assignee = people.find(e => e.id === owner);
  const checker = people.find(e => e.id === reviewer);
  const checks = criteria.split('\n').map(x => x.trim()).filter(Boolean);
  const valid = title.trim() && title.length <= 200 && chosen && (code || !proof.includes('file_change')) && assignee && (!reviewer || checker) &&
    checks.length && checks.length <= 30 && checks.every(x => x.length <= 500) && deps.length <= 30 && deps.every(id => steps.some(t => t.id === id));
  const dispatch = useProjectMutation(() => api<TaskView>('POST', '/api/tasks', {
    title: title.trim(), description: description.trim(), projectId: project, assigneeId: owner, reviewerId: reviewer || undefined,
    requiresApproval: true, acceptanceCriteria: checks, dependsOn: deps,
    ...(contract.requiredEvidence && proof.length ? { requiredEvidence: proof } : {}),
  }), t => {
    toast({ tone: 'ok', title: 'Task created', detail: t.title + ' · ' + assignee?.name });
    close();
  });
  const objective = [title.trim(), description.trim()].filter(Boolean).join('\n\n');
  const proposal = useMutation({
    mutationFn: async () => {
      const result = await api<ObjectivePlan>('POST', '/api/objectives/plan', { objective, projectId: project, managerId: manager });
      const parsed = WorkflowDefinitionSchema.safeParse(result.definition);
      if (!parsed.success || parsed.data.mode !== 'pipeline' || parsed.data.projectId !== project ||
          parsed.data.roles.some(r => !people.some(e => e.id === r.employeeId)) ||
          parsed.data.roles.find(r => r.key === 'spec')?.employeeId !== manager ||
          parsed.data.roles.find(r => r.key === 'impl')?.employeeId === parsed.data.roles.find(r => r.key === 'review')?.employeeId ||
          !Array.isArray(result.warnings) || typeof result.name !== 'string') {
        throw new Error('The proposed plan does not match this team or project. Review the roster and try again.');
      }
      return { ...result, definition: { ...parsed.data, acceptanceCriteria: [...new Set([...parsed.data.acceptanceCriteria, ...checks])] } };
    },
    onSuccess: editPlan,
  });
  function configure() {
    if (mode === 'planner') { if (contract.objectivePlan && !demo) proposal.mutate(); return; }
    if (mode === 'task') return;
    const ids = people.map(e => e.id);
    const definition = template(mode, ids);
    if (mode === 'team') {
      definition.completion = 'ceo_approves';
      const manager = people.find(e => people.some(member => member.managerId === e.id));
      if (manager) {
        definition.roles[0]!.employeeId = manager.id;
        definition.roles[1]!.employeeId = people.find(e => e.managerId === manager.id)!.id;
      }
    }
    editPlan({ name: title.trim().slice(0, 120), definition: { ...definition, projectId: project || undefined, objective, acceptanceCriteria: checks } });
  }
  if (plan) return <TeamDraft plan={plan} back={() => editPlan(undefined)} close={close} />;
  return <Dialog open onOpenChange={open => { if (!open && !dispatch.isPending && !proposal.isPending) close(); }}>
    <DialogContent size="lg" title={preview ? 'Review before dispatch' : 'Plan objective'}
      description={(demo ? 'Demo company · ' : '') + (mode === 'planner' ? 'Chief of Staff · Rules-based proposal · No work starts until dispatch.' : 'Chief of Staff · Manual draft · Review before dispatch.')}>
      {!preview ? <fieldset disabled={proposal.isPending} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <div className="flex flex-wrap gap-1 rounded-md border border-line bg-bg-sunken p-1 sm:col-span-2" role="group" aria-label="Delegation">
          {([['task','Single task'],['planner','Draft for me'],['team','Manager-led'],['pipeline','Step by step'],['engineering','Engineering review']] as const).filter(([key]) => key !== 'planner' || (contract.objectivePlan && !demo)).map(([key,label]) =>
            <button key={key} className="flex-1 whitespace-nowrap rounded-sm px-3 py-2 text-small text-ink-2 hover:bg-surface aria-pressed:bg-surface-2 aria-pressed:text-action"
              aria-pressed={mode === key} onClick={() => { proposal.reset(); setMode(key); }}>{label}</button>)}
        </div>
        <Field id="brief-project" label="Project">
          <Select id="brief-project" value={project} disabled={!!projectId} onChange={e => { select(e.target.value); setManager(''); assign(''); review(''); depend([]); requireProof([]); }}>
            <option value="">{mode === 'team' || mode === 'pipeline' ? 'Company-wide' : 'Choose a project'}</option>{active.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field id="brief-title" label="Objective" error={title.length > 200 ? 'Use up to 200 characters.' : undefined}>
          <Input id="brief-title" value={title} onChange={e => setTitle(e.target.value)} maxLength={200} placeholder="What should change?" />
        </Field>
        {mode === 'task' && <><Field id="brief-owner" label="Proposed owner" hint={chosen && !people.length && 'Add an active member in Team first.'}>
          <Select id="brief-owner" value={owner} onChange={e => { assign(e.target.value); if (reviewer === e.target.value) review(''); }}>
            <option value="">Choose a member</option>{people.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
          </Select>
        </Field>
        <Field id="brief-review" label="Reviewer">
          <Select id="brief-review" value={reviewer} onChange={e => review(e.target.value)}>
            <option value="">CEO only</option>{people.filter(e => e.id !== owner).map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
          </Select>
        </Field>
        </>}
        {mode === 'planner' && <div className="sm:col-span-2">
          <Field id="brief-manager" label="Planning manager" hint="The server proposes a specification, implementation and independent review using this manager’s team.">
            <Select id="brief-manager" value={manager} onChange={e => setManager(e.target.value)}>
              <option value="">Choose an active member</option>
              {people.map(e => <option key={e.id} value={e.id}>{e.name} · {e.title || e.role}</option>)}
            </Select>
          </Field>
        </div>}
        <Field id="brief-details" label="Brief" hint="Optional context and constraints">
          <Textarea id="brief-details" value={description} maxLength={8000} onChange={e => describe(e.target.value)} />
        </Field>
        <Field id="brief-checks" label="Acceptance criteria" hint={mode === 'task' ? 'One per line, up to 30 checks of 500 characters each' : 'One per line, up to 20 checks of 500 characters each'}
          error={checks.length > (mode === 'task' ? 30 : 20) || checks.some(x => x.length > 500) ? 'Shorten the list or split long checks.' : undefined}>
          <Textarea id="brief-checks" value={criteria} onChange={e => setCriteria(e.target.value)} placeholder="What will you check before approval?" />
        </Field>
        {mode !== 'task' ? <div className="space-y-2 rounded-md border border-line bg-bg-sunken p-4 text-small sm:col-span-2">
          <p>{mode === 'planner' ? 'Draft only. This uses project membership and reporting lines. No AI call or task creation.'
            : mode === 'team' ? 'Choose a manager and team. After dispatch the manager creates tasks and delegates work. You approve the result.'
            : mode === 'engineering' ? 'Plan → implement → test → independent review. The implementer and reviewer must be different people.'
            : 'Edit the steps, owners, evidence and dependencies before anyone starts.'}</p>
          <p className="text-ink-2">{people.length} active {project ? 'project members' : 'employees'} · {project ? chosen?.name : mode === 'planner' || mode === 'engineering' ? 'No project selected' : 'Company-wide objective'}</p>
          {(mode === 'engineering' || mode === 'planner') && !code && <p role="alert">Choose a project with a connected repository.</p>}
          {people.length < (mode === 'pipeline' ? 1 : 2) && <p role="alert">{project ? 'Add active members in Project → Team.' : 'Hire or activate employees first.'}</p>}
          {objective.length > 4000 && <p role="alert">Shorten the objective and brief to 4,000 characters combined.</p>}
          {(deps.length > 0 || proof.length > 0 || (owner && mode !== 'planner') || reviewer) && <p>Single-task assignments, evidence and dependencies stay in that draft. Set them separately for this plan.</p>}
        </div> : <><fieldset className="min-w-0 text-small"><legend className="mb-2 text-label text-ink-2">Dependencies</legend>
          <div className="max-h-28 space-y-2 overflow-auto">
            {!steps.length && <p className="text-muted">{tasks.isError ? 'Tasks unavailable' : 'No available steps'}</p>}
            {steps.map(t => <label key={t.id} className="block break-words"><input type="checkbox" checked={deps.includes(t.id)}
              disabled={deps.length >= 30 && !deps.includes(t.id)} onChange={() => depend(toggle(deps, t.id))} /> {t.title} · {employees.data?.find(e => e.id === t.assigneeId)?.name ?? 'Unassigned'}</label>)}
          </div>
        </fieldset>
        <fieldset className="text-small"><legend className="mb-2 text-label text-ink-2">Required evidence</legend>
          {contract.requiredEvidence ? <div className="space-y-2">
            {code ? <label className="block"><input type="checkbox" checked={proof.includes('file_change')}
              onChange={e => requireProof(e.target.checked ? [...engineering, ...proof] : proof.filter(k => !engineering.includes(k)))} /> Commit and passing test run</label>
              : <p className="text-muted">Only connected code projects support independent verification.</p>}
            <label className="block"><input type="checkbox" checked={proof.includes('artifact')} onChange={() => requireProof(toggle(proof, 'artifact'))} /> Artifact</label>
          </div> :
            <p className="text-muted">Enforcement unavailable on this connection. Describe evidence in the acceptance criteria for manual review.</p>}
        </fieldset></>}
      </fieldset> : <div className="space-y-3 break-words rounded-md border border-line bg-bg-sunken p-4 text-small">
        <p className="text-label text-action">{chosen?.name}</p>
        <h3 className="text-h2">{title}</h3><p className="whitespace-pre-wrap text-ink-2">{description}</p>
        <dl className="grid grid-cols-2 gap-3 border-y border-line py-3">
          <div><dt className="text-label text-muted">Owner</dt><dd>{assignee?.name}</dd></div>
          <div><dt className="text-label text-muted">Reviewer</dt><dd>{checker?.name ?? 'CEO'}</dd></div>
          <div className="col-span-2"><dt className="text-label text-muted">Dependencies</dt>
            <dd>{steps.filter(t => deps.includes(t.id)).map(t => t.title + ' · ' + (employees.data?.find(e => e.id === t.assigneeId)?.name ?? 'Unassigned')).join(', ') || 'None'}</dd></div>
        </dl>
        <strong className="block">Acceptance criteria</strong>
        <ol className="list-decimal pl-5">{checks.map((x,i) => <li key={i}>{x}</li>)}</ol>
        <p>Required evidence · {proof.join(', ').replaceAll('_',' ') || 'No enforced checks requested'}</p>
        <p className="border-t border-line pt-3 text-ink-2">Dispatch can wake a stopped employee. Unfinished dependencies hold the task.</p>
        {!valid && <p role="alert">The project or team changed. Edit the draft to review it.</p>}
        {dispatch.error && <p role="alert">{dispatch.error.message}</p>}
      </div>}
      {mode === 'planner' && proposal.error && <p className="mt-3 text-small text-danger" role="alert">{proposal.error.message}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button disabled={dispatch.isPending || proposal.isPending} onClick={() => preview ? show(false) : close()}>{preview ? 'Edit draft' : 'Discard'}</Button>
        {mode !== 'task' ? <Button variant="primary" disabled={proposal.isPending || (mode === 'planner' && !people.some(e => e.id === manager)) || !title.trim() || objective.length > 4000 || ((mode === 'engineering' || mode === 'planner') && !code) ||
          people.length < (mode === 'pipeline' ? 1 : 2) || checks.length > 20 || checks.some(c => c.length > 500)} onClick={configure}>{mode === 'planner' ? 'Draft plan' : 'Set up plan'}</Button>
          : preview ? <Button variant="primary" disabled={!valid || dispatch.isPending} onClick={e => { if (e.detail < 2) dispatch.mutate(); }}>Dispatch task</Button>
          : <Button variant="primary" disabled={!valid} onClick={() => show(true)}>Preview task</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}
