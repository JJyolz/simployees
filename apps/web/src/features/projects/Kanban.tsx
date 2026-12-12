import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Evidence } from './Deliverables';
import { SimulatedBadge } from '../../components/SimulatedBadge';
import { useState, type DragEvent } from 'react';
import { TASK_STATUSES, type TaskStatus } from '@simployees/shared';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useNames } from '../../lib/queries';
import type { TaskView } from '../../lib/types';
import { type Dependency, moveTask, STATUS_LABEL, useProjectMutation } from './useProjects';

/**
 * One column per status. Dragging a card (or choosing in its "Move" menu) asks the server to move it; the
 * server's transition rules decide, and an illegal move shows the server's reason here.
 */
export function Kanban({ tasks, deps = [] }: { tasks: TaskView[]; deps?: Dependency[] }) {
  const name = useNames();
  const [selected, select] = useState('');
  const [filter, setFilter] = useState('');
  const [dragging, setDragging] = useState(false);
  const [occupied, setOccupied] = useState(true);
  const byId = new Map(tasks.map(t => [t.id, t]));
  const current = byId.get(selected);
  const waiting = new Map<string, string[]>();
  for (const d of deps) {
    const parent = byId.get(d.dependsOnId);
    if (parent?.status !== 'completed') waiting.set(d.taskId, [...(waiting.get(d.taskId) ?? []), d.dependsOnId]);
  }
  const visible = tasks.filter(t => (t.title + ' ' + (t.assigneeId ? name(t.assigneeId) : 'Unassigned')).toLowerCase().includes(filter.trim().toLowerCase()));
  const [over, setOver] = useState<TaskStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const move = useProjectMutation(({ id, status }: { id: string; status: TaskStatus }) => moveTask(id, status), () => setProblem(null));
  const request = (t: TaskView, status: TaskStatus) => {
    if (status === t.status) return;
    move.mutate({ id: t.id, status }, {
      onError: (e) => setProblem(`"${t.title}" cannot move to ${STATUS_LABEL[status]}: ${e instanceof ApiError ? e.message : String(e)}`),
    });
  };
  const drop = (status: TaskStatus) => (e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    const t = tasks.find((x) => x.id === e.dataTransfer.getData('text/plain'));
    if (t) request(t, status);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-4 text-small">
        <input type="search" aria-label="Filter the board" placeholder="Find a task or assignee" className="h-9 w-64 rounded-md border border-line-strong bg-surface px-3" value={filter} onChange={e => setFilter(e.target.value)} />
        <label className="flex items-center gap-2"><input type="checkbox" checked={!occupied} onChange={e => setOccupied(!e.target.checked)} />Show empty columns</label>
      </div>
      {!visible.length && <p className="text-small text-muted">No matching tasks.</p>}
      {problem ? <p role="alert" className="rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-danger">{problem}</p> : null}
      {current && <Dialog open onOpenChange={open => { if (!open) select(''); }}>
        <DialogContent size="lg" title={current.title} description={STATUS_LABEL[current.status]}>
          <p className="mb-3 whitespace-pre-wrap break-words text-small">{current.description}</p>
          <Evidence id={current.id} />
        </DialogContent>
      </Dialog>}
      <div className="flex gap-3 overflow-x-auto pb-2" aria-label="Task board">
        {TASK_STATUSES.map((status) => {
          const col = visible.filter((t) => t.status === status);
          if (!col.length && occupied && !dragging) return null;
          return (
            <section key={status} aria-label={STATUS_LABEL[status]} onDragOver={(e) => { e.preventDefault(); setOver(status); }}
              onDragLeave={() => setOver((s) => (s === status ? null : s))} onDrop={drop(status)}
              className={cn('flex min-w-[194px] flex-1 flex-col gap-2 rounded-md border bg-surface p-2 transition-colors duration-150',
                over === status ? 'border-action' : 'border-line')}>
              <h3 className="flex items-center justify-between px-1 text-label font-medium text-ink-2">
                {STATUS_LABEL[status]}<span className="tabular-nums text-muted">{col.length}</span>
              </h3>
              <ul className="flex min-h-16 flex-col gap-2">
                {col.map((t) => (
                  <li key={t.id} draggable onDragStart={(e) => { setDragging(true); e.dataTransfer.setData('text/plain', t.id); }} onDragEnd={() => { setDragging(false); setOver(null); }}
                    className="flex break-words cursor-grab flex-col gap-1.5 rounded-sm border border-line-strong bg-bg-sunken px-3 py-2 active:cursor-grabbing">
                    <span className="flex flex-wrap items-center gap-1.5 text-small font-medium text-ink">{t.title}{t.simulated ? <SimulatedBadge /> : null}</span>
                    <span className="text-label text-muted">{t.assigneeId ? name(t.assigneeId) : 'Unassigned'}</span>
                    <div className="flex items-center justify-between text-label text-ink-2">
                      <span className="capitalize">{t.priority} priority</span>
                      {t.requiresApproval && <span>Review required</span>}
                    </div>
                    {waiting.get(t.id)?.map(id => {
                      const step = byId.get(id);
                      return <a key={id} href={'/deliverables?task=' + id} className="rounded-sm bg-surface-2 p-2 text-label text-ink-2">
                        <span className="block">Waiting on {step?.title ?? 'Another task'}</span>
                        {step?.assigneeId ? name(step.assigneeId) : 'Unassigned'} · <span className="underline">Review evidence</span>
                      </a>;
                    })}
                    <button className="text-left text-label text-action underline" onClick={() => select(t.id)}>Details &amp; evidence</button>
                    <label className="sr-only" htmlFor={`move-${t.id}`}>Move {t.title}</label>
                    <select id={`move-${t.id}`} value={t.status} onChange={(e) => request(t, e.target.value as TaskStatus)}
                      className="h-7 rounded-sm border border-line bg-surface px-1 text-label text-ink-2">
                      {TASK_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                    </select>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
