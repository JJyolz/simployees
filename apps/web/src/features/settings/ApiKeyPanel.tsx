import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { keys } from '../../lib/queries';
import { Field, Input } from '../../components/ui/field';
import { Button } from '../../components/ui/button';
import { Chip } from '../../components/ui/chip';
import { Panel } from '../../components/ui/panel';
import { toast } from '../../components/ui/toast';
import { errText } from '../skills/SkillDialogs';

interface KeyStatus { configured: boolean; source: 'settings' | 'environment' | null }
const statusKey = ['secrets', 'anthropic'] as const;

/** Write-only: the key goes to the server once and is never shown or returned again; only whether one is configured. */
export function ApiKeyPanel() {
  const qc = useQueryClient();
  const [key, setKey] = useState('');
  const status = useQuery({ queryKey: statusKey, queryFn: () => api<KeyStatus>('GET', '/api/secrets/anthropic') });
  const done = (s: KeyStatus) => {
    qc.setQueryData(statusKey, s);
    void qc.invalidateQueries({ queryKey: keys.providers });
  };
  const save = useMutation({
    mutationFn: (apiKey: string) => api<KeyStatus>('PUT', '/api/secrets/anthropic', { apiKey }),
    onSuccess: (s) => { setKey(''); done(s); toast({ tone: 'ok', title: 'Anthropic API key saved' }); },
  });
  const remove = useMutation({
    mutationFn: () => api<KeyStatus>('DELETE', '/api/secrets/anthropic'),
    onSuccess: (s) => { done(s); toast({ tone: 'ok', title: 'Anthropic API key removed' }); },
    onError: (e) => toast({ tone: 'error', title: 'Could not remove the key', detail: errText(e) }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (key.trim() && !save.isPending) save.mutate(key.trim());
  };
  const s = status.data;
  return (
    <Panel title="Anthropic API key">
      <div className="flex max-w-[560px] flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
          {s ? <Chip tone={s.configured ? 'good' : 'neutral'}>{s.configured ? 'Key saved' : 'No key saved'}</Chip> : null}
          {s?.source === 'environment' ? <span className="text-small text-ink-2">Using the ANTHROPIC_API_KEY variable of the server process.</span> : null}
          {s?.source === 'settings'
            ? <Button size="sm" variant="quiet" disabled={remove.isPending} onClick={() => { if (confirm('Remove the saved Anthropic API key? Claude employees stop working until you add one.')) remove.mutate(); }}>Remove key</Button>
            : null}
        </div>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field id="anthropic-key" label="API key" error={save.isError ? errText(save.error) : undefined}
            hint="For Claude employees. Stored on this computer only (data/secrets.json) and never shown again. Claude usage is billed by Anthropic to the key's account.">
            <Input id="anthropic-key" type="password" autoComplete="off" spellCheck={false} placeholder="sk-ant-…" value={key}
              onChange={(e) => setKey(e.target.value)} aria-describedby={save.isError ? 'anthropic-key-error' : 'anthropic-key-hint'} aria-invalid={save.isError || undefined} />
          </Field>
          <div><Button type="submit" variant="secondary" disabled={!key.trim() || save.isPending}>{s?.configured ? 'Replace key' : 'Save key'}</Button></div>
        </form>
      </div>
    </Panel>
  );
}
