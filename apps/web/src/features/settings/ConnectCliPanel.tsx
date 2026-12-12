import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { keys } from '../../lib/queries';
import { Button } from '../../components/ui/button';
import { Chip } from '../../components/ui/chip';
import { Field, Input, Select } from '../../components/ui/field';
import { Panel } from '../../components/ui/panel';

/**
 * Settings › Providers › Connect CLI (private trial). Off by default. Simployees never signs in for you, never reads
 * credentials and never logs your CLI out: you sign in to the CLI yourself, in a terminal.
 */
interface Status {
  label: string; enabled: boolean; gates: string[];
  detection: { installed: boolean; version: string | null; compatible: boolean; missingFlags: string[]; reason: string | null; next: string | null } | null;
  signIn: { loggedIn: boolean; method: string | null; provider: string | null; plan: string | null; ok: boolean; reason: string | null; next: string | null } | null;
  checkedAt: string | null; version: string | null;
  consent: { cloud: boolean; sharedPlan: boolean; extraUsageOff: boolean; at: string } | null;
  caps: { maxCalls: number; maxMinutes: number }; used: { calls: number; minutes: number }; remaining: { calls: number; minutes: number };
  paused: { kind: 'quota'; at: string; message: string } | null; lastModel: string | null; busy: boolean; dataNotice: string;
}
interface Connector { id: string; label: string; implemented: boolean; status: Status | null; unavailable: string | null }
interface TestResult { ok: boolean; model: string | null; ms: number; failure: string | null; message: string | null; reply: string | null }

export const CLOUD_NOTICE = 'Runs on your Claude plan through the Claude Code CLI on this computer: what this employee works on is sent to Anthropic in the cloud and uses your plan limits.';

