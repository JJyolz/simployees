import { CLOUD_NOTICE } from '../features/settings/ConnectCliPanel';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { escalations, type ProviderId } from '@simployees/shared';
import { api, ApiError } from '../lib/api';
import { keys, useBootstrap, useProviders, useSettings, useTemplates } from '../lib/queries';
import type { EmployeeView, ProviderInfo } from '../lib/types';
import { EscalationConfirm } from './EscalationConfirm';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Field, Input, Select, Textarea } from './ui/field';
import { toast } from './ui/toast';

export const SEP = '::';
export const optionValue = (provider: string, model = '') => `${provider}${SEP}${model}`;

export function ModelOptions({ providers }: { providers: ProviderInfo[] }) {
  return (
    <>
      {providers.map((p) => {
        if (!p.available) {
          return (
            <optgroup key={p.id} label={p.label}>
              <option value={optionValue(p.id)} disabled>{p.label}: unavailable. {p.detail}</option>
            </optgroup>
          );
        }
        if (p.models.length === 0) {
          return <optgroup key={p.id} label={p.label}><option value={optionValue(p.id)}>{p.label}</option></optgroup>;
        }
        return (
          <optgroup key={p.id} label={p.label}>
            {p.models.map((m) => <option key={m} value={optionValue(p.id, m)}>{p.label} · {m}</option>)}
          </optgroup>
        );
      })}
    </>
  );
}

/** Quick Hire: exactly three required fields. Everything else is defaulted by the server. */
export function HireDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const id = useId();
  const qc = useQueryClient();
  const providers = useProviders();
  const settings = useSettings();
  const boot = useBootstrap();
  const departments = (boot.data?.departments ?? []).filter(d => !d.archivedAt);
  const [departmentId, setDepartment] = useState('');
  const templates = useTemplates();
  const [templateId, setTemplateId] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [choice, setChoice] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Preselect the default model from Settings, but only if it can actually run.
  useEffect(() => {
    if (choice || !providers.data || !settings.data) return;
    const p = providers.data.find((x) => x.id === settings.data.defaultProvider && x.available);
    if (!p) return;
    if (p.models.length === 0) setChoice(optionValue(p.id));
    else if (p.models.includes(settings.data.defaultModel)) setChoice(optionValue(p.id, settings.data.defaultModel));
  }, [choice, providers.data, settings.data]);

  const [raised, setRaised] = useState<string[] | null>(null);
  const hire = useMutation({
    mutationFn: (confirmed: boolean) => {
      const [provider, model] = choice.split(SEP) as [ProviderId, string];
      return api<EmployeeView>('POST', '/api/employees', {
        name: name.trim(), role: role.trim(), ...(departmentId ? { departmentId } : {}), provider, model: model || undefined, ...(templateId ? { templateId } : {}), ...(confirmed ? { confirmEscalation: true } : {}),
      });
    },
    onSuccess: (e) => {
      void qc.invalidateQueries({ queryKey: keys.employees });
      void qc.invalidateQueries({ queryKey: keys.bootstrap });
      toast({ tone: 'ok', title: `${e.name} joined ${e.departmentName ?? 'the company'}`, detail: 'Ready for work. Nothing runs until you assign some.' });
      setName(''); setRole(''); setDepartment(''); setTemplateId(''); setError(null);
      onOpenChange(false);
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : String(e)),
  });

  const pickTemplate = (id: string) => {
    const prev = templates.data?.find((t) => t.id === templateId);
    const next = templates.data?.find((t) => t.id === id);
    setTemplateId(id);
    // The role is still the person's own to write; a template only suggests one while it is empty or still the last suggestion.
    if (!role.trim() || role === prev?.title) setRole(next?.title ?? '');
  };
  const picked = templates.data?.find((t) => t.id === templateId);

  const ready = name.trim() !== '' && role.trim() !== '' && choice !== '';
  // why the button is dimmed, so it never looks broken
  const missing = !name.trim() && !role.trim() ? 'Add a name and a role to hire.' : !name.trim() ? 'Add a name to hire.' : !role.trim() ? 'Add a role to hire.' : choice === '' ? 'Choose a model to hire.' : null;
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!ready || hire.isPending) return;
    // some templates give more than the safe default (builder, autonomous): confirm that first
    const reasons = picked ? escalations({ permissionProfile: picked.permissionProfile, autonomy: picked.autonomy, permissions: {} }) : [];
    if (reasons.length) setRaised(reasons); else hire.mutate(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Hire an agent" description="Pick a role and model, then choose where your new hire works.">
        <EscalationConfirm reasons={raised} who={name.trim() || 'this employee'} confirmLabel="Confirm and hire" busy={hire.isPending}
          onCancel={() => setRaised(null)} onConfirm={() => { setRaised(null); hire.mutate(true); }} />
        <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
          {templates.data?.length ? (
            <Field id={`${id}-tpl`} label="Start from a template (optional)"
              hint={picked ? `${picked.department} · ${picked.permissionProfile} permissions · ${picked.autonomy}. Adds instructions and defaults you can change later.` : 'Adds instructions, a department and safe defaults.'}>
              <Select id={`${id}-tpl`} value={templateId} onChange={(e) => pickTemplate(e.target.value)}>
                <option value="">No template</option>
                {templates.data.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
              </Select>
            </Field>
          ) : null}
          <Field id={`${id}-name`} label="Name">
            <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="off" placeholder="Alex" required />
          </Field>
          <Field id={`${id}-department`} label="Department" hint="Choose an existing team or let the role or template decide.">
            <Select id={`${id}-department`} value={departmentId} onChange={e => setDepartment(e.target.value)}>
              <option value="">{picked ? 'Automatic · ' + picked.department : 'Automatic from role'}</option>
              {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-role`} label="Role" hint="What will this employee do?">
            <Textarea id={`${id}-role`} value={role} onChange={(e) => setRole(e.target.value)} maxLength={2000}
              placeholder="Senior Python engineer who builds and reviews backend services" required aria-describedby={`${id}-role-hint`} />
          </Field>
          <Field id={`${id}-model`} label="Provider and model"
            hint={providers.isError ? 'Could not load providers. Is the server running?' : undefined}>
            <Select id={`${id}-model`} value={choice} onChange={(e) => setChoice(e.target.value)} required>
              <option value="" disabled>{providers.isLoading ? 'Checking providers…' : 'Choose a model'}</option>
              {providers.data ? <ModelOptions providers={providers.data} /> : null}
            </Select>
          </Field>
          {choice.startsWith('claude-cli') ? <p role="note" className="text-label text-ink-2">{CLOUD_NOTICE}</p> : null}
          {error ? <p role="alert" className="rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-danger">{error}</p> : null}
          <div className="flex items-center justify-between gap-4 border-t border-line pt-5">
            {missing ? <p role="status" className="text-label text-ink-2">{missing}</p> : <p className="text-label text-muted">Hiring is free. No AI runs until you assign work.</p>}
            <Button type="submit" variant="primary" disabled={!ready || hire.isPending}>
              {hire.isPending ? 'Hiring…' : 'Hire agent'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
