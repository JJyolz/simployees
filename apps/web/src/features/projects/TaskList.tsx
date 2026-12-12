import { SimulatedBadge } from '../../components/SimulatedBadge';
import { useNames } from '../../lib/queries';
import type { TaskView } from '../../lib/types';
import { STATUS_LABEL } from './useProjects';

/** The project's tasks as a plain table. */
export function TaskList({ tasks }: { tasks: TaskView[] }) {
  const name = useNames();
  return (
    <table className="w-full border-collapse text-small" aria-label="Task list">
      <thead>
        <tr className="border-b border-line text-left text-label text-muted">
          <th className="py-2 pr-4 font-medium">Task</th><th className="py-2 pr-4 font-medium">Status</th>
          <th className="py-2 pr-4 font-medium">Assignee</th><th className="py-2 pr-4 font-medium">Reviewer</th><th className="py-2 font-medium">Priority</th>
        </tr>
      </thead>
      <tbody>
        {tasks.map((t) => (
          <tr key={t.id} className="border-b border-line last:border-b-0">
            <td className="py-2 pr-4 text-ink"><span className="inline-flex flex-wrap items-center gap-1.5"><a className="underline" href={'/deliverables?task=' + t.id}>{t.title}</a>{t.simulated ? <SimulatedBadge /> : null}</span></td>
            <td className="py-2 pr-4 text-ink-2">{STATUS_LABEL[t.status]}</td>
            <td className="py-2 pr-4 text-ink-2">{t.assigneeId ? name(t.assigneeId) : '—'}</td>
            <td className="py-2 pr-4 text-ink-2">{t.reviewerId ? name(t.reviewerId) : '—'}</td>
            <td className="py-2 text-ink-2">{t.priority}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
