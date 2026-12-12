import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SendMessageDialog } from './SendMessageDialog';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

describe('SendMessageDialog', () => {
  it('sends a CEO message to the chosen employee', async () => {
    const calls = mockFetch({
      'GET /api/employees': [{ id: 'emp_a', name: 'Ada' }],
      'POST /api/messages': (b: any) => ({ id: 'msg_1', ...b }),
    });
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderWithQuery(<SendMessageDialog open onOpenChange={onOpenChange} recipientId="emp_a" />);
    await screen.findByRole('option', { name: 'Ada' });
    await user.type(screen.getByLabelText('Message'), 'Please message Ben.');
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ recipientId: 'emp_a', body: 'Please message Ben.' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('shows the server error in words', async () => {
    mockFetch({ 'GET /api/employees': [{ id: 'emp_a', name: 'Ada' }] });
    const user = userEvent.setup();
    renderWithQuery(<SendMessageDialog open onOpenChange={() => {}} recipientId="emp_a" />);
    await screen.findByRole('option', { name: 'Ada' });
    await user.type(screen.getByLabelText('Message'), 'Hi');
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('POST /api/messages');
  });
});
