import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import { ExportImportPanel, ImportPreview, type ImportSummary } from './ExportImportPanel';
import { ReparentDialog } from './ReparentDialog';
import { DepartmentsPanel } from './DepartmentsPanel';
import { CompanyPanel } from './CompanyPanel';
import type { EmployeeView } from '../../lib/types';

afterEach(() => vi.unstubAllGlobals());
const emp = (id: string, name: string, extra: Partial<EmployeeView> = {}) =>
  ({ id, name, title: '', role: 'r', departmentId: 'dep_1', departmentName: 'Eng', managerId: null, status: 'active', ...extra }) as EmployeeView;
const dep = (id: string, name: string) => ({ id, name, description: '', instructions: '', managerId: null, parentId: null, budgetUsd: null, color: null, archivedAt: null, createdAt: '' });

const summary: ImportSummary = {
  mode: 'merge', departmentsToAdd: ['Eng'], employeesToAdd: ['Lead', 'Dev'], departmentsArchived: 0, employeesArchived: 0, reportingUpdates: 1,
  needsConfirm: true, departmentsKept: ['Ops'], employeesKept: ['Zed'], escalations: [{ employee: 'Lead', ref: 'Lead', permissionProfile: 'builder', autonomy: 'autonomous', reasons: ['permission profile "builder" is above standard', 'autonomy "autonomous"'] }],
};

describe('org screens', () => {
  it('shows the server error inline when a reporting line would make a loop', async () => {
    const calls = mockFetch({
      'PATCH /api/employees/a': new Response(JSON.stringify({ error: { code: 'validation', message: 'that would create a reporting loop' } }), { status: 400 }),
    });
    const onClose = vi.fn();
    renderWithQuery(<ReparentDialog employee={emp('a', 'Ada')} manager={emp('b', 'Bo', { managerId: 'a' })} onClose={onClose} />);
    expect(screen.getByText('Ada will report to Bo.')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Change reporting line' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('that would create a reporting loop');
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ managerId: 'b' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('import preview lists escalations and keeps Import disabled until they are acknowledged', async () => {
    const onConfirm = vi.fn();
    renderWithQuery(<ImportPreview summary={summary} onConfirm={onConfirm} onCancel={() => {}} />);
    const list = screen.getByRole('list', { name: 'Access escalations' });
    expect(within(list).getByText(/Lead/)).toBeInTheDocument();
    expect(list).toHaveTextContent('autonomy "autonomous"');
    expect(screen.getByText(/keep their own settings/)).toBeInTheDocument();
    const go = screen.getByRole('button', { name: 'Import organization' });
    expect(go).toBeDisabled();
    await userEvent.setup().click(screen.getByRole('checkbox'));
    expect(go).toBeEnabled();
    await userEvent.setup().click(go);
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('choosing a file previews first, then imports with confirm: true', async () => {
    const calls = mockFetch({ 'POST /api/org/import/preview': summary, 'POST /api/org/import': summary });
    const user = userEvent.setup();
    renderWithQuery(<ExportImportPanel />);
    const file = new File([JSON.stringify({ version: 1 })], 'org.json', { type: 'application/json' });
    await user.upload(screen.getByLabelText('Organization file'), file);
    expect(await screen.findByRole('list', { name: 'Access escalations' })).toBeInTheDocument();
    expect(calls.map((c) => c.url)).toEqual(['/api/org/import/preview']);
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Import organization' }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ url: '/api/org/import', body: { mode: 'merge', org: { version: 1 }, confirm: true } }));
  });

  it('archiving a department with people asks where to move them and sends moveTo', async () => {
    const calls = mockFetch({ 'POST /api/departments/dep_1/archive': {} });
    const user = userEvent.setup();
    renderWithQuery(<DepartmentsPanel departments={[dep('dep_1', 'Eng'), dep('dep_2', 'Ops')]} employees={[emp('a', 'Ada')]} />);
    await user.click(screen.getByRole('button', { name: 'Archive Eng' }));
    const dlg = screen.getByRole('dialog', { name: 'Archive Eng' });
    expect(within(dlg).getByLabelText('Move 1 employee to')).toHaveValue('dep_2');
    await user.click(within(dlg).getByRole('button', { name: 'Archive department' }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { moveTo: 'dep_2' } }));
  });

  it('ARCH-5: the company budget says it is tracking only, and where Claude spend is capped', () => {
    mockFetch({});
    renderWithQuery(<CompanyPanel company={{ name: 'Acme', instructions: '', budgetUsd: 100 } as never} />);
    const hint = screen.getByText(/Tracking only/);
    expect(hint).toHaveTextContent('never enforced');
    expect(hint).toHaveTextContent(/capped per turn attempt by an employee's or a task's budget/);
    expect(hint).toHaveTextContent('local models cost nothing');
  });
});
