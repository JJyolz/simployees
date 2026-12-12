import { useId, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AUTONOMIES, PERMISSION_PROFILES, type Department } from '@simployees/shared';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { keys } from '../../lib/queries';
import type { EmployeeView } from '../../lib/types';
import { EscalationConfirm } from '../../components/EscalationConfirm';
import { Button } from '../../components/ui/button';
import { draftEscalations } from '../studio/studio';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Field, Input, Select, Textarea } from '../../components/ui/field';
import { toast } from '../../components/ui/toast';

const errText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));

/** Saves a PATCH, refreshes what shows employees, and reports back. */
function usePatch(employee: EmployeeView, done: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api<EmployeeView>('PATCH', `/api/employees/${employee.id}`, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.employees });
      void qc.invalidateQueries({ queryKey: keys.bootstrap });
      toast({ tone: 'ok', title: `Saved ${employee.name}` });
      done();
    },
  });
}

const PROFILE_LABEL: Record<string, string> = { readonly: 'Read-only', standard: 'Standard', builder: 'Builder', custom: 'Custom' };
const AUTONOMY_LABEL: Record<string, string> = { manual: 'Manual', assisted: 'Assisted', autonomous: 'Autonomous' };

/** Edit form. Only the fields you change are sent, so nothing else on the employee can be reset. */
export function EditDialog({ employee, open, onOpenChange, onOpenStudio }: {
  employee: EmployeeView; open: boolean; onOpenChange: (o: boolean) => void; onOpenStudio?: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const save = usePatch(employee, () => { setDraft({}); onOpenChange(false); });
  const value = (k: string, current: string) => draft[k] ?? current;
  const set = (k: string) => (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [k]: e.target.value }));

  const changes = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const text = (k: 'name' | 'title' | 'role' | 'instructions') => { if (draft[k] !== undefined && draft[k] !== employee[k]) out[k] = draft[k]; };
    (['name', 'title', 'role', 'instructions'] as const).forEach(text);
    if (draft.model !== undefined && draft.model.trim() !== (employee.model ?? '')) out.model = draft.model.trim() || null;
    if (draft.permissionProfile !== undefined && draft.permissionProfile !== employee.permissionProfile) out.permissionProfile = draft.permissionProfile;
    if (draft.autonomy !== undefined && draft.autonomy !== employee.autonomy) out.autonomy = draft.autonomy;
    if (draft.maxOpenTasks !== undefined && Number(draft.maxOpenTasks) !== employee.maxOpenTasks) out.maxOpenTasks = Number(draft.maxOpenTasks);
    return out;
  };
  const body = changes();
  const valid = (body.name === undefined || String(body.name).trim() !== '') && (body.role === undefined || String(body.role).trim() !== '')
    && (body.maxOpenTasks === undefined || (Number.isInteger(body.maxOpenTasks) && (body.maxOpenTasks as number) > 0));
  const [raised, setRaised] = useState<string[] | null>(null);
  // a profile or autonomy change that raises access is confirmed first, and only then sent with the flag
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!Object.keys(body).length || !valid || save.isPending) return;
    const reasons = draftEscalations(employee, body);
    if (reasons.length) setRaised(reasons); else save.mutate(body);
  };
  const profiles = employee.permissionProfile === 'custom' ? PERMISSION_PROFILES : PERMISSION_PROFILES.filter((p) => p !== 'custom');

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setDraft({}); save.reset(); } onOpenChange(o); }}>
      <DialogContent title={`Edit ${employee.name}`} description="Only what you change is saved.">
        <form onSubmit={submit} className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-1" noValidate>
          <Field id={`${id}-name`} label="Name"><Input id={`${id}-name`} value={value('name', employee.name)} onChange={set('name')} maxLength={60} /></Field>
          <Field id={`${id}-title`} label="Title"><Input id={`${id}-title`} value={value('title', employee.title)} onChange={set('title')} /></Field>
          <Field id={`${id}-role`} label="Role"><Textarea id={`${id}-role`} value={value('role', employee.role)} onChange={set('role')} maxLength={2000} /></Field>
          <Field id={`${id}-instr`} label="Instructions" hint="Added to this employee's system prompt.">
            <Textarea id={`${id}-instr`} className="min-h-32" value={value('instructions', employee.instructions)} onChange={set('instructions')} />
          </Field>
          <Field id={`${id}-model`} label="Model" hint="Leave empty to use the provider's default.">
            <Input id={`${id}-model`} className="font-mono" value={value('model', employee.model ?? '')} onChange={set('model')} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id={`${id}-perm`} label="Permission profile">
              <Select id={`${id}-perm`} value={value('permissionProfile', employee.permissionProfile)} onChange={set('permissionProfile')}>
                {profiles.map((p) => <option key={p} value={p}>{PROFILE_LABEL[p]}</option>)}
              </Select>
            </Field>
            <Field id={`${id}-auto`} label="Autonomy">
              <Select id={`${id}-auto`} value={value('autonomy', employee.autonomy)} onChange={set('autonomy')}>
                {AUTONOMIES.map((a) => <option key={a} value={a}>{AUTONOMY_LABEL[a]}</option>)}
              </Select>
            </Field>
            <Field id={`${id}-max`} label="Max open tasks">
              <Input id={`${id}-max`} type="number" min={1} value={value('maxOpenTasks', String(employee.maxOpenTasks))} onChange={set('maxOpenTasks')} />
            </Field>
          </div>
          {save.isError ? <p role="alert" className="text-small text-danger">{errText(save.error)}</p> : null}
          <EscalationConfirm reasons={raised} who={employee.name} busy={save.isPending} onCancel={() => setRaised(null)}
            onConfirm={() => { setRaised(null); save.mutate({ ...body, confirmEscalation: true }); }} />
          <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
            {onOpenStudio ? <Button variant="quiet" className="mr-auto" onClick={() => { setDraft({}); onOpenStudio(); }}>Open in Studio</Button> : null}
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!Object.keys(body).length || !valid || save.isPending}>
              {save.isPending ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Change department = PATCH departmentId. */
export function DepartmentDialog({ employee, open, onOpenChange }: { employee: EmployeeView; open: boolean; onOpenChange: (o: boolean) => void }) {
  const id = useId();
  const deps = useQuery({ queryKey: ['departments'], enabled: open, queryFn: () => api<Department[]>('GET', '/api/departments') });
  const [pick, setPick] = useState<string>();
  const save = usePatch(employee, () => onOpenChange(false));
  const chosen = pick ?? employee.departmentId ?? '';
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setPick(undefined); save.reset(); } onOpenChange(o); }}>
      <DialogContent title="Change department" description={`Where ${employee.name} sits in the company and on the map.`}>
        <form onSubmit={(e) => { e.preventDefault(); if (chosen && chosen !== employee.departmentId) save.mutate({ departmentId: chosen }); }} className="flex flex-col gap-5">
          <Field id={`${id}-dep`} label="Department">
            <Select id={`${id}-dep`} value={chosen} onChange={(e) => setPick(e.target.value)}>
              {!employee.departmentId ? <option value="" disabled>Unassigned</option> : null}
              {(deps.data ?? []).filter((d) => !d.archivedAt).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
          {save.isError ? <p role="alert" className="text-small text-danger">{errText(save.error)}</p> : null}
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!chosen || chosen === employee.departmentId || save.isPending}>Move</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Restart throws the session's history away, so it asks first. */
export function RestartDialog({ employee, open, onOpenChange }: { employee: EmployeeView; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const restart = useMutation({
    mutationFn: () => api('POST', `/api/employees/${employee.id}/restart`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.sessions(employee.id) });
      toast({ tone: 'ok', title: `Restarted ${employee.name}`, detail: 'A new session with empty history.' });
      onOpenChange(false);
    },
  });
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) restart.reset(); onOpenChange(o); }}>
      <DialogContent title="Restart this session?">
        <div className="flex flex-col gap-5">
          <p className="text-body text-ink-2">
            This stops {employee.name}'s current work, ends the session and starts a new one. The new session clears the
            conversation history: {employee.name} will not remember earlier turns. Old sessions stay readable under History.
          </p>
          {restart.isError ? <p role="alert" className="text-small text-danger">{errText(restart.error)}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="danger" disabled={restart.isPending} onClick={() => restart.mutate()}>Restart session</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
