import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Settings } from '@simployees/shared';
import { SettingsForm } from './SettingsForm';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';

const settings: Settings = {
  maxConcurrentAgents: 2, maxStepsPerTurn: 12, turnTimeoutMs: 300000, maxThreadHops: 8, maxMessagesPerThread: 40, maxNewThreadsPerPairPerHour: 6, maxFanoutRecipients: 20,
  maxActivationsPerEmployeePerHour: 30, meetingMaxRounds: 3, meetingTimeoutMs: 900000, approvalTimeoutMs: 1800000,
  activationMaxAttempts: 3, defaultProvider: 'mock', defaultModel: 'mock', ollamaUrl: 'http://127.0.0.1:11434',
  commandAllowlist: ['node'], defaultTestCommand: ['npm', 'test'], wizardStep: 1, wizardDone: true,
};
afterEach(() => vi.unstubAllGlobals());

describe('SettingsForm', () => {
  it('shows keys set by test mode as read-only with a hint', async () => {
    mockFetch({ 'GET /api/providers': [{ id: 'mock', label: 'Mock (test)', available: true, detail: '', models: ['mock'], capabilities: {} }] });
    renderWithQuery(<SettingsForm settings={{ ...settings, overridden: ['defaultProvider', 'defaultModel'] }} />);
    expect(screen.getByLabelText('Default provider')).toBeDisabled();
    expect(screen.getByLabelText('Default model')).toBeDisabled();
    expect(screen.getAllByText('Set by test mode (simulated agents). Not saved.')).toHaveLength(2);
    expect(screen.getByLabelText('Ollama URL')).toBeEnabled();
  });

  it('names damaged settings until they are saved again, and never sends the list back', async () => {
    const calls = mockFetch({ 'GET /api/providers': [], 'PATCH /api/settings': (b: any) => ({ ...settings, ...b, overridden: [], damagedKeys: [] }) });
    renderWithQuery(<SettingsForm settings={{ ...settings, commandAllowlist: [], overridden: [], damagedKeys: ['commandAllowlist', 'maxConcurrentAgents'] }} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/damaged/i);
    expect(alert).toHaveTextContent('Allowed commands');
    expect(alert).toHaveTextContent('Agents running at once');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')!.body).not.toHaveProperty('damagedKeys');
  });

  it('SEC-3: a security note says approved commands run with no sandbox', () => {
    mockFetch({ 'GET /api/providers': [] });
    renderWithQuery(<SettingsForm settings={{ ...settings, overridden: [] }} />);
    expect(screen.getByRole('note', { name: 'Security note' })).toHaveTextContent('Approved commands run as your Windows user with no sandbox');
  });

  it('a normal run has nothing locked', () => {
    mockFetch({ 'GET /api/providers': [] });
    renderWithQuery(<SettingsForm settings={{ ...settings, overridden: [] }} />);
    expect(screen.getByLabelText('Default provider')).toBeEnabled();
    expect(screen.queryByText(/Set by test mode/)).not.toBeInTheDocument();
  });

  it('never sends the setup wizard state back (another tab may have moved it on)', async () => {
    const calls = mockFetch({ 'GET /api/providers': [], 'PATCH /api/settings': (b: any) => ({ ...settings, ...b, overridden: [] }) });
    renderWithQuery(<SettingsForm settings={{ ...settings, overridden: [] }} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const body = calls.find((c) => c.method === 'PATCH')!.body as Record<string, unknown>;
    expect(body).toHaveProperty('maxConcurrentAgents', 2);
    expect(body).not.toHaveProperty('wizardStep');
    expect(body).not.toHaveProperty('wizardDone');
  });
});
