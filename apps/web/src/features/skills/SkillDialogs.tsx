import { useId, useState, type ChangeEvent, type FormEvent } from 'react';
import { ApiError } from '../../lib/api';
import { useEmployees, useOrgData } from '../../lib/queries';
import type { SkillView } from '../../lib/types';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Field, Input, Textarea } from '../../components/ui/field';
import { toast } from '../../components/ui/toast';
import { useSkillMutations, useSkillVersions } from './useSkills';

export const errText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));
const MAX_BYTES = 100 * 1024;

function Footer({ error, children }: { error?: unknown; children: React.ReactNode }) {
  return (
    <>
      {error ? <p role="alert" className="text-small text-danger">{errText(error)}</p> : null}
      <div className="flex justify-end gap-2 border-t border-line pt-4">{children}</div>
    </>
  );
}

/** Paste a SKILL.md or pick the file. The server reads it as text; nothing in it runs. */
export function ImportSkillDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const id = useId();
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string>();
  const [localError, setLocalError] = useState<string | null>(null);
  const { importMd } = useSkillMutations();
  const bytes = new TextEncoder().encode(text).length;
  const close = (o: boolean) => { if (!o) { setText(''); setFileName(undefined); setLocalError(null); importMd.reset(); } onOpenChange(o); };

  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > MAX_BYTES) { setLocalError('That file is over 100 KB. Import a smaller file.'); return; }
    setLocalError(null);
    setFileName(f.name);
    setText(await f.text());
  };
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!text.trim() || bytes > MAX_BYTES || importMd.isPending) return;
    importMd.mutate({ text, ...(fileName ? { fileName } : {}) }, {
      onSuccess: (s) => { toast({ tone: 'ok', title: `Imported ${s.name}`, detail: 'Review it before assigning it to anyone.' }); close(false); },
    });
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent size="lg" title="Import a skill" description="A SKILL.md with a name and description at the top. It is stored as text: nothing in it is run, downloaded or installed.">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field id={`${id}-file`} label="SKILL.md file (optional)">
            <Input id={`${id}-file`} type="file" accept=".md,text/markdown,text/plain" onChange={(e) => void pick(e)} className="py-2" />
          </Field>
          <Field id={`${id}-text`} label="SKILL.md text" error={bytes > MAX_BYTES ? 'Over 100 KB.' : localError ?? undefined}
            hint={`${(bytes / 1024).toFixed(1)} KB of 100 KB.`}>
            <Textarea id={`${id}-text`} className="min-h-64 font-mono text-small" value={text} onChange={(e) => { setText(e.target.value); setFileName(undefined); }}
              placeholder={'---\nname: Code review\ndescription: How we review pull requests\n---\n# Code review\n…'} />
          </Field>
          <Footer error={importMd.error}>
            <Button onClick={() => close(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!text.trim() || bytes > MAX_BYTES || importMd.isPending}>
              {importMd.isPending ? 'Importing…' : 'Import skill'}
            </Button>
          </Footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Create a skill, or edit one: a text edit saves a new version and keeps the old text. */
export function SkillDialog({ skill, open, onOpenChange }: { skill?: SkillView; open: boolean; onOpenChange: (o: boolean) => void }) {
  const id = useId();
  const [name, setName] = useState(skill?.name ?? '');
  const [description, setDescription] = useState(skill?.description ?? '');
  const [instructions, setInstructions] = useState(skill?.instructions ?? '');
  const [showVersions, setShowVersions] = useState(false);
  const versions = useSkillVersions(skill?.id ?? '', !!skill && showVersions);
  const { create, update } = useSkillMutations();
  const m = skill ? update : create;
  const changed = !skill || name !== skill.name || description !== skill.description || instructions !== skill.instructions;
  const ready = name.trim() !== '' && instructions.trim() !== '' && changed;
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!ready || m.isPending) return;
    const body = { name: name.trim(), description: description.trim(), instructions };
    const onSuccess = (s: SkillView) => { toast({ tone: 'ok', title: skill ? `Saved ${s.name} (version ${s.version})` : `Created ${s.name}` }); onOpenChange(false); };
    if (skill) update.mutate({ id: skill.id, ...body }, { onSuccess }); else create.mutate(body, { onSuccess });
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" title={skill ? `Edit ${skill.name}` : 'New skill'} description="Instructions given to every employee who has this skill.">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field id={`${id}-name`} label="Name"><Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
          <Field id={`${id}-desc`} label="Description"><Input id={`${id}-desc`} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} /></Field>
          <Field id={`${id}-instr`} label="Instructions">
            <Textarea id={`${id}-instr`} className="min-h-56 font-mono text-small" value={instructions} onChange={(e) => setInstructions(e.target.value)} />
          </Field>
          {skill && skill.version > 1 ? (
            <details onToggle={(e) => setShowVersions((e.target as HTMLDetailsElement).open)} className="text-small text-ink-2">
              <summary className="w-fit cursor-pointer rounded-sm hover:text-ink">Earlier versions ({skill.version - 1})</summary>
              <ul aria-label="Earlier versions" className="mt-2 flex flex-col gap-3">
                {(versions.data ?? []).map((v) => (
                  <li key={v.version} className="rounded-sm border border-line bg-bg-sunken p-3">
                    <p className="text-label text-muted">Version {v.version} · {v.name}</p>
                    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-label text-ink-2">{v.instructions}</pre>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <Footer error={m.error}>
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!ready || m.isPending}>{skill ? 'Save new version' : 'Create skill'}</Button>
          </Footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Who has the skill directly. A department's skill reaches everyone in it. */
export function AssignSkillDialog({ skill, open, onOpenChange }: { skill: SkillView; open: boolean; onOpenChange: (o: boolean) => void }) {
  const employees = useEmployees().data ?? [];
  const { departments } = useOrgData();
  const [emps, setEmps] = useState(new Set(skill.employeeIds ?? []));
  const [deps, setDeps] = useState(new Set(skill.departmentIds ?? []));
  const { assign } = useSkillMutations();
  const toggle = (set: Set<string>, put: (s: Set<string>) => void, id: string) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id); else n.add(id);
    put(n);
  };
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    assign.mutate({ id: skill.id, employeeIds: [...emps], departmentIds: [...deps] }, {
      onSuccess: () => { toast({ tone: 'ok', title: `Saved who has ${skill.name}` }); onOpenChange(false); },
    });
  };
  const box = 'flex items-center gap-2.5 py-1.5 text-small text-ink';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={`Assign ${skill.name}`} description="Employees get their own skills plus their department's.">
        <form onSubmit={submit} className="flex flex-col gap-5">
          <div className="grid max-h-[50vh] gap-6 overflow-y-auto sm:grid-cols-2">
            <fieldset>
              <legend className="mb-2 text-label font-medium text-ink-2">Employees</legend>
              {employees.length ? employees.map((e) => (
                <label key={e.id} className={box}>
                  <input type="checkbox" className="size-4 accent-[var(--action)]" checked={emps.has(e.id)} onChange={() => toggle(emps, setEmps, e.id)} />
                  {e.name}
                </label>
              )) : <p className="text-small text-muted">No employees yet.</p>}
            </fieldset>
            <fieldset>
              <legend className="mb-2 text-label font-medium text-ink-2">Departments</legend>
              {departments.length ? departments.map((d) => (
                <label key={d.id} className={box}>
                  <input type="checkbox" className="size-4 accent-[var(--action)]" checked={deps.has(d.id)} onChange={() => toggle(deps, setDeps, d.id)} />
                  {d.name}
                </label>
              )) : <p className="text-small text-muted">No departments yet.</p>}
            </fieldset>
          </div>
          <Footer error={assign.error}>
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={assign.isPending}>Save</Button>
          </Footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}
