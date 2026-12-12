import { TaskActions } from './TaskActions';
import { SimulatedBadge } from '../../components/SimulatedBadge';
import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useSearchParams } from 'react-router';
import { FileCheck2 } from 'lucide-react';
import { PageHeader } from '../../components/PageHeader';
import { Input, Select } from '../../components/ui/field';
import { api } from '../../lib/api';
import { useNames, useTasks } from '../../lib/queries';
import type { TaskDetailView, TaskView } from '../../lib/types';
import { STATUS_LABEL, useProjectList, useWorktrees } from './useProjects';

function MergeWarning({ task }: { task: TaskView }) {
  const projects = useProjectList();
  const code = projects.data?.some(p => p.id === task.projectId && p.kind === 'code');
  const trees = useWorktrees(task.projectId ?? '', !!code && !!task.assigneeId);
  const tree = trees.data?.find(w => w.employeeId === task.assigneeId);
  const merge = tree?.lastMerge;
  if (trees.isError) return <p>Could not check the branch merge.</p>;
  if (!code || !merge || merge.status === 'merged') return null;
  return <p className="break-words text-small text-danger">Last branch merge {merge.status === 'refused' ? 'refused' : 'had conflicts'} · {tree?.branch} · {merge.note}</p>;
}

export function Evidence({ id, compact = false }: { id: string; compact?: boolean }) {
  const name = useNames();
  const tasks = useTasks();
  const detail = useQuery({ queryKey: ['task', id], staleTime: 0, queryFn: () => api<TaskDetailView>('GET', '/api/tasks/' + id) });
  if (detail.isLoading) return <p role="status">Loading evidence…</p>;
  if (detail.isError) return <p role="alert">Unverified · Could not load evidence. <button className="underline" onClick={() => void detail.refetch()}>Retry</button></p>;
  if (!detail.data) return null;
  const { task, verification: v, history, dependsOn, evidence } = detail.data;
  const verified = !detail.isFetching && v?.status === 'verified';
  const last = history?.at(-1);
  const blocked = tasks.data?.filter(t => dependsOn?.includes(t.id) && t.status !== 'completed') ?? [];
  return <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
    <div className="space-y-1 break-words rounded-md border border-line bg-bg-sunken p-3 text-small">
      <p className="flex flex-wrap items-center gap-2 font-medium">
        {task?.simulated && <SimulatedBadge />}
        <span className={verified ? 'text-action' : 'text-ink'}>{detail.isFetching ? 'Checking…' : verified ? 'Verified' : v?.status === 'failed' ? 'Verification failed' : 'Unverified'}</span>
        <span className="text-muted">· {evidence.length} submitted</span>
      </p>
      {!v && <p className="text-ink-2">No server verification supplied.</p>}
      {!!v?.requiredEvidence?.length && <p>Required · {v.requiredEvidence.join(', ').replaceAll('_', ' ')}</p>}
      {v?.reasons?.map((r,i) => <p key={i}>{r}</p>)}
      {v?.commitSha && <p className="break-all font-mono text-label">Commit {v.commitSha}</p>}
      {v?.testRunId && <p className="break-all font-mono text-label">{verified ? 'Passing run' : 'Test run'} {v.testRunId}</p>}
      {task?.projectId && <MergeWarning task={task} />}
      <button className="text-label underline" disabled={detail.isFetching} onClick={() => void detail.refetch()}>Refresh checks</button>
    </div>
    {last?.note && ['failed', 'blocked'].includes(last.toStatus) && <p className="break-words text-small">Latest update · {last.note}</p>}
    {task && !compact && <div className="space-y-2 break-words text-small">
      <p>Owner · {task.assigneeId ? name(task.assigneeId) : 'Unassigned'} · Reviewer · {task.reviewerId ? name(task.reviewerId) : 'CEO'}</p>
      {blocked.map(t => <Link key={t.id} className="block text-action underline" to={'/deliverables?task=' + t.id}>Waiting on {t.title} · {t.assigneeId ? name(t.assigneeId) : 'Unassigned'} · Review evidence</Link>)}
      {!!task.acceptanceCriteria?.length && <><strong>Acceptance criteria</strong>
        <ul className="list-disc pl-5">{task.acceptanceCriteria.map((x,i) => <li key={i}>{x}</li>)}</ul></>}
      {history && last && <details><summary className="cursor-pointer">Task history · {new Date(last.ts).toLocaleString()}</summary>
        {history.slice().reverse().map(h => <p key={h.id} className="py-1 text-label">{new Date(h.ts).toLocaleString()} · {name(h.actor)} · {STATUS_LABEL[h.toStatus]} · {h.note}</p>)}</details>}
    </div>}
    <details open={!compact} className="space-y-2">
    <summary className="cursor-pointer text-small font-medium">Review evidence</summary>
    {!evidence.length && <p className="text-small text-muted">No evidence has been submitted for this task.</p>}
    {evidence.map(e => <article key={e.id} className="space-y-2 rounded-md border border-line bg-bg-sunken p-4">
      <p className="flex flex-wrap items-center gap-2 text-label text-muted"><FileCheck2 className="size-4 text-action" />
        {e.kind.replaceAll('_', ' ')} · {new Date(e.createdAt).toLocaleString()}</p>
      <p className="whitespace-pre-wrap break-words text-small">{e.summary}</p>
      {['path', 'text', 'content', 'output', 'diff', 'exitCode'].map(k => {
        const v = e.data?.[k];
        return (typeof v === 'string' || typeof v === 'number') && v !== e.summary
          ? <pre key={k} className="max-h-72 overflow-auto whitespace-pre-wrap break-all text-label text-ink-2">{k === 'exitCode' ? 'Exit code ' : ''}{v}</pre> : null;
      })}
    </article>)}
    </details>
    {task && !compact && <TaskActions key={[id,task.status,task.assigneeId,task.reviewerId].join(':')} task={task} />}
  </div>;
}

