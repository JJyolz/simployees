import { CLOUD_NOTICE } from '../settings/ConnectCliPanel';
import { useContext } from 'react';
import { ServerContracts } from '../../lib/contracts';
import { useId, useState, type ChangeEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AUTONOMIES, escalations, mcpEscalation, PERMISSION_PROFILES, type AccessLevel, type ProviderId } from '@simployees/shared';
import { Archive, Copy, Download, Pause, Play, Trash2, Upload } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { keys, useEmployees, useOrgData, useProviders } from '../../lib/queries';
import type { EmployeeView } from '../../lib/types';
import { EscalationConfirm } from '../../components/EscalationConfirm';
import { ModelOptions, optionValue, SEP } from '../../components/HireDialog';
import { Button } from '../../components/ui/button';
import { Chip } from '../../components/ui/chip';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Field, Input, Select, Textarea } from '../../components/ui/field';
import { toast } from '../../components/ui/toast';
import { skillKeys, useEmployeeMcp, useEmployeeSkills, useMcp, useSkills, useTools } from '../skills/useSkills';
import { changedFields, draftEscalations, MCP_RUNTIMES, sameSet, type Draft } from './studio';

const errText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));
type Decision = 'allow' | 'ask' | 'deny';
const RISKS: { risk: string; label: string }[] = [
  { risk: 'safe', label: 'Read and look things up' }, { risk: 'message', label: 'Message colleagues' },
  { risk: 'write', label: 'Files: write and edit' }, { risk: 'exec', label: 'Terminal: run commands' }, { risk: 'network', label: 'Internet: fetch pages' },
];
const WORD: Record<Decision, string> = { allow: 'Allowed', ask: 'Asks you first', deny: 'Denied' };
const PROFILE_LABEL: Record<string, string> = { readonly: 'Read-only', standard: 'Standard', builder: 'Builder', custom: 'Custom (choose per risk)' };
const AUTONOMY_LABEL: Record<string, string> = { manual: 'Manual', assisted: 'Assisted', autonomous: 'Autonomous' };
const SHAPES = ['circle', 'square', 'hexagon'] as const;
const box = 'flex items-start gap-2.5 py-1.5 text-small text-ink';
const check = 'mt-0.5 size-4 shrink-0 accent-[var(--action)]';

