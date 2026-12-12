import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiKeyPanel } from './ApiKeyPanel';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());
const KEY = 'sk-ant-api03-webtest-0123456789abcdef';

describe('ApiKeyPanel', () => {
  it('saves a key write-only, clears the field, and shows the configured state', async () => {
    let configured = false;
    const calls = mockFetch({
      'GET /api/secrets/anthropic': () => ({ configured, source: configured ? 'settings' : null }),
      'PUT /api/secrets/anthropic': () => { configured = true; return { configured: true, source: 'settings' }; },
    });
    renderWithQuery(<ApiKeyPanel />);
    expect(await screen.findByText('No key saved')).toBeInTheDocument();
    expect(screen.getByText(/billed by Anthropic/)).toBeInTheDocument();
    const input = screen.getByLabelText('API key');
    await userEvent.type(input, KEY);
    await userEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ apiKey: KEY });
    expect(await screen.findByText('Key saved')).toBeInTheDocument();
    expect(input).toHaveValue('');
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it('removes a saved key', async () => {
    let configured = true;
    const calls = mockFetch({
      'GET /api/secrets/anthropic': () => ({ configured, source: configured ? 'settings' : null }),
      'DELETE /api/secrets/anthropic': () => { configured = false; return { configured: false, source: null }; },
    });
    vi.stubGlobal('confirm', () => true);
    renderWithQuery(<ApiKeyPanel />);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove key' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    expect(await screen.findByText('No key saved')).toBeInTheDocument();
  });

  it('a key from the ANTHROPIC_API_KEY variable is shown as such, with nothing to remove', async () => {
    mockFetch({ 'GET /api/secrets/anthropic': { configured: true, source: 'environment' } });
    renderWithQuery(<ApiKeyPanel />);
    expect(await screen.findByText(/ANTHROPIC_API_KEY/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove key' })).not.toBeInTheDocument();
  });
});
