import { useId, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import { useEmployees, useNames } from '../../lib/queries';
import { Button } from '../../components/ui/button';
import { Field, Input } from '../../components/ui/field';
import { Panel } from '../../components/ui/panel';
import { toast } from '../../components/ui/toast';
import { useProjectMutation, useTeams, type ProjectView, type TeamView } from './useProjects';

const errText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));

/** Checkboxes for picking employees. */
function Picker({ label, chosen, onChange }: { label: string; chosen: string[]; onChange: (ids: string[]) => void }) {
  const employees = (useEmployees().data ?? []).filter((e) => e.status !== 'archived');
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-label font-medium text-ink-2">{label}</legend>
      <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 sm:grid-cols-3">
        {employees.map((e) => (
          <label key={e.id} className="flex items-center gap-2 text-small text-ink">
            <input type="checkbox" checked={chosen.includes(e.id)} className="size-4 accent-[var(--action)]"
              onChange={(ev) => onChange(ev.target.checked ? [...chosen, e.id] : chosen.filter((x) => x !== e.id))} />
            {e.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Members({ project }: { project: ProjectView }) {
  const [chosen, setChosen] = useState(project.members.map((m) => m.employeeId));
  const save = useProjectMutation(() => api('PATCH', `/api/projects/${project.id}`, {
    members: chosen.map((employeeId) => ({ employeeId, role: project.members.find((m) => m.employeeId === employeeId)?.role ?? 'member' })),
  }), () => toast({ tone: 'ok', title: 'Members saved' }));
  const same = chosen.length === project.members.length && chosen.every((id) => project.members.some((m) => m.employeeId === id));
  return (
    <Panel title="Members" actions={<Button size="sm" variant="primary" disabled={same || save.isPending || project.status !== 'active'}
      onClick={() => save.mutate(undefined, { onError: (e) => toast({ tone: 'error', title: 'Not saved', detail: errText(e) }) })}>Save members</Button>}>
      <Picker label="Who works on this project" chosen={chosen} onChange={setChosen} />
    </Panel>
  );
}

function Teams({ project }: { project: ProjectView }) {
  const id = useId();
  const name = useNames();
  const teams = (useTeams().data ?? []).filter((t: TeamView) => t.projectId === project.id);
  const [teamName, setTeamName] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const create = useProjectMutation(() => api<TeamView>('POST', '/api/teams', { name: teamName.trim(), memberIds: members, projectId: project.id }), (t) => {
    toast({ tone: 'ok', title: `Team ${t.name} created`, detail: 'Its members share a group channel and joined the project.' });
    setTeamName(''); setMembers([]); setError(null);
  });
  const archive = useProjectMutation((teamId: string) => api('POST', `/api/teams/${teamId}/archive`));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (teamName.trim() && members.length) create.mutate(undefined, { onError: (x) => setError(errText(x)) });
  };
  return (
    <Panel title="Temporary teams">
      {teams.length ? (
        <ul aria-label="Teams" className="mb-5 flex flex-col">
          {teams.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-4 border-b border-line py-2 last:border-b-0">
              <span className="flex min-w-0 flex-col">
                <span className="text-small font-medium text-ink">{t.name}{t.archivedAt ? <span className="ml-2 text-label text-muted">archived</span> : null}</span>
                <span className="truncate text-label text-muted">{t.members.map((m) => name(m)).join(', ')}</span>
              </span>
              {t.archivedAt ? null : <Button size="sm" variant="quiet" disabled={archive.isPending} onClick={() => archive.mutate(t.id)}>Archive {t.name}</Button>}
            </li>
          ))}
        </ul>
      ) : <p className="mb-5 text-small text-muted">No teams for this project yet.</p>}
      {project.status === 'active' ? (
        <form onSubmit={submit} className="flex flex-col gap-4 border-t border-line pt-5" noValidate aria-label="New team">
          <Field id={`${id}-name`} label="Team name">
            <Input id={`${id}-name`} value={teamName} onChange={(e) => setTeamName(e.target.value)} maxLength={80} autoComplete="off" placeholder="Checkout squad" />
          </Field>
          <Picker label="Team members" chosen={members} onChange={setMembers} />
          {error ? <p role="alert" className="text-small text-danger">{error}</p> : null}
          <div><Button type="submit" disabled={!teamName.trim() || !members.length || create.isPending}>Create team</Button></div>
        </form>
      ) : null}
    </Panel>
  );
}

/** Members of the project and its temporary teams (a group channel each, archived when done). */
export function TeamTab({ project }: { project: ProjectView }) {
  return (
    <div className="flex flex-col gap-6">
      <Members key={project.members.map((m) => m.employeeId).join()} project={project} />
      <Teams project={project} />
    </div>
  );
}
