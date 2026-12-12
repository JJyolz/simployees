import { useEffect, useId, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AUTONOMIES, escalations, type ProviderId } from '@simployees/shared';
import { ShieldAlert, Sparkles } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { keys, useProviders, useSettings } from '../../lib/queries';
import type { EmployeeView, HireProposalView } from '../../lib/types';
import { ModelOptions, optionValue, SEP } from '../../components/HireDialog';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Field, Input, Select, Textarea } from '../../components/ui/field';
import { toast } from '../../components/ui/toast';

const errText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));
const PROFILES = ['readonly', 'standard', 'builder'] as const;
const PROFILE_LABEL = { readonly: 'Read-only', standard: 'Standard', builder: 'Builder' } as const;
const AUTONOMY_LABEL = { manual: 'Manual', assisted: 'Assisted', autonomous: 'Autonomous' } as const;
type Draft = Omit<HireProposalView, 'escalated' | 'reasons' | 'unknownSkills' | 'skills' | 'departmentId'> & { skillIds: string[] };

/**
 * Hire with AI: describe the person, the default model proposes a profile, you edit it and hire. Anything above the
 * safe default (builder profile, autonomous) is highlighted and needs an explicit tick before the Hire button works.
 * Asking for a proposal creates nothing; hiring uses the normal hire request.
 */
