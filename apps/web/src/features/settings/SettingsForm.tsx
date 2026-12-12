import { useContext, useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SettingsSchema, type Settings } from '@simployees/shared';
import { api, ApiError } from '../../lib/api';
import { keys, useProviders } from '../../lib/queries';
import type { SettingsView } from '../../lib/types';
import { Button } from '../../components/ui/button';
import { Field, Input, Select, Textarea } from '../../components/ui/field';
import { Panel } from '../../components/ui/panel';
import { toast } from '../../components/ui/toast';
import { sandboxNote } from '../approvals/noSandbox';
import { ServerContracts } from '../../lib/contracts';

type NumKey = { [K in keyof Settings]: Settings[K] extends number ? K : never }[keyof Settings];

const LIMITS: { key: NumKey; label: string; hint: string }[] = [
  { key: 'maxConcurrentAgents', label: 'Agents running at once', hint: '1 to 8. Others wait in the queue.' },
  { key: 'maxStepsPerTurn', label: 'Steps per turn', hint: 'Model calls in one turn before it stops.' },
  { key: 'turnTimeoutMs', label: 'Turn timeout (ms)', hint: '300000 is 5 minutes.' },
  { key: 'maxActivationsPerEmployeePerHour', label: 'Turns per employee per hour', hint: 'Stops runaway loops.' },
  { key: 'activationMaxAttempts', label: 'Retries per turn', hint: 'Attempts before a turn fails.' },
  { key: 'maxThreadHops', label: 'Hops per thread', hint: 'How often a thread can pass between agents.' },
  { key: 'maxMessagesPerThread', label: 'Messages per thread', hint: 'A thread closes at this count.' },
  { key: 'maxFanoutRecipients', label: 'People per CEO message', hint: 'Most people one @mention message may name. Above it, nothing is sent.' },
  { key: 'maxNewThreadsPerPairPerHour', label: 'New threads per pair per hour', hint: 'After this, an agent must reply in an existing thread.' },
  { key: 'meetingMaxRounds', label: 'Meeting rounds', hint: 'Turns each attendee gets.' },
  { key: 'meetingTimeoutMs', label: 'Meeting timeout (ms)', hint: '900000 is 15 minutes.' },
  { key: 'approvalTimeoutMs', label: 'Approval timeout (ms)', hint: 'Unanswered approvals expire.' },
];

type Draft = Record<keyof Settings, string>;

const OTHER_LABELS: Partial<Record<keyof Settings, string>> = {
  ollamaUrl: 'Ollama URL', defaultProvider: 'Default provider', defaultModel: 'Default model',
  commandAllowlist: 'Allowed commands', defaultTestCommand: 'Test command', wizardStep: 'Setup wizard step', wizardDone: 'Setup wizard done',
};
const labelOf = (k: string) => LIMITS.find((l) => l.key === k)?.label ?? OTHER_LABELS[k as keyof Settings] ?? k;

const toDraft = ({ overridden: _o, damagedKeys: _d, ...s }: SettingsView): Draft =>
  Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Array.isArray(v) ? v.join('\n') : String(v)])) as Draft;

function fromDraft(d: Draft): unknown {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(d)) {
    if (k === 'commandAllowlist') out[k] = v.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
    else if (k === 'defaultTestCommand') out[k] = v.split(/\s+/).filter(Boolean);
    else if (LIMITS.some((l) => l.key === k)) out[k] = v.trim() === '' ? NaN : Number(v);
    else if (k === 'wizardStep') out[k] = Number(v); // not on the form: kept only so the draft validates, never sent
    else if (k === 'wizardDone') out[k] = v === 'true';
    else out[k] = v.trim();
  }
  return out;
}