export function ConnectCliPanel() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['connectors'], queryFn: () => api<Connector[]>('GET', '/api/connectors') });
  const [which, setWhich] = useState('claude-cli');
  const [consent, setConsent] = useState({ cloud: false, sharedPlan: false, extraUsageOff: false });
  const [caps, setCaps] = useState({ maxCalls: 10, maxMinutes: 15 });
  const [preview, setPreview] = useState<{ system: string; prompt: string } | null>(null);
  const [test, setTest] = useState<TestResult | null>(null);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['connectors'] }); void qc.invalidateQueries({ queryKey: keys.providers }); };
  const post = (path: string, body: unknown = {}) => api<Status>('POST', `/api/connectors/claude-cli/${path}`, body);
  const check = useMutation({ mutationFn: () => post('check'), onSettled: refresh });
  const connect = useMutation({ mutationFn: () => post('connect', { consent, caps }), onSettled: refresh });
  const disconnect = useMutation({ mutationFn: () => post('disconnect'), onSettled: () => { setTest(null); setPreview(null); setConsent({ cloud: false, sharedPlan: false, extraUsageOff: false }); refresh(); } });
  const resume = useMutation({ mutationFn: () => post('resume'), onSettled: refresh });
  const loadPreview = useMutation({ mutationFn: () => api<{ system: string; prompt: string }>('GET', '/api/connectors/claude-cli/preview'), onSuccess: setPreview });
  const send = useMutation({ mutationFn: () => api<TestResult>('POST', '/api/connectors/claude-cli/test', { send: true }), onSuccess: setTest, onSettled: refresh });
  const err = [check, connect, disconnect, resume, send, loadPreview].find((m) => m.isError)?.error;
  const c = list.data?.find((x) => x.id === which);
  const s = c?.status ?? null;
  const allConsent = consent.cloud && consent.sharedPlan && consent.extraUsageOff;
  return (
    <Panel title="Connect CLI · private trial">
      <div className="flex max-w-[640px] flex-col gap-4 text-small">
        <Field id="cli-which" label="Command-line connector">
          <Select id="cli-which" value={which} onChange={(e) => { setWhich(e.target.value); setPreview(null); setTest(null); }}>
            {(list.data ?? []).map((x) => <option key={x.id} value={x.id} disabled={!x.implemented}>{x.label}{x.implemented ? '' : ` (${x.unavailable})`}</option>)}
          </Select>
        </Field>
        {list.isError ? <p role="alert" className="text-danger">Could not load connectors.</p> : null}
        {c && !s ? <p role="status" className="text-ink-2">{c.unavailable}</p> : null}
        {s ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Chip tone={s.enabled && !s.paused ? 'good' : 'bad'}>{s.paused ? 'Paused' : s.enabled ? 'Connected' : 'Off'}</Chip>
              {s.version ? <span className="text-label text-muted">Claude Code {s.version}</span> : null}
              {s.lastModel ? <span className="text-label text-muted">Last model reported: <span className="font-mono">{s.lastModel}</span></span> : null}
            </div>
            <p className="rounded-sm border border-line bg-bg-sunken px-3 py-2 text-ink-2">{s.dataNotice} Only a Claude plan sign-in is accepted. Check that paid extra usage is off in Claude before connecting. Claude Code may include your account email in model context, and it could appear in generated work.</p>
            {s.gates.length ? <ul role="alert" aria-label="Not available here" className="list-disc pl-5 text-danger">{s.gates.map((g) => <li key={g}>{g}</li>)}</ul> : null}
            <section aria-label="Installation and sign-in" className="flex flex-col gap-2">
              <div><Button onClick={() => check.mutate()} disabled={check.isPending}>{check.isPending ? 'Checking…' : 'Check installation and sign-in'}</Button></div>
              {s.detection ? (
                <p className={s.detection.compatible ? 'text-ink-2' : 'text-danger'}>
                  {s.detection.compatible ? `Installed and compatible (Claude Code ${s.detection.version}).` : `${s.detection.reason} ${s.detection.next}`}
                </p>
              ) : <p className="text-muted">Not checked yet. Checking starts the CLI only to read its version and sign-in status; no model is called.</p>}
              {s.signIn ? (
                <p className={s.signIn.ok ? 'text-ink-2' : 'text-danger'}>
                  {s.signIn.ok ? `Signed in with a Claude ${planName(s.signIn.plan)} plan.` : `${s.signIn.reason} ${s.signIn.next}`}
                </p>
              ) : null}
              <p className="text-label text-muted">To sign in or switch accounts, open a terminal and run <code className="font-mono">claude auth login</code>. Simployees never handles your sign-in.</p>
            </section>
            {s.paused ? (
              <div role="alert" className="rounded-sm border border-danger px-3 py-2">
                <p className="text-danger">{s.paused.message} Work is kept. Resume when your plan limit has reset.</p>
                <Button className="mt-2" onClick={() => resume.mutate()} disabled={resume.isPending}>Resume</Button>
              </div>
            ) : null}
            {!s.enabled ? (
              <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); connect.mutate(); }}>
                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-1 font-medium text-ink">Before connecting</legend>
                  {([
                    ['cloud', 'I understand that what connected employees work on is sent to Anthropic in the cloud.'],
                    ['sharedPlan', 'I understand that calls use my own Claude plan limits, shared with my own Claude use.'],
                    ['extraUsageOff', 'I confirm that paid extra usage is turned off for my Claude account. Simployees cannot check this.'],
                  ] as const).map(([k, text]) => (
                    <label key={k} className="flex items-start gap-2">
                      <input type="checkbox" className="mt-1" checked={consent[k]} onChange={(e) => setConsent({ ...consent, [k]: e.target.checked })} />
                      <span>{text}</span>
                    </label>
                  ))}
                </fieldset>
                <div className="grid grid-cols-2 gap-2">
                  <Field id="cli-calls" label="Call cap for this trial"><Input id="cli-calls" type="number" min={1} max={500} value={caps.maxCalls} onChange={(e) => setCaps({ ...caps, maxCalls: Number(e.target.value) })} /></Field>
                  <Field id="cli-minutes" label="Time cap (minutes)"><Input id="cli-minutes" type="number" min={1} max={600} value={caps.maxMinutes} onChange={(e) => setCaps({ ...caps, maxMinutes: Number(e.target.value) })} /></Field>
                </div>
                <div><Button type="submit" variant="primary" disabled={!allConsent || connect.isPending || s.gates.length > 0}>Connect</Button></div>
              </form>
            ) : (
              <section aria-label="Connected" className="flex flex-col gap-2">
                <p className="text-ink-2">Used {s.used.calls} of {s.caps.maxCalls} calls and {s.used.minutes} of {s.caps.maxMinutes} minutes. One call runs at a time. Choose it per employee in Studio; nobody is moved automatically.</p>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => loadPreview.mutate()} disabled={loadPreview.isPending}>Preview the test request</Button>
                  <Button variant="danger" onClick={() => disconnect.mutate()} disabled={disconnect.isPending}>{s.busy ? 'Disconnect and stop the running call' : 'Disconnect'}</Button>
                </div>
                {preview ? (
                  <div aria-label="Test request preview" className="flex flex-col gap-2 rounded-sm border border-line p-3">
                    <p className="text-label text-muted">Exactly this is sent to Claude Code (one call, counted against your caps):</p>
                    <pre className="whitespace-pre-wrap break-words font-mono text-label text-ink-2">{preview.system}{'\n\n'}{preview.prompt}</pre>
                    <div><Button variant="primary" onClick={() => send.mutate()} disabled={send.isPending}>{send.isPending ? 'Waiting for Claude Code…' : 'Send this test'}</Button></div>
                  </div>
                ) : null}
                {test ? (
                  <p role="status" className={test.ok ? 'text-ink-2' : 'text-danger'}>
                    {test.ok ? `Test passed in ${(test.ms / 1000).toFixed(1)} s${test.model ? ` · model ${test.model}` : ''}. Reply: ${test.reply}` : `Test failed: ${test.message}`}
                  </p>
                ) : null}
              </section>
            )}
          </>
        ) : null}
        {err ? <p role="alert" className="text-danger">{err instanceof ApiError ? err.message : String(err)}</p> : null}
      </div>
    </Panel>
  );
}

const planName = (p: string | null) => (p ? p[0]!.toUpperCase() + p.slice(1) : '');
