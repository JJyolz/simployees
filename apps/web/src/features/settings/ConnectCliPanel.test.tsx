import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import { ConnectCliPanel } from './ConnectCliPanel';

afterEach(() => vi.unstubAllGlobals());

const base = {
  label: 'Claude Code CLI (your Claude plan)', enabled: false, gates: [], detection: null, signIn: null, checkedAt: null, version: null, consent: null,
  caps: { maxCalls: 0, maxMinutes: 0 }, used: { calls: 0, minutes: 0 }, remaining: { calls: 0, minutes: 0 }, paused: null, lastModel: null, busy: false,
  dataNotice: 'Everything Simployees sends in a call is processed by Anthropic in the cloud and counts against your Claude plan limits.',
};
const checked = { ...base, detection: { installed: true, version: '2.1.346', compatible: true, missingFlags: [], reason: null, next: null }, signIn: { loggedIn: true, method: 'claude.ai', provider: 'firstParty', plan: 'pro', ok: true, reason: null, next: null }, version: '2.1.346' };
const list = (status: unknown) => [
  { id: 'claude-cli', label: 'Claude Code CLI', implemented: true, status, unavailable: null },
  { id: 'codex-cli', label: 'Codex CLI', implemented: false, status: null, unavailable: 'Not supported yet.' },
];

describe('Settings › Providers › Connect CLI', () => {
  it('off by default; cloud use is stated; Codex is listed but not selectable; connect needs all three confirmations', async () => {
    let state: unknown = base;
    const calls = mockFetch({
      'GET /api/connectors': () => list(state),
      'POST /api/connectors/claude-cli/check': () => { state = checked; return checked; },
      'POST /api/connectors/claude-cli/connect': (b: any) => { state = { ...checked, enabled: true, consent: { ...b.consent, at: 'now' }, caps: b.caps, remaining: { calls: b.caps.maxCalls, minutes: b.caps.maxMinutes } }; return state; },
    });
    const user = userEvent.setup();
    renderWithQuery(<ConnectCliPanel />);
    expect(await screen.findByText('Off')).toBeInTheDocument();
    expect(screen.getByText(/processed by Anthropic in the cloud/)).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Codex CLI \(Not supported yet\.\)/ })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Check installation and sign-in' }));
    expect(await screen.findByText('Signed in with a Claude Pro plan.')).toBeInTheDocument();
    expect(screen.getByText(/claude auth login/)).toBeInTheDocument();
    const connect = screen.getByRole('button', { name: 'Connect' });
    expect(connect).toBeDisabled();
    for (const box of screen.getAllByRole('checkbox').slice(0, 2)) await user.click(box);
    expect(connect).toBeDisabled(); // the extra-usage confirmation is still missing
    await user.click(screen.getAllByRole('checkbox')[2]!);
    await user.clear(screen.getByLabelText('Call cap for this trial')); await user.type(screen.getByLabelText('Call cap for this trial'), '4');
    await user.click(connect);
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith('/connect'))!.body).toEqual({ consent: { cloud: true, sharedPlan: true, extraUsageOff: true }, caps: { maxCalls: 4, maxMinutes: 15 } });
  });

  it('the test request is previewed first and sent only on a second, explicit click', async () => {
    const connected = { ...checked, enabled: true, caps: { maxCalls: 4, maxMinutes: 15 } };
    const calls = mockFetch({
      'GET /api/connectors': list(connected),
      'GET /api/connectors/claude-cli/preview': { system: 'SYSTEM TEXT', prompt: 'PROMPT TEXT' },
      'POST /api/connectors/claude-cli/test': { ok: true, model: 'claude-x', ms: 2100, failure: null, message: null, reply: 'ready' },
    });
    const user = userEvent.setup();
    renderWithQuery(<ConnectCliPanel />);
    await user.click(await screen.findByRole('button', { name: 'Preview the test request' }));
    const pv = await screen.findByLabelText('Test request preview');
    expect(pv).toHaveTextContent('SYSTEM TEXT');
    expect(pv).toHaveTextContent('PROMPT TEXT');
    expect(calls.some((c) => c.url.endsWith('/test'))).toBe(false);
    await user.click(within(pv).getByRole('button', { name: 'Send this test' }));
    expect(await screen.findByText(/Test passed in 2.1 s · model claude-x\. Reply: ready/)).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith('/test'))!.body).toEqual({ send: true });
  });

  it('quota pause, refusals with next steps, gates, and disconnect', async () => {
    let state: any = { ...checked, enabled: true, paused: { kind: 'quota', at: 'now', message: 'Your Claude plan usage limit was reached.' }, busy: true };
    mockFetch({
      'GET /api/connectors': () => list(state),
      'POST /api/connectors/claude-cli/resume': () => { state = { ...state, paused: null }; return state; },
      'POST /api/connectors/claude-cli/disconnect': () => { state = { ...state, enabled: false, busy: false }; return state; },
    });
    const user = userEvent.setup();
    renderWithQuery(<ConnectCliPanel />);
    expect(await screen.findByText(/usage limit was reached\. Work is kept/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    await user.click(await screen.findByRole('button', { name: 'Disconnect and stop the running call' }));
    expect(await screen.findByText('Off')).toBeInTheDocument();
    // a reconnect needs the confirmations again
    for (const box of await screen.findAllByRole('checkbox')) expect(box).not.toBeChecked();
  });

  it('a refused sign-in and a gate are shown in plain words', async () => {
    mockFetch({ 'GET /api/connectors': list({ ...base, gates: ['Simployees is reachable from other computers.'], signIn: { loggedIn: true, method: 'api_key', provider: 'firstParty', plan: null, ok: false, reason: 'The CLI signs in with an API key, which can bill API usage.', next: 'Run "claude auth login".' }, detection: checked.detection }) });
    renderWithQuery(<ConnectCliPanel />);
    expect(await screen.findByText(/signs in with an API key.*claude auth login/)).toBeInTheDocument();
    expect(screen.getByRole('alert', { name: 'Not available here' })).toHaveTextContent('reachable from other computers');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
  });
});
