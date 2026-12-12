import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StopAllButton } from './StopAllButton';
import { mockFetch } from '../test/fetch';
import { renderWithQuery } from '../test/render';

afterEach(() => vi.unstubAllGlobals());

describe('StopAllButton', () => {
  it('asks for confirmation, then calls POST /api/stop-all', async () => {
    const calls = mockFetch({ 'POST /api/stop-all': { stopped: 2 } });
    const user = userEvent.setup();
    renderWithQuery(<StopAllButton />);

    await user.click(screen.getByRole('button', { name: 'Stop all' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(calls).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Stop every agent' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/stop-all' });
  });

  it('does nothing when the confirmation is cancelled', async () => {
    const calls = mockFetch({ 'POST /api/stop-all': { stopped: 0 } });
    const user = userEvent.setup();
    renderWithQuery(<StopAllButton />);
    await user.click(screen.getByRole('button', { name: 'Stop all' }));
    await user.click(await screen.findByRole('button', { name: 'Keep running' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls).toHaveLength(0);
  });
});
