import { useId, useState, type FormEvent } from 'react';
import type { Department } from '@simployees/shared';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Field, Input, Select, Textarea } from '../../components/ui/field';
import { Panel } from '../../components/ui/panel';
import { toast } from '../../components/ui/toast';
import type { EmployeeView } from '../../lib/types';
import { errText, useBudgetHint, useOrgWrite } from './useOrgApi';

const usd = (n: number | null) => (n === null ? 'No budget' : `$${n}`);

function CreateForm() {
  const id = useId();
  const [name, setName] = useState('');
  const create = useOrgWrite<Department, { name: string }>('POST', '/api/departments', (d) => { setName(''); toast({ tone: 'ok', title: `Created ${d.name}` }); });
  const submit = (e: FormEvent) => { e.preventDefault(); if (name.trim()) create.mutate({ name: name.trim() }); };
  return (
    <form onSubmit={submit} className="flex items-end gap-3">
      <div className="flex-1">
        <Field id={id} label="New department" error={create.isError ? errText(create.error) : undefined}>
          <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, for example Security" maxLength={60} />
        </Field>
      </div>
      <Button type="submit" variant="primary" disabled={!name.trim() || create.isPending}>Create department</Button>
    </form>
  );
}

function EditDialog({ dep, employees, onClose }: { dep: Department; employees: EmployeeView[]; onClose: () => void }) {
  const id = useId();
  const [draft, setDraft] = useState<{ name?: string; managerId?: string; instructions?: string; budget?: string }>({});
  const save = useOrgWrite<unknown, Record<string, unknown>>('PATCH', `/api/departments/${dep.id}`, () => { toast({ tone: 'ok', title: `Saved ${dep.name}` }); onClose(); });
  const body = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    if (draft.name !== undefined && draft.name.trim() !== dep.name) out.name = draft.name.trim();
    if (draft.managerId !== undefined && (draft.managerId || null) !== dep.managerId) out.managerId = draft.managerId || null;
    if (draft.instructions !== undefined && draft.instructions !== dep.instructions) out.instructions = draft.instructions;
    if (draft.budget !== undefined) {
      const b = draft.budget.trim() === '' ? null : Number(draft.budget);
      if (b !== dep.budgetUsd) out.budgetUsd = b;
    }
    return out;
  };
  const changes = body();
  const invalidBudget = draft.budget !== undefined && draft.budget.trim() !== '' && !(Number(draft.budget) >= 0);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title={`Edit ${dep.name}`} description="Choosing a manager does not change anyone's permissions.">
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (Object.keys(changes).length && !invalidBudget) save.mutate(changes); }}>
          <Field id={`${id}-n`} label="Name"><Input id={`${id}-n`} value={draft.name ?? dep.name} maxLength={60} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
          <Field id={`${id}-m`} label="Manager" hint="Any employee who is not archived.">
            <Select id={`${id}-m`} value={draft.managerId ?? dep.managerId ?? ''} onChange={(e) => setDraft({ ...draft, managerId: e.target.value })}>
              <option value="">No manager</option>
              {employees.filter((e) => e.status !== 'archived').map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-i`} label="Department instructions" hint="Every employee in this department gets these in their system prompt.">
            <Textarea id={`${id}-i`} value={draft.instructions ?? dep.instructions} onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} />
          </Field>
          <Field id={`${id}-b`} label="Budget (USD)" hint={useBudgetHint()} error={invalidBudget ? 'Enter zero or more.' : undefined}>
            <Input id={`${id}-b`} inputMode="decimal" value={draft.budget ?? (dep.budgetUsd ?? '')} onChange={(e) => setDraft({ ...draft, budget: e.target.value })} />
          </Field>
          {save.isError ? <p role="alert" className="text-small text-danger">{errText(save.error)}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!Object.keys(changes).length || invalidBudget || save.isPending}>Save department</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ArchiveDialog({ dep, departments, members, onClose }: { dep: Department; departments: Department[]; members: number; onClose: () => void }) {
  const id = useId();
  const others = departments.filter((d) => d.id !== dep.id);
  const [moveTo, setMoveTo] = useState(others[0]?.id ?? '');
  const archive = useOrgWrite<unknown, { moveTo?: string }>('POST', `/api/departments/${dep.id}/archive`, () => { toast({ tone: 'ok', title: `Archived ${dep.name}` }); onClose(); });
  const blocked = members > 0 && !moveTo;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title={`Archive ${dep.name}`} description="The department leaves the office and the chart. Its history stays.">
        <div className="flex flex-col gap-4">
          {members > 0 ? (
            <Field id={id} label={`Move ${members} ${members === 1 ? 'employee' : 'employees'} to`} hint="Everyone in this department moves first.">
              <Select id={id} value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                {others.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </Field>
          ) : <p className="text-small text-ink-2">No one works here, so nothing needs to move.</p>}
          {members > 0 && !others.length ? <p className="text-small text-danger">Create another department first, then move people into it.</p> : null}
          {archive.isError ? <p role="alert" className="text-small text-danger">{errText(archive.error)}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="danger" disabled={blocked || archive.isPending} onClick={() => archive.mutate(members > 0 ? { moveTo } : {})}>Archive department</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function MoveEmployees({ employees, departments }: { employees: EmployeeView[]; departments: Department[] }) {
  const id = useId();
  const [picked, setPicked] = useState<string[]>([]);
  const [target, setTarget] = useState('');
  const move = useOrgWrite<{ moved: number }, { employeeIds: string[]; departmentId: string | null }>('POST', '/api/employees/move',
    (r) => { setPicked([]); toast({ tone: 'ok', title: `Moved ${r.moved} ${r.moved === 1 ? 'employee' : 'employees'}` }); });
  const toggle = (eid: string) => setPicked((p) => (p.includes(eid) ? p.filter((x) => x !== eid) : [...p, eid]));
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="text-label font-medium text-ink-2">Move employees between departments</legend>
      <ul aria-label="Employees to move" className="grid max-h-48 grid-cols-1 gap-1 overflow-y-auto rounded-sm border border-line bg-bg-sunken p-2 sm:grid-cols-2">
        {employees.map((e) => (
          <li key={e.id}>
            <label className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-small hover:bg-surface-2">
              <input type="checkbox" checked={picked.includes(e.id)} onChange={() => toggle(e.id)} className="size-4 accent-[var(--action)]" />
              <span className="text-ink">{e.name}</span>
              <span className="truncate text-muted">{e.departmentName ?? 'Unassigned'}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="flex items-end gap-3">
        <div className="flex-1">
          <Field id={id} label="Move selected to">
            <Select id={id} value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Choose a department</option>
              <option value="none">No department</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
        </div>
        <Button variant="primary" disabled={!picked.length || !target || move.isPending}
          onClick={() => move.mutate({ employeeIds: picked, departmentId: target === 'none' ? null : target })}>
          Move {picked.length || ''} {picked.length === 1 ? 'employee' : 'employees'}
        </Button>
      </div>
      {move.isError ? <p role="alert" className="text-small text-danger">{errText(move.error)}</p> : null}
    </fieldset>
  );
}

export function DepartmentsPanel({ departments, employees }: { departments: Department[]; employees: EmployeeView[] }) {
  const [edit, setEdit] = useState<Department | null>(null);
  const [archive, setArchive] = useState<Department | null>(null);
  const count = (d: Department) => employees.filter((e) => e.departmentId === d.id).length;
  const manager = (d: Department) => employees.find((e) => e.id === d.managerId)?.name ?? 'No manager';
  return (
    <Panel title="Departments">
      <div className="flex flex-col gap-6">
        <CreateForm />
        {departments.length === 0 ? <p className="text-small text-muted">No departments yet. Hiring creates one from the role, or make one above.</p> : (
          <ul aria-label="Departments" className="flex flex-col divide-y divide-line rounded-sm border border-line">
            {departments.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-body font-medium text-ink">{d.name}</span>
                  <span className="truncate text-small text-muted">{count(d)} {count(d) === 1 ? 'employee' : 'employees'} · {manager(d)} · {usd(d.budgetUsd)}</span>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button size="sm" variant="quiet" aria-label={`Edit ${d.name}`} onClick={() => setEdit(d)}>Edit</Button>
                  <Button size="sm" variant="quiet" aria-label={`Archive ${d.name}`} onClick={() => setArchive(d)}>Archive</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {employees.length ? <MoveEmployees employees={employees} departments={departments} /> : null}
      </div>
      {edit ? <EditDialog dep={edit} employees={employees} onClose={() => setEdit(null)} /> : null}
      {archive ? <ArchiveDialog dep={archive} departments={departments} members={count(archive)} onClose={() => setArchive(null)} /> : null}
    </Panel>
  );
}
