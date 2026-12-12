import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { MEETING_TYPE_LABELS, MEETING_TYPES, type MeetingType } from '@simployees/shared';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Field, Input, Select, Textarea } from '../../components/ui/field';
import { ApiError } from '../../lib/api';
import { useEmployees, useOrgData } from '../../lib/queries';
import type { MeetingView } from '../../lib/types';
import { useCreateMeeting } from './useMeetings';

export const MAX_PARTICIPANTS = 6;
const box = 'size-4 accent-[var(--action)]';

/** Title, type, objective, who takes part (people and whole departments), rounds and the chair. */
export interface MeetingPrefill { type: MeetingType; title: string; people: string[] }

export function CreateMeetingDialog({ open, onOpenChange, onCreated, prefill }: {
  open: boolean; onOpenChange: (open: boolean) => void; onCreated: (m: MeetingView) => void; prefill?: MeetingPrefill;
}) {
  const id = useId();
  const employees = (useEmployees().data ?? []).filter((e) => e.status !== 'archived');
  const { departments } = useOrgData();
  const [title, setTitle] = useState('');
  const [type, setType] = useState<MeetingType>('brainstorm');
  const [objective, setObjective] = useState('');
  const [people, setPeople] = useState<string[]>([]);
  const [deps, setDeps] = useState<string[]>([]);
  const [rounds, setRounds] = useState(2);
  const [chair, setChair] = useState('');
  const [error, setError] = useState<string | null>(null);
  // the command palette opens this form with a type, a title and people already filled in
  useEffect(() => {
    if (!open || !prefill) return;
    setType(prefill.type); setTitle(prefill.title); setPeople(prefill.people);
  }, [open, prefill]);

  // the same expansion the server does, so the count and the chair list match what will be created
  const invited = useMemo(() => {
    const ids = [...people];
    for (const d of deps) for (const e of employees.filter((x) => x.departmentId === d)) if (!ids.includes(e.id)) ids.push(e.id);
    return ids;
  }, [people, deps, employees]);
  const chairId = invited.includes(chair) ? chair : invited[0] ?? '';
  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const create = useCreateMeeting((m) => {
    setTitle(''); setObjective(''); setPeople([]); setDeps([]); setChair(''); setError(null);
    onOpenChange(false);
    onCreated(m);
  });
  const countError = invited.length > MAX_PARTICIPANTS ? `At most ${MAX_PARTICIPANTS} people; ${invited.length} are invited.` : null;
  const ready = title.trim() && objective.trim() && invited.length >= 2 && !countError;
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!ready || create.isPending) return;
    create.mutate({ title: title.trim(), type, objective: objective.trim(), participantIds: people, departmentIds: deps, rounds, chairId },
      { onError: (e) => setError(e instanceof ApiError ? e.message : String(e)) });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" title="New meeting" description="Each contribution is a real turn of that employee's own agent. Turns, time and messages are bounded.">
        <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
          <div className="grid grid-cols-[1fr_220px] gap-4">
            <Field id={`${id}-title`} label="Title">
              <Input id={`${id}-title`} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoComplete="off" placeholder="Beta launch plan" />
            </Field>
            <Field id={`${id}-type`} label="Type">
              <Select id={`${id}-type`} value={type} onChange={(e) => setType(e.target.value as MeetingType)}>
                {MEETING_TYPES.map((t) => <option key={t} value={t}>{MEETING_TYPE_LABELS[t]}</option>)}
              </Select>
            </Field>
          </div>
          <Field id={`${id}-obj`} label="Objective" hint="What the meeting must decide or produce.">
            <Textarea id={`${id}-obj`} value={objective} onChange={(e) => setObjective(e.target.value)} maxLength={4000} aria-describedby={`${id}-obj-hint`} />
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-label font-medium text-ink-2">Participants <span className="font-normal text-muted">({invited.length} of at most {MAX_PARTICIPANTS})</span></legend>
            <div className="grid max-h-44 grid-cols-2 gap-x-4 gap-y-1 overflow-y-auto rounded-sm border border-line p-3">
              {employees.map((e) => (
                <label key={e.id} className="flex items-center gap-2 text-small">
                  <input type="checkbox" className={box} checked={people.includes(e.id)} onChange={() => toggle(people, setPeople, e.id)} />
                  <span className="truncate">{e.name}</span><span className="truncate text-muted">{e.title || e.departmentName || ''}</span>
                </label>
              ))}
              {!employees.length ? <p className="text-small text-muted">Hire employees first.</p> : null}
            </div>
            {departments.filter((d) => !d.archivedAt).length ? (
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <span className="text-label text-muted">Invite a department:</span>
                {departments.filter((d) => !d.archivedAt).map((d) => (
                  <label key={d.id} className="flex items-center gap-2 text-small">
                    <input type="checkbox" className={box} checked={deps.includes(d.id)} onChange={() => toggle(deps, setDeps, d.id)} />
                    {d.name}
                  </label>
                ))}
              </div>
            ) : null}
            {countError ? <p className="text-label text-danger">{countError}</p> : null}
          </fieldset>
          <div className="grid grid-cols-2 gap-4">
            <Field id={`${id}-rounds`} label="Rounds" hint="Every participant speaks once per round (1 to 5).">
              <Input id={`${id}-rounds`} type="number" min={1} max={5} value={rounds} aria-describedby={`${id}-rounds-hint`}
                onChange={(e) => setRounds(Math.min(5, Math.max(1, Number(e.target.value) || 1)))} />
            </Field>
            <Field id={`${id}-chair`} label="Chair" hint="Writes the summary at the end.">
              <Select id={`${id}-chair`} value={chairId} onChange={(e) => setChair(e.target.value)} disabled={!invited.length} aria-describedby={`${id}-chair-hint`}>
                {invited.map((p) => <option key={p} value={p}>{employees.find((e) => e.id === p)?.name ?? p}</option>)}
              </Select>
            </Field>
          </div>
          {error ? <p role="alert" className="rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-danger">{error}</p> : null}
          <div className="flex items-center justify-end gap-3 border-t border-line pt-5">
            {invited.length < 2 ? <span className="mr-auto text-small text-muted">Invite at least 2 employees.</span> : null}
            <Button type="submit" variant="primary" disabled={!ready || create.isPending}>{create.isPending ? 'Creating…' : 'Create meeting'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