/** Every Settings key, checked with the shared schema before it is sent. */
export function SettingsForm({ settings }: { settings: SettingsView }) {
  const qc = useQueryClient();
  const providers = useProviders();
  const [draft, setDraft] = useState<Draft>(() => toDraft(settings));
  const [errors, setErrors] = useState<Partial<Record<keyof Settings, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  useEffect(() => setDraft(toDraft(settings)), [settings]);

  const save = useMutation({
    mutationFn: (patch: Partial<Settings>) => api<SettingsView>('PATCH', '/api/settings', patch),
    onSuccess: (s) => {
      qc.setQueryData(keys.settings, s);
      void qc.invalidateQueries({ queryKey: keys.bootstrap });
      void qc.invalidateQueries({ queryKey: keys.providers });
      setServerError(null);
      toast({ tone: 'ok', title: 'Settings saved' });
    },
    onError: (e) => setServerError(e instanceof ApiError ? e.message : String(e)),
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const parsed = SettingsSchema.safeParse(fromDraft(draft));
    if (!parsed.success) {
      const next: typeof errors = {};
      for (const i of parsed.error.issues) {
        const k = i.path[0] as keyof Settings;
        next[k] ??= i.code === 'invalid_type' ? 'Enter a whole number.' : i.message;
      }
      setErrors(next);
      document.getElementById(`set-${Object.keys(next)[0]}`)?.focus();
      return;
    }
    setErrors({});
    // the setup wizard's state is not on this form: never send back what it was when the form loaded
    const { wizardStep: _ws, wizardDone: _wd, ...patch } = parsed.data;
    save.mutate(patch);
  };

  const locked = (k: keyof Settings) => !!settings.overridden?.includes(k);
  const hint = (k: keyof Settings, text: string) => (locked(k) ? 'Set by test mode (simulated agents). Not saved.' : text);
  const bind = (k: keyof Settings) => ({
    id: `set-${k}`,
    disabled: locked(k),
    value: draft[k],
    'aria-invalid': errors[k] ? true : undefined,
    'aria-describedby': errors[k] ? `set-${k}-error` : `set-${k}-hint`,
    onChange: (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [k]: e.target.value })),
  });
  const ollamaModels = providers.data?.find((p) => p.id === 'ollama')?.models ?? [];

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-6">
      {settings.damagedKeys?.length ? (
        <p role="alert" className="rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-danger">
          {settings.damagedKeys.length === 1 ? 'This stored setting was' : 'These stored settings were'} damaged and could not be read:{' '}
          <strong>{settings.damagedKeys.map(labelOf).join(', ')}</strong>. Simployees is using the safest value for each
          (no allowed commands, the lowest limits) or the default. Check the values below and save to repair them.
        </p>
      ) : null}
      <Panel title="Ollama and defaults">
        <div className="grid gap-5 md:grid-cols-3">
          <Field id="set-ollamaUrl" label="Ollama URL" error={errors.ollamaUrl} hint="Where Ollama listens on this computer.">
            <Input {...bind('ollamaUrl')} className="font-mono text-small" spellCheck={false} />
          </Field>
          <Field id="set-defaultProvider" label="Default provider" error={errors.defaultProvider} hint={hint('defaultProvider', 'Preselected when you hire.')}>
            <Select {...bind('defaultProvider')}>
              {(providers.data ?? [{ id: settings.defaultProvider, label: settings.defaultProvider }]).map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </Select>
          </Field>
          <Field id="set-defaultModel" label="Default model" error={errors.defaultModel} hint={hint('defaultModel', 'Must be pulled in Ollama.')}>
            <Input {...bind('defaultModel')} list="ollama-models" className="font-mono text-small" spellCheck={false} />
          </Field>
          <datalist id="ollama-models">{ollamaModels.map((m) => <option key={m} value={m} />)}</datalist>
        </div>
      </Panel>

      <Panel title="Limits">
        <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {LIMITS.map((l) => (
            <Field key={l.key} id={`set-${l.key}`} label={l.label} error={errors[l.key]} hint={l.hint}>
              <Input {...bind(l.key)} inputMode="numeric" className="font-mono text-small" />
            </Field>
          ))}
        </div>
        <div className="mt-5 max-w-[480px] space-y-5">
          <Field id="set-commandAllowlist" label="Allowed commands" error={errors.commandAllowlist} hint="One per line. Agents can run only these programs.">
            <Textarea {...bind('commandAllowlist')} className="min-h-32 font-mono text-small" spellCheck={false} />
          </Field>
          <Field id="set-defaultTestCommand" label="Test command" error={errors.defaultTestCommand} hint="One argument per line, e.g. npm and test. Agents' run_tests runs exactly this.">
            <Textarea {...bind('defaultTestCommand')} className="min-h-20 font-mono text-small" spellCheck={false} />
          </Field>
          <p role="note" aria-label="Security note" className="rounded-sm border border-line bg-bg-sunken px-3 py-2 text-small text-ink-2">
            <strong className="font-medium text-ink">Security note.</strong> <SecurityNote />
          </p>
        </div>
      </Panel>

      <div className="flex items-center gap-4">
        <Button type="submit" variant="secondary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save settings'}</Button>
        {Object.keys(errors).length ? <p role="status" className="text-small text-danger">{Object.keys(errors).length} field{Object.keys(errors).length === 1 ? '' : 's'} need fixing.</p> : null}
        {serverError ? <p role="alert" className="text-small text-danger">The server refused: {serverError}</p> : null}
      </div>
    </form>
  );
}

type Isolation = { available: boolean; mechanism: string | null; reason: string | null; checkedAt: string };

/** P0 item 3: what the server says about the OS sandbox; an older server that does not say keeps the old warning. */
function SecurityNote() {
  const isolation = useContext(ServerContracts).isolation;
  const detail = useQuery({ queryKey: ['isolation'], queryFn: () => api<Isolation>('GET', '/api/isolation'), enabled: isolation !== undefined, retry: false });
  if (isolation === undefined) {
    return <>{sandboxNote(undefined)} Simployees checks every tool use against the employee's permissions and asks you first, but these are app rules, not an operating-system sandbox.</>;
  }
  return <>
    {sandboxNote(isolation)} Simployees also checks every tool use against the employee's permissions and asks you first.
    {isolation === false && detail.data?.reason ? <span className="mt-1 block text-danger">Why: {detail.data.reason}</span> : null}
  </>;
}
