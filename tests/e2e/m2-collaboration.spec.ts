import { expect, test, type Page } from '@playwright/test';

// Milestone 2 acceptance path. The server runs the mock runtime with tests/e2e/fixtures/two-agents.json:
// Ada (task) → messages Ben → Ben writes notes.md (needs approval) → Ben tells Ada → Ada reports completion.
const shot = (name: string) => `tests/e2e/screenshots/${name}.png`;

async function hire(page: Page, name: string, role: string) {
  await page.getByRole('button', { name: 'Hire Agent' }).click();
  const dlg = page.getByRole('dialog', { name: 'Hire an agent' });
  await dlg.getByLabel('Name').fill(name);
  await dlg.getByLabel('Role').fill(role);
  await dlg.getByLabel('Provider and model').selectOption('mock::mock');
  await dlg.getByRole('button', { name: 'Hire agent' }).click();
  await expect(dlg).toBeHidden();
  await expect(page.getByRole('button', { name: `Open ${name}` })).toBeVisible();
}

async function apiGet<T>(page: Page, path: string): Promise<T> {
  return page.evaluate(async (p) => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    const res = await fetch(p, { headers: { 'x-simployees-token': token } });
    return res.json();
  }, path) as Promise<T>;
}

test('two agents collaborate, the CEO approves, and Stop stops a running agent', async ({ page }) => {
  await page.goto('/employees');
  // The mock runtime is simulated work, and the app says so everywhere.
  await expect(page.getByText('TEST MODE — simulated agents')).toBeVisible();
  await hire(page, 'Ada', 'Product manager who plans launches');
  await hire(page, 'Ben', 'Technical writer who writes documentation');

  // The CEO assigns Ada a task.
  await page.getByRole('button', { name: 'Assign a task to Ada' }).click();
  const assign = page.getByRole('dialog', { name: 'Assign a task' });
  await assign.getByLabel('Title').fill('Prepare the launch notes');
  await assign.getByLabel('Details').fill('A short checklist in notes.md.');
  await assign.getByRole('button', { name: 'Assign task' }).click();
  await expect(assign).toBeHidden();

  // Ada messages Ben; the feed shows it as an agent row, sender → recipient, with the body.
  const feed = page.getByRole('list', { name: 'Live activity' });
  const a2b = feed.getByRole('listitem').filter({ hasText: 'Ada → Ben' });
  await expect(a2b.first()).toContainText('please write notes.md');
  await expect(a2b.first()).toContainText('Agent');
  await expect(a2b.first()).toContainText('SIMULATED');
  await expect(page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Open Ada' }) })).toContainText('SIMULATED');
  await expect(feed.getByRole('listitem').filter({ hasText: 'CEO' }).first()).toBeVisible();

  // Ben's write_file needs the CEO: an approval toast with Approve / Deny and a note.
  const ask = page.getByRole('group', { name: 'Approval request from Ben' });
  await expect(ask).toContainText('notes.md');
  await expect(feed.getByRole('listitem').filter({ hasText: 'write_file' }).first()).toContainText('Tool');
  await ask.getByLabel('Note (optional)').fill('Fine, go ahead.');
  await page.screenshot({ path: shot('m2-approval-toast'), animations: 'disabled' });
  await ask.getByRole('button', { name: 'Approve' }).click();
  await expect(ask).toBeHidden();
  await expect.poll(async () => {
    const all = await apiGet<{ employeeId: string; status: string; resolutionNote: string | null; detail: { tool?: string } }[]>(page, '/api/approvals');
    const a = all.find((x) => x.detail.tool === 'write_file');
    return a && { status: a.status, note: a.resolutionNote };
  }).toEqual({ status: 'approved', note: 'Fine, go ahead.' });

  // Ben tells Ada, Ada reports completion: the task waits for the CEO, it is not completed by the agent.
  await expect(feed.getByRole('listitem').filter({ hasText: 'Ben → Ada' }).first()).toContainText('notes.md is written');
  const decisions = page.getByRole('list', { name: 'Waiting for your decision' });
  const taskRow = decisions.getByRole('listitem').filter({ hasText: 'Prepare the launch notes' });
  await expect(taskRow).toContainText('Ada reported it done');
  const tasks = await apiGet<{ title: string; status: string }[]>(page, '/api/tasks');
  expect(tasks.find((t) => t.title === 'Prepare the launch notes')?.status).toBe('awaiting_approval');
  await page.screenshot({ path: shot('m2-collaboration'), animations: 'disabled' });

  await taskRow.getByRole('button', { name: 'Approve task' }).click();
  await expect(taskRow).toBeHidden();
  await expect(feed.getByRole('listitem').filter({ hasText: 'Prepare the launch notes' }).filter({ hasText: 'completed' }).first()).toBeVisible();
  const after = await apiGet<{ title: string; status: string }[]>(page, '/api/tasks');
  expect(after.find((t) => t.title === 'Prepare the launch notes')?.status).toBe('completed');

  // The inspector shows the employee's tasks and inbox.
  await page.getByRole('button', { name: 'Open Ada' }).click();
  const detail = page.getByRole('dialog', { name: 'Ada' });
  await detail.getByRole('tab', { name: 'Tasks' }).click();
  await expect(detail.getByRole('list', { name: 'Tasks' })).toContainText('Completed');
  await detail.getByRole('tab', { name: 'Inbox' }).click();
  await expect(detail.getByRole('list', { name: 'Inbox' })).toContainText('notes.md is written');
  await page.screenshot({ path: shot('m2-employee-detail'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();

  // A CEO message starts a long turn; Stop ends it.
  await page.getByRole('button', { name: 'Message Ada' }).click();
  const send = page.getByRole('dialog', { name: 'Send a message' });
  await send.getByLabel('Message').fill('Please start on the next draft.');
  await send.getByRole('button', { name: 'Send message' }).click();
  await expect(send).toBeHidden();
  await expect(feed.getByRole('listitem').filter({ hasText: 'CEO → Ada' }).first()).toContainText('next draft');
  const adaRow = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Open Ada' }) });
  await expect(adaRow).toContainText('Running');
  await adaRow.getByRole('button', { name: 'Stop Ada' }).click();
  await expect(adaRow).toContainText('Stopped');
  const ada = (await apiGet<{ id: string; name: string }[]>(page, '/api/employees')).find((e) => e.name === 'Ada')!;
  const sessions = await apiGet<{ status: string }[]>(page, `/api/employees/${ada.id}/sessions`);
  expect(sessions[0]?.status).toBe('stopped');
  await page.screenshot({ path: shot('m2-stopped'), animations: 'disabled' });
});