export function HireWithAiDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const id = useId();
  const qc = useQueryClient();
  const providers = useProviders();
  const settings = useSettings();
  const [description, setDescription] = useState('');
  const [proposal, setProposal] = useState<HireProposalView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [choice, setChoice] = useState('');
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    if (choice || !providers.data || !settings.data) return;
    const p = providers.data.find((x) => x.id === settings.data.defaultProvider && x.available);
    if (!p) return;
    if (p.models.length === 0) setChoice(optionValue(p.id));
    else if (p.models.includes(settings.data.defaultModel)) setChoice(optionValue(p.id, settings.data.defaultModel));
  }, [choice, providers.data, settings.data]);

  const reset = () => { setDescription(''); setProposal(null); setDraft(null); setAccepted(false); propose.reset(); hire.reset(); };
  const close = (o: boolean) => { if (!o) reset(); onOpenChange(o); };

  const propose = useMutation({
    mutationFn: () => api<HireProposalView>('POST', '/api/hire/propose', { description: description.trim() }),
    onSuccess: (p) => {
      setProposal(p);
      setAccepted(false);
      const { escalated: _e, reasons: _r, unknownSkills: _u, skills: _s, departmentId: _d, matchedSkills, ...rest } = p;
      setDraft({ ...rest, matchedSkills, skillIds: matchedSkills.map((s) => s.id) });
    },
  });

  const hire = useMutation({
    mutationFn: () => {
      const d = draft!;
      const [provider, model] = choice.split(SEP) as [ProviderId, string];
      return api<EmployeeView>('POST', '/api/employees', {
        name: d.name.trim(), role: d.role.trim(), provider, model: model || undefined, title: d.title.trim(), instructions: d.instructions,
        permissionProfile: d.permissionProfile, autonomy: d.autonomy, ...(d.department.trim() ? { departmentName: d.department.trim() } : {}),
        skillIds: d.skillIds, ...(raised.length ? { confirmEscalation: true } : {}),
      });
    },
    onSuccess: (e) => {
      void qc.invalidateQueries({ queryKey: keys.employees });
      void qc.invalidateQueries({ queryKey: keys.bootstrap });
      toast({ tone: 'ok', title: `${e.name} joined ${e.departmentName ?? 'the company'}`, detail: 'Ready for work. Nothing runs until you assign some.' });
      close(false);
    },
  });

  // Escalations are worked out again from the edited values, so lowering the profile clears the tick requirement.
  const raised = draft ? escalations({ permissionProfile: draft.permissionProfile, autonomy: draft.autonomy, permissions: {} }) : [];
  // other reasons from the server (e.g. a custom profile downgraded to standard) stay flagged too
  const notes = (proposal?.reasons ?? []).filter((r) => !/^(Builder profile|Autonomous)/.test(r));
  const flagged = [...raised, ...notes];
  const needsTick = flagged.length > 0;
  const flaggedKey = flagged.join('|');
  useEffect(() => setAccepted(false), [flaggedKey]); // a new escalation needs a new tick
  const ready = !!draft && draft.name.trim() !== '' && draft.role.trim() !== '' && choice !== '' && (!needsTick || accepted);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const hi = (on: boolean) => (on ? 'border-[var(--act-awaiting-approval)]' : '');

  const ask = (ev: FormEvent) => { ev.preventDefault(); if (description.trim() && !propose.isPending) propose.mutate(); };
  const submit = (ev: FormEvent) => { ev.preventDefault(); if (ready && !hire.isPending) hire.mutate(); };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent size="lg" title="Hire with AI" description="Describe who you need. The default model suggests a profile; you check and change it before anyone is hired.">
        <div className="flex flex-col gap-6">
          <form onSubmit={ask} className="flex flex-col gap-3" noValidate>
            <Field id={`${id}-desc`} label="Who do you need?">
              <Textarea id={`${id}-desc`} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000}
                placeholder="Someone who tests our web app before each release and writes clear bug reports" />
            </Field>
            {propose.isError ? <p role="alert" className="text-small text-danger">{errText(propose.error)}</p> : null}
            <div className="flex justify-end">
              <Button type="submit" disabled={!description.trim() || propose.isPending}>
                <Sparkles className="size-4" aria-hidden />{propose.isPending ? 'Asking the model…' : proposal ? 'Ask again' : 'Suggest a profile'}
              </Button>
            </div>
          </form>

          {draft ? (
            <form onSubmit={submit} aria-label="Proposal" className="flex flex-col gap-4 border-t border-line pt-5" noValidate>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id={`${id}-name`} label="Name"><Input id={`${id}-name`} value={draft.name} onChange={(e) => set('name', e.target.value)} maxLength={60} /></Field>
                <Field id={`${id}-title`} label="Title"><Input id={`${id}-title`} value={draft.title} onChange={(e) => set('title', e.target.value)} /></Field>
              </div>
              <Field id={`${id}-role`} label="Role"><Textarea id={`${id}-role`} value={draft.role} onChange={(e) => set('role', e.target.value)} maxLength={2000} /></Field>
              <Field id={`${id}-instr`} label="Instructions"><Textarea id={`${id}-instr`} value={draft.instructions} onChange={(e) => set('instructions', e.target.value)} /></Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field id={`${id}-dep`} label="Department" hint={proposal?.departmentId ? 'Existing department.' : 'Created when you hire.'}>
                  <Input id={`${id}-dep`} value={draft.department} onChange={(e) => set('department', e.target.value)} maxLength={80} />
                </Field>
                <Field id={`${id}-perm`} label="Permission profile">
                  <Select id={`${id}-perm`} className={hi(draft.permissionProfile === 'builder')} value={draft.permissionProfile}
                    onChange={(e) => set('permissionProfile', e.target.value as Draft['permissionProfile'])}>
                    {PROFILES.map((p) => <option key={p} value={p}>{PROFILE_LABEL[p]}</option>)}
                  </Select>
                </Field>
                <Field id={`${id}-auto`} label="Autonomy">
                  <Select id={`${id}-auto`} className={hi(draft.autonomy === 'autonomous')} value={draft.autonomy}
                    onChange={(e) => set('autonomy', e.target.value as Draft['autonomy'])}>
                    {AUTONOMIES.map((a) => <option key={a} value={a}>{AUTONOMY_LABEL[a]}</option>)}
                  </Select>
                </Field>
              </div>
              <Field id={`${id}-model`} label="Provider and model">
                <Select id={`${id}-model`} value={choice} onChange={(e) => setChoice(e.target.value)}>
                  <option value="" disabled>Choose a model</option>
                  {providers.data ? <ModelOptions providers={providers.data} /> : null}
                </Select>
              </Field>
              <fieldset>
                <legend className="mb-2 text-label font-medium text-ink-2">Skills from your library</legend>
                {draft.matchedSkills.length ? draft.matchedSkills.map((s) => (
                  <label key={s.id} className="flex items-center gap-2.5 py-1 text-small text-ink">
                    <input type="checkbox" className="size-4 accent-[var(--action)]" checked={draft.skillIds.includes(s.id)}
                      onChange={() => set('skillIds', draft.skillIds.includes(s.id) ? draft.skillIds.filter((x) => x !== s.id) : [...draft.skillIds, s.id])} />
                    {s.name}
                  </label>
                )) : <p className="text-small text-muted">None suggested from the library.</p>}
                {proposal?.unknownSkills.length ? <p className="mt-1 text-label text-muted">Also suggested, not in your library: {proposal.unknownSkills.join(', ')}.</p> : null}
              </fieldset>

              {needsTick ? (
                <div role="alert" aria-label="Escalations" className="flex flex-col gap-3 rounded-sm border border-[var(--act-awaiting-approval)] bg-bg-sunken px-4 py-3">
                  <p className="flex items-center gap-2 text-small font-medium text-ink">
                    <ShieldAlert className="size-4 text-[var(--act-awaiting-approval)]" aria-hidden />{raised.length ? 'More access than the safe default' : 'Check this proposal'}
                  </p>
                  <ul className="flex list-disc flex-col gap-1 pl-5 text-small text-ink-2">{flagged.map((r) => <li key={r}>{r}</li>)}</ul>
                  <label className="flex items-center gap-2.5 text-small text-ink">
                    <input type="checkbox" className="size-4 accent-[var(--action)]" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
                    I have checked this and want to hire with these settings
                  </label>
                </div>
              ) : null}
              {hire.isError ? <p role="alert" className="text-small text-danger">{errText(hire.error)}</p> : null}
              <div className="flex items-center justify-between gap-4 border-t border-line pt-4">
                <p className="text-label text-muted">Nothing is hired until you press Hire.</p>
                <Button type="submit" variant="primary" disabled={!ready || hire.isPending}>{hire.isPending ? 'Hiring…' : `Hire ${draft.name.trim() || 'agent'}`}</Button>
              </div>
            </form>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
