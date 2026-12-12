import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AssignTaskDialog } from './AssignTaskDialog';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

describe('AssignTaskDialog', () => {
  it('creates a task assigned to the chosen employee', async () => {
    const calls = mockFetch({
      'GET /api/employees': [{ id: 'emp_a', name: 'Ada' }, { id: 'emp_b', name: 'Ben' }],
      'POST /api/tasks': (b: any) => ({ id: 'tsk_1', status: 'assigned', ...b }),
    });
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderWithQuery(<AssignTaskDialog open onOpenChange={onOpenChange} employeeId="emp_b" />);
    await screen.findByRole('option', { name: 'Ben' });
    expect(screen.getByLabelText('Assign to')).toHaveValue('emp_b');
    const submit = screen.getByRole('button', { name: 'Assign task' });
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText('Title'), 'Write the notes');
    await user.click(submit);
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ title: 'Write the notes', assigneeId: 'emp_b' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
