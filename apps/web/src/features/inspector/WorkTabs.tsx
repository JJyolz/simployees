import { describe, readable } from '../activity/describe';
import { useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { TaskStatus } from '@simployees/shared';
import { api } from '../../lib/api';
import { keys, useInbox, useNames, useTasks } from '../../lib/queries';
import type { EmployeeView, SessionDetail, SessionView, TaskDetailView } from '../../lib/types';
import { Chip } from '../../components/ui/chip';
import { Empty, time } from './ui';
import { SESSION_LABEL } from '../employees/session';

const TASK_LABEL: Record<TaskStatus, string> = {
  backlog: 'Backlog', assigned: 'Assigned', in_progress: 'In progress', waiting: 'Waiting', blocked: 'Blocked', in_review: 'In review',
  awaiting_approval: 'Awaiting approval', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled',
};
const tone = (s: TaskStatus) => (s === 'completed' ? 'good' : s === 'failed' || s === 'blocked' ? 'bad' : 'neutral');

export function useEmployeeTasks(employeeId: string) {
  return (useTasks().data ?? []).filter((t) => t.assigneeId === employeeId);
}

export function TasksTab({ employee }: { employee: EmployeeView }) {
  const tasks = useEmployeeTasks(employee.id);
  if (!tasks.length) return <Empty>No tasks assigned yet.</Empty>;
  return (
    <ul aria-label="Tasks" className="flex flex-col gap-2">
      {tasks.map((t) => (
        <li key={t.id} className="flex items-center justify-between gap-3 rounded-sm bg-bg-sunken px-3 py-2.5">
          <span className="min-w-0 truncate text-small text-ink">{t.title}</span>
          <Chip tone={tone(t.status)}>{TASK_LABEL[t.status]}</Chip>
        </li>
      ))}
    </ul>
  );
}

export function InboxTab({ employee }: { employee: EmployeeView }) {
  const name = useNames();
  const inbox = useInbox(employee.id).data ?? [];
  if (!inbox.length) return <Empty>Inbox is empty.</Empty>;
  return (
    <ul aria-label="Inbox" className="flex flex-col gap-2">
      {inbox.map((m) => (
        <li key={m.id} className="flex flex-col gap-0.5 rounded-sm bg-bg-sunken px-3 py-2.5">
          <span className="flex items-baseline gap-2 text-label font-medium text-ink-2">
            From {name(m.senderId)}
            {m.deliveryStatus === 'queued' ? <span className="font-normal text-muted">waiting</span> : m.deliveryStatus === 'cancelled' ? <span className="font-normal text-muted">cancelled by Stop</span> : null}
            <time dateTime={m.createdAt} className="ml-auto font-mono font-normal text-muted">{time(m.createdAt)}</time>
          </span>
          <span className="whitespace-pre-wrap break-words text-small text-ink">{m.body}</span>
        </li>
      ))}
    </ul>
  );
}

/** What the employee's tasks recorded as changed files (task evidence of kind file_change). */
export function FilesTab({ employee }: { employee: EmployeeView }) {
  const tasks = useEmployeeTasks(employee.id).slice(0, 30);
  const details = useQueries({ queries: tasks.map((t) => ({ queryKey: ['task', t.id], queryFn: () => api<TaskDetailView>('GET', `/api/tasks/${t.id}`) })) });
  if (!tasks.length) return <Empty>No tasks yet, so no file changes.</Empty>;
  if (details.some((d) => d.isLoading)) return <Empty>Loading…</Empty>;
  const rows = details.flatMap((d) => (d.data?.evidence ?? []).filter((e) => e.kind === 'file_change').map((e) => ({ e, task: d.data!.task })));
  if (!rows.length) return <Empty>No file changes recorded. They appear here when this employee reports a task done with file evidence.</Empty>;
  return (
    <ul aria-label="File changes" className="flex flex-col gap-2">
      {rows.map(({ e, task }) => (
        <li key={e.id} className="flex flex-col gap-0.5 rounded-sm bg-bg-sunken px-3 py-2.5">
          <span className="text-small text-ink">{e.summary}</span>
          {typeof e.data.path === 'string' ? <span className="break-all font-mono text-label text-ink-2">{e.data.path}</span> : null}
          <span className="text-label text-muted">Task: {task.title} · {time(e.createdAt)}</span>
        </li>
      ))}
    </ul>
  );
}

const ROLE: Record<string, string> = { system: 'Instructions', user: 'Prompt', assistant: 'Agent', tool: 'Tool result' };

/** Sessions, newest first; open one to read its whole conversation. */
export function HistoryTab({ employee }: { employee: EmployeeView }) {
  const sessions = useQuery({ queryKey: keys.sessions(employee.id), queryFn: () => api<SessionView[]>('GET', `/api/employees/${employee.id}/sessions`) });
  const [picked, setPicked] = useState<string>();
  const list = sessions.data ?? [];
  const current = picked ?? list[0]?.id;
  const detail = useQuery({ queryKey: ['session', current], enabled: !!current, queryFn: () => api<SessionDetail>('GET', `/api/sessions/${current}`) });
  if (!list.length) return <Empty>No sessions yet. One starts when this employee first gets work.</Empty>;
  return (
    <div className="flex flex-col gap-5">
      <ul aria-label="Sessions" className="flex flex-col gap-1.5">
        {list.map((s) => (
          <li key={s.id}>
            <button type="button" aria-pressed={s.id === current} onClick={() => setPicked(s.id)}
              className={`btn flex w-full items-center justify-between gap-3 rounded-sm border px-3 py-2 text-left text-small ${s.id === current ? 'border-line-strong bg-surface-2 text-ink' : 'border-transparent bg-bg-sunken text-ink-2 hover:text-ink'}`}>
              <span>{time(s.startedAt)}</span>
              <span className="text-label text-muted">{SESSION_LABEL[s.status]}{s.endedAt ? ' · ended' : ''}</span>
            </button>
          </li>
        ))}
      </ul>
      {detail.isLoading ? <Empty>Loading the conversation…</Empty> : detail.isError ? <p role="alert" className="text-small text-danger">Could not load this session.</p>
        : !detail.data?.history.length ? <Empty>This session has no conversation yet.</Empty> : (
          <ol aria-label="Conversation" className="flex flex-col">
            {detail.data.history.map((m, i) => (
              <li key={i} className="flex flex-col gap-1 border-b border-line py-3 first:pt-0 last:border-b-0">
                <span className="text-label font-medium text-ink-2">{ROLE[m.role]}{m.name ? ` · ${m.name}` : ''}</span>
                {m.role === 'system'
                  ? <details><summary className="cursor-pointer text-small text-muted">Show the instructions this session started with</summary>
                      <p className="mt-2 whitespace-pre-wrap break-words text-small text-ink-2">{m.content}</p></details>
                  : m.content ? <p className={`whitespace-pre-wrap break-words text-small ${m.role === 'tool' ? 'font-mono text-label text-ink-2' : 'text-ink'}`}>{m.content}</p> : null}
                {m.toolCalls?.map((c) => <p key={c.id} className="break-all font-mono text-label text-ink-2">{c.name} · {readable(describe(c.args))}</p>)}
              </li>
            ))}
          </ol>
        )}
    </div>
  );
}