const ready = (t: TaskView) => ['completed', 'awaiting_approval', 'in_review'].includes(t.status);

export function Deliverables() {
  const tasks = useTasks();
  const projects = useProjectList();
  const name = useNames();
  const [params, setParams] = useSearchParams();
  // Keep search text out of URLs. An incoming task link starts its own unfiltered review.
  const selected = params.get('task');
  const filters = useLocation().state?.deliverables;
  const query: string = filters?.query ?? '';
  const project: string = filters?.project ?? '';
  const filter: string = filters?.filter ?? (selected ? 'all' : 'ready');
  const change = (patch: { query?: string; project?: string; filter?: string }, task?: string) =>
    setParams(task ? { task } : {}, { replace: true, state: { deliverables: { query, project, filter, ...patch } } });
  const rows = (tasks.data ?? []).filter(t => (!project || t.projectId === project) &&
    (filter === 'all' || (filter === 'ready' ? ready(t) : filter === t.status)) &&
    (t.title + ' ' + name(t.assigneeId)).toLowerCase().includes(query.toLowerCase().trim()))
    .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
  const item = selected ? rows.find(t => t.id === selected) : rows[0];
  const preview = useRef<HTMLElement>(null);
  useEffect(() => {
    if (selected && item && window.innerWidth < 1024) {
      preview.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [selected, item?.id]);
  return <div className="mx-auto max-w-[1400px] p-5 lg:p-9">
    <PageHeader title="Deliverables" lead="Find a task and review its submitted files, notes and test results." />
    <div className="mb-5 grid gap-3 md:grid-cols-3">
      <Input aria-label="Find a deliverable" placeholder="Search tasks or people" value={query} onChange={e => change({ query: e.target.value })} />
      <Select aria-label="Filter by project" value={project} onChange={e => change({ project: e.target.value })}>
        <option value="">All projects</option>
        {projects.data?.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </Select>
      <Select aria-label="Filter by status" value={filter} onChange={e => change({ filter: e.target.value })}>
        <option value="ready">In review or completed</option>
        <option value="all">All tasks</option>
        {Object.entries(STATUS_LABEL).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
      </Select>
    </div>
    {tasks.isError ? <p role="alert">Could not load tasks.</p> : tasks.isLoading ? <p>Loading tasks…</p> : !item ?
      <p className="text-small text-muted">{selected ? 'This task is unavailable in this view.' : 'No matching tasks.'} <button className="underline" onClick={() => change({ project: '', query: '', filter: 'all' })}>Show all tasks</button></p> :
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(260px,34%)_minmax(0,1fr)]">
        <div className="min-w-0 max-h-60 overflow-auto rounded-lg border border-line bg-surface p-2 lg:max-h-[60vh]">
          {rows.map(t => <button key={t.id} aria-pressed={item.id === t.id} onClick={() => change({}, t.id)}
            className="block w-full rounded-md border-l-2 border-transparent p-3 text-left hover:bg-surface-2 aria-pressed:border-action aria-pressed:bg-surface-2">
            <span className="block truncate text-small font-medium">{t.title}</span>
            <span className="text-label text-muted">{STATUS_LABEL[t.status]} · {t.assigneeId ? name(t.assigneeId) : 'Unassigned'}</span>
          </button>)}
        </div>
        <section ref={preview} aria-label="Task preview" className="min-w-0 space-y-4 rounded-lg border border-line bg-surface p-5">
          <div className="flex flex-wrap justify-between gap-2 text-small text-ink-2">
            {STATUS_LABEL[item.status]}
            {item.projectId && <Link className="underline" to={'/projects/' + item.projectId}>{projects.data?.find(p => p.id === item.projectId)?.name ?? 'Open project'}</Link>}
          </div>
          <h2 className="break-words text-h2">{item.title}</h2>
          <p className="whitespace-pre-wrap break-words text-small text-ink-2">{item.description}</p>
          <h3 className="border-t border-line pt-4 text-h3">Submitted evidence</h3>
          <Evidence key={item.id} id={item.id} />
        </section>
      </div>}
  </div>;
}