function Section({ title, children, hint }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 border-t border-line pt-5 first:border-t-0 first:pt-0">
      <div className="flex flex-col gap-1">
        <h3 className="text-h3">{title}</h3>
        {hint ? <p className="text-small text-muted">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * Advanced Agent Studio: every setting of one employee (directive §6). Saving sends only what changed; a change that
 * raises access asks for confirmation first, listing each escalation. The server audits the old and new values.
 */
export function StudioDialog({ employee, open, onOpenChange, onOpenEmployee }: {
  employee: EmployeeView; open: boolean; onOpenChange: (o: boolean) => void; onOpenEmployee?: (id: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" title={`Studio: ${employee.name}`} description="Every setting for this employee. Only what you change is saved.">
        {open ? <StudioBody key={employee.id} employee={employee} close={() => onOpenChange(false)} onOpenEmployee={onOpenEmployee} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function StudioBody({ employee: e, close, onOpenEmployee }: { employee: EmployeeView; close: () => void; onOpenEmployee?: (id: string) => void }) {
  const id = useId();
  const monthly = useContext(ServerContracts).monthlyBudgets;
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>({});
  // a change, copy or import that raises access waits here until the CEO confirms the listed escalations
  const [pending, setPending] = useState<{ reasons: string[]; who: string; label: string; run: () => void } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const providers = useProviders().data ?? [];
  const { departments } = useOrgData();
  const employees = (useEmployees().data ?? []).filter((x) => x.id !== e.id);
  const tools = useTools().data ?? [];
  const library = useSkills().data ?? [];
  const mine = useEmployeeSkills(e.id).data;
  const servers = useMcp().data ?? [];
  const myMcp = useEmployeeMcp(e.id).data;
  const policy = useQuery({ queryKey: ['permissions', 'policy'], staleTime: Infinity, queryFn: () => api<{ profiles: Record<string, Record<string, Decision>> }>('GET', '/api/permissions/policy') });
  const [skillIds, setSkillIds] = useState<string[] | null>(null);
  const [mcpIds, setMcpIds] = useState<string[] | null>(null);

  const v = <K extends keyof Draft>(k: K): EmployeeView[K] => (d[k] !== undefined ? d[k] : e[k]) as EmployeeView[K];
  const set = <K extends keyof Draft>(k: K, value: Draft[K]) => setD((x) => ({ ...x, [k]: value }));
  const ownSkills = (mine?.own ?? []).map((s) => s.id);
  const curSkills = skillIds ?? ownSkills;
  const curMcp = mcpIds ?? (myMcp ?? []).map((m) => m.id);
  const body = changedFields(e, d);
  const skillsChanged = skillIds !== null && !sameSet(skillIds, ownSkills);
  const mcpChanged = mcpIds !== null && !sameSet(mcpIds, (myMcp ?? []).map((m) => m.id));
  // a newly assigned MCP server is an escalation: Claude runs its tools outside Simployees approval control
  const mcpRaised = mcpChanged
    ? curMcp.filter((id) => !(myMcp ?? []).some((m) => m.id === id)).map((id) => mcpEscalation(servers.find((m) => m.id === id)?.name ?? id))
    : [];
  const dirty = Object.keys(body).length > 0 || skillsChanged || mcpChanged;
  const profile = v('permissionProfile');
  const permissions = v('permissions') as Record<string, Decision>;
  const provider = v('provider');

  const preview = useQuery({
    queryKey: ['permissions', 'preview', profile, v('autonomy'), profile === 'custom' ? permissions : null],
    queryFn: () => api<{ decisions: Record<string, Decision> }>('POST', '/api/permissions/preview', {
      permissionProfile: profile, autonomy: v('autonomy'), permissions: profile === 'custom' ? permissions : {},
    }),
  });

  const refresh = () => {
    for (const k of [keys.employees, keys.bootstrap, skillKeys.all, skillKeys.employee(e.id), skillKeys.employeeMcp(e.id), ['permissions']]) void qc.invalidateQueries({ queryKey: k });
  };
  const resetDraft = () => { setD({}); setSkillIds(null); setMcpIds(null); };
  // Up to three requests. If a later one fails, say what was saved and reload the draft from the server.
  const save = useMutation({
    mutationFn: async (confirmed: boolean) => {
      const saved: string[] = [];
      try {
        const flag = (reasons: string[]) => (confirmed && reasons.length ? { confirmEscalation: true } : {});
        if (Object.keys(body).length) { await api('PATCH', `/api/employees/${e.id}`, { ...body, ...flag(draftEscalations(e, d)) }); saved.push('settings'); }
        if (skillsChanged) { await api('PATCH', `/api/employees/${e.id}/skills`, { skillIds: curSkills }); saved.push('skills'); }
        if (mcpChanged) { await api('PATCH', `/api/employees/${e.id}/mcp`, { mcpIds: curMcp, ...flag(mcpRaised) }); saved.push('MCP servers'); }
      } catch (err) {
        if (!saved.length) throw err;
        throw Object.assign(new Error(`Some changes were saved (${saved.join(', ')}). The rest was not: ${errText(err)}`), { partial: true });
      }
    },
    onSuccess: () => { refresh(); toast({ tone: 'ok', title: `Saved ${e.name}` }); resetDraft(); setPending(null); close(); },
    onError: (err) => {
      setPending(null);
      if ((err as { partial?: boolean }).partial) { refresh(); resetDraft(); toast({ tone: 'error', title: 'Some changes were saved', detail: errText(err) }); }
    },
  });
  const trySave = () => {
    const raised = [...draftEscalations(e, d), ...mcpRaised];
    if (raised.length) setPending({ reasons: raised, who: e.name, label: 'Confirm and save', run: () => save.mutate(true) });
    else save.mutate(false);
  };

  const action = (run: () => Promise<unknown>, done: string, after?: (r: unknown) => void) => ({
    mutationFn: run,
    onSuccess: (r: unknown) => { refresh(); toast({ tone: 'ok', title: done }); after?.(r); },
    onError: (err: unknown) => toast({ tone: 'error', title: 'That did not work', detail: errText(err) }),
  });
  // a copy gets the same access, so an above-standard original is confirmed first
  const accessReasons = escalations({ ...e, mcpServers: (myMcp ?? []).map((m) => m.name) });
  const duplicate = useMutation(action(
    () => api<EmployeeView>('POST', `/api/employees/${e.id}/duplicate`, accessReasons.length ? { confirmEscalation: true } : {}),
    `Duplicated ${e.name}`, (r) => { setPending(null); close(); onOpenEmployee?.((r as EmployeeView).id); },
  ));
  const tryDuplicate = () => {
    if (accessReasons.length) setPending({ reasons: accessReasons, who: `the copy of ${e.name}`, label: 'Confirm and duplicate', run: () => duplicate.mutate() });
    else duplicate.mutate();
  };
  const pause = useMutation(action(() => api('POST', `/api/employees/${e.id}/${e.status === 'paused' ? 'resume' : 'pause'}`), e.status === 'paused' ? `${e.name} is back at work` : `Paused ${e.name}`));
  const archive = useMutation(action(() => api('DELETE', `/api/employees/${e.id}`), `Archived ${e.name}`, close));
  const remove = useMutation(action(() => api('DELETE', `/api/employees/${e.id}?hard=1`), `Deleted ${e.name}`, close));

  const exportJson = async () => {
    try {
      const data = await api<unknown>('GET', `/api/employees/${e.id}/export`);
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `${e.name.replace(/[^\w-]+/g, '_')}.employee.json` });
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) { toast({ tone: 'error', title: 'Export failed', detail: errText(err) }); }
  };
  const importFile = async (ev: ChangeEvent<HTMLInputElement>) => {
    const f = ev.target.files?.[0];
    ev.target.value = '';
    if (!f) return;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(await f.text());
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new SyntaxError('not an object');
    } catch { toast({ tone: 'error', title: 'Import failed', detail: 'That file is not an employee JSON file.' }); return; }
    const send = async (confirmed: boolean) => {
      setPending(null);
      try {
        const made = await api<EmployeeView>('POST', '/api/employees/import', confirmed ? { employee: data, confirmEscalation: true } : { employee: data });
        refresh();
        toast({ tone: 'ok', title: `Imported ${made.name}`, detail: `Granted: ${PROFILE_LABEL[made.permissionProfile] ?? made.permissionProfile} profile, ${AUTONOMY_LABEL[made.autonomy] ?? made.autonomy} autonomy.` });
        close();
        onOpenEmployee?.(made.id);
      } catch (err) { toast({ tone: 'error', title: 'Import failed', detail: errText(err) }); }
    };
    // the file's own access is checked before anything is sent; the server checks it again
    const reasons = escalations({
      permissionProfile: (data.permissionProfile as AccessLevel['permissionProfile']) ?? 'standard',
      autonomy: (data.autonomy as AccessLevel['autonomy']) ?? 'assisted',
      permissions: (data.permissions as Record<string, unknown>) ?? {},
    });
    if (reasons.length) setPending({ reasons, who: String(data.name ?? 'the imported employee'), label: 'Confirm and import', run: () => void send(true) });
    else await send(false);
  };

  const toggle = (list: string[], put: (x: string[]) => void, x: string) => put(list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
  const disabledTools = v('toolsDisabled') as string[];
  const avatar = (v('avatar') ?? {}) as { color?: string; shape?: string };
  const choice = optionValue(provider, v('model') ?? '');
  const offered = providers.some((p) => p.available && (p.models.length ? p.models.map((m) => optionValue(p.id, m)) : [optionValue(p.id)]).includes(choice));
  const pickProfile = (p: string) => {
    set('permissionProfile', p as EmployeeView['permissionProfile']);
    // a custom profile starts from what the current profile allows, so nothing changes until you change it
    if (p === 'custom' && e.permissionProfile !== 'custom') set('permissions', { ...(policy.data?.profiles[e.permissionProfile] ?? {}) });
  };

  return (
    <div className="flex flex-col gap-6">
      <Section title="Identity">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id={`${id}-name`} label="Name"><Input id={`${id}-name`} value={v('name')} onChange={(x) => set('name', x.target.value)} maxLength={60} /></Field>
          <Field id={`${id}-title`} label="Title"><Input id={`${id}-title`} value={v('title')} onChange={(x) => set('title', x.target.value)} /></Field>
        </div>
        <Field id={`${id}-role`} label="Role"><Textarea id={`${id}-role`} value={v('role')} onChange={(x) => set('role', x.target.value)} maxLength={2000} /></Field>
        <div className="grid gap-4 sm:grid-cols-[120px_minmax(0,1fr)]">
          <Field id={`${id}-color`} label="Avatar colour">
            <Input id={`${id}-color`} type="color" className="p-1" value={avatar.color ?? '#8ab4f8'} onChange={(x) => set('avatar', { ...avatar, color: x.target.value })} />
          </Field>
          <Field id={`${id}-shape`} label="Avatar shape">
            <Select id={`${id}-shape`} value={avatar.shape ?? 'circle'} onChange={(x) => set('avatar', { ...avatar, shape: x.target.value })}>
              {SHAPES.map((s) => <option key={s} value={s}>{s[0]!.toUpperCase() + s.slice(1)}</option>)}
            </Select>
          </Field>
        </div>
      </Section>

      <Section title="Runtime and instructions">
        <Field id={`${id}-model`} label="Provider and model" hint="Only providers that are running can be chosen.">
          <Select id={`${id}-model`} value={choice} onChange={(x) => {
            const [p, m] = x.target.value.split(SEP) as [ProviderId, string];
            setD((cur) => ({ ...cur, provider: p, model: m || null }));
          }}>
            {offered ? null : <option value={choice}>{provider}{v('model') ? ` · ${v('model')}` : ''} (current)</option>}
            <ModelOptions providers={providers} />
          </Select>
        </Field>
        {provider === 'claude-cli' ? <p role="note" className="text-label text-ink-2">{CLOUD_NOTICE}</p> : null}
        <Field id={`${id}-instr`} label="Instructions" hint="Added to this employee's system prompt.">
          <Textarea id={`${id}-instr`} className="min-h-32" value={v('instructions')} onChange={(x) => set('instructions', x.target.value)} />
        </Field>
      </Section>

      <Section title="Organisation and limits">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id={`${id}-dep`} label="Department">
            <Select id={`${id}-dep`} value={v('departmentId') ?? ''} onChange={(x) => set('departmentId', x.target.value || null)}>
              <option value="">Unassigned</option>
              {departments.map((dep) => <option key={dep.id} value={dep.id}>{dep.name}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-mgr`} label="Manager">
            <Select id={`${id}-mgr`} value={v('managerId') ?? ''} onChange={(x) => set('managerId', x.target.value || null)}>
              <option value="">Reports to the CEO</option>
              {employees.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-budget`} label="Budget (USD)" hint={monthly ? 'Paid spend per UTC month. Running turns reserve funds and task budgets may lower the allowance. Leave empty for no employee cap.' : "Caps each Claude turn attempt of this employee (a retry gets the cap again; a task's own budget can lower it). Total spend is not capped. Local models cost nothing. Empty for no cap."}>
            <Input id={`${id}-budget`} type="number" min={0.01} step="0.01" value={v('budgetUsd') ?? ''}
              onChange={(x) => set('budgetUsd', x.target.value === '' ? null : Number(x.target.value))} />
          </Field>
          <Field id={`${id}-max`} label="Open task limit">
            <Input id={`${id}-max`} type="number" min={1} value={v('maxOpenTasks')} onChange={(x) => set('maxOpenTasks', Number(x.target.value))} />
          </Field>
        </div>
      </Section>

      <Section title="Permissions and approvals" hint="Agents can never hire, change permissions, merge, push or delete. Every tool is checked on the server.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id={`${id}-perm`} label="Permission profile">
            <Select id={`${id}-perm`} value={profile} onChange={(x) => pickProfile(x.target.value)}>
              {PERMISSION_PROFILES.map((p) => <option key={p} value={p}>{PROFILE_LABEL[p]}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-auto`} label="Autonomy" hint="Assisted asks you before every write and command.">
            <Select id={`${id}-auto`} value={v('autonomy')} onChange={(x) => set('autonomy', x.target.value as EmployeeView['autonomy'])}>
              {AUTONOMIES.map((a) => <option key={a} value={a}>{AUTONOMY_LABEL[a]}</option>)}
            </Select>
          </Field>
        </div>
        {profile === 'custom' ? (
          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className="mb-2 text-label font-medium text-ink-2">Per risk: allow, ask you first (approval), or deny</legend>
            {RISKS.map(({ risk, label }) => (
              <Field key={risk} id={`${id}-r-${risk}`} label={label}>
                <Select id={`${id}-r-${risk}`} value={permissions[risk] ?? 'deny'} onChange={(x) => set('permissions', { ...permissions, [risk]: x.target.value })}>
                  {(['allow', 'ask', 'deny'] as const).map((o) => <option key={o} value={o}>{WORD[o]}</option>)}
                </Select>
              </Field>
            ))}
          </fieldset>
        ) : null}
        <div>
          <p className="mb-2 text-label font-medium text-ink-2">What this would allow (from the server)</p>
          {preview.data ? (
            <ul aria-label="Effective permissions preview" className="flex flex-col rounded-sm border border-line">
              {RISKS.map(({ risk, label }) => (
                <li key={risk} className="flex items-center justify-between gap-4 border-b border-line px-3 py-2 text-small last:border-b-0">
                  <span className="text-ink">{label}</span>
                  <span className={preview.data.decisions[risk] === 'deny' ? 'text-danger' : 'text-ink-2'}>{WORD[preview.data.decisions[risk] ?? 'deny']}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-small text-muted">{preview.isError ? 'Could not load the preview.' : 'Loading…'}</p>}
        </div>
      </Section>

      <Section title="Tools, memory and workspace">
        <fieldset>
          <legend className="mb-2 text-label font-medium text-ink-2">Tools this employee may use (permissions still apply)</legend>
          <div className="grid gap-x-6 sm:grid-cols-2">
            {tools.map((t) => (
              <label key={t.name} className={box} title={t.description}>
                <input type="checkbox" className={check} checked={!disabledTools.includes(t.name)}
                  onChange={() => set('toolsDisabled', disabledTools.includes(t.name) ? disabledTools.filter((x) => x !== t.name) : [...disabledTools, t.name])} />
                <span className="font-mono text-label">{t.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <label className={box}>
          <input type="checkbox" className={check} checked={v('memoryEnabled')} onChange={(x) => set('memoryEnabled', x.target.checked)} />
          <span>Private memory. Off: no remember tool, and saved notes stay out of prompts and searches.</span>
        </label>
        <Field id={`${id}-wd`} label="Working directory" hint="Empty for the employee's own workspace. Must be a folder inside the data folder's workspaces.">
          <Input id={`${id}-wd`} className="font-mono" value={v('workingDir') ?? ''} onChange={(x) => set('workingDir', x.target.value.trim() || null)} />
        </Field>
      </Section>

      <Section title="Skills" hint={mine?.department.length ? `Also from the department: ${mine.department.map((s) => s.name).join(', ')}.` : undefined}>
        {library.length ? (
          <div className="grid gap-x-6 sm:grid-cols-2">
            {library.map((s) => {
              const blocked = s.untrusted && !s.reviewedAt && !curSkills.includes(s.id);
              return (
                <label key={s.id} className={box}>
                  <input type="checkbox" className={check} disabled={blocked} checked={curSkills.includes(s.id)} onChange={() => toggle(curSkills, setSkillIds, s.id)} />
                  <span>{s.name}{blocked ? <span className="text-muted"> (review it first)</span> : null}{s.enabled ? null : <span className="text-muted"> (disabled)</span>}</span>
                </label>
              );
            })}
          </div>
        ) : <p className="text-small text-muted">No skills in the library yet. Add them under Skills.</p>}
      </Section>

      <Section title="MCP servers">
        {!MCP_RUNTIMES.includes(provider) ? <p className="text-small text-ink-2"><Chip className="mr-2">{provider}</Chip>MCP not supported by this runtime. Assignments are kept for when this employee moves to Claude.</p> : null}
        {servers.length ? (
          <div className="grid gap-x-6 sm:grid-cols-2">
            {servers.map((m) => (
              <label key={m.id} className={box}>
                <input type="checkbox" className={check} checked={curMcp.includes(m.id)} onChange={() => toggle(curMcp, setMcpIds, m.id)} />
                <span>{m.name} <span className="text-muted">({m.transport}{m.enabled ? '' : ', disabled'})</span></span>
              </label>
            ))}
          </div>
        ) : <p className="text-small text-muted">No MCP servers registered. Add them under Skills.</p>}
      </Section>

      <Section title="Manage">
        <div role="group" aria-label="Manage employee" className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void exportJson()}><Download className="size-3.5" aria-hidden />Export</Button>
          <label className="btn inline-flex h-8 cursor-pointer items-center gap-2 rounded-sm border border-line-strong px-3 text-small font-medium text-ink hover:bg-surface-2">
            <Upload className="size-3.5" aria-hidden />Import
            <input type="file" accept="application/json,.json" className="sr-only" onChange={(x) => void importFile(x)} />
          </label>
          <Button size="sm" onClick={tryDuplicate} disabled={duplicate.isPending}><Copy className="size-3.5" aria-hidden />Duplicate</Button>
          {e.status !== 'archived' ? (
            <Button size="sm" onClick={() => pause.mutate()} disabled={pause.isPending}>
              {e.status === 'paused' ? <><Play className="size-3.5" aria-hidden />Resume</> : <><Pause className="size-3.5" aria-hidden />Pause</>}
            </Button>
          ) : null}
          {e.status !== 'archived' ? <Button size="sm" onClick={() => archive.mutate()} disabled={archive.isPending}><Archive className="size-3.5" aria-hidden />Archive</Button> : null}
          <Button size="sm" variant="danger" onClick={() => setDeleting(true)}><Trash2 className="size-3.5" aria-hidden />Delete</Button>
        </div>
        {deleting ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-[rgb(242_109_109/0.45)] bg-danger-soft px-3 py-2.5 text-small text-ink">
            Delete {e.name} for good? Only possible before they have any history; otherwise archive them.
            <span className="flex gap-2">
              <Button size="sm" onClick={() => setDeleting(false)}>Keep</Button>
              <Button size="sm" variant="danger" onClick={() => remove.mutate()} disabled={remove.isPending}>Delete for good</Button>
            </span>
          </div>
        ) : null}
      </Section>

      {save.isError ? <p role="alert" className="text-small text-danger">{errText(save.error)}</p> : null}
      <div className="sticky -bottom-6 -mx-6 -mb-6 flex items-center justify-between gap-4 border-t border-line bg-surface px-6 py-4">
        <p className="text-label text-muted">{dirty ? 'Unsaved changes.' : 'No changes yet.'}</p>
        <div className="flex gap-2">
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={!dirty || save.isPending} onClick={trySave}>{save.isPending ? 'Saving…' : 'Save changes'}</Button>
        </div>
      </div>

      <EscalationConfirm reasons={pending?.reasons ?? null} who={pending?.who ?? e.name} confirmLabel={pending?.label}
        busy={save.isPending || duplicate.isPending} onCancel={() => setPending(null)} onConfirm={() => pending?.run()} />
    </div>
  );
}
