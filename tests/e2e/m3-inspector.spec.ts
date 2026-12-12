import { expect, test, type Page } from '@playwright/test';

// Milestone 3, Task 14: hire from a template, then open the employee from the office with the keyboard and read
// their real session. The scenario (tests/e2e/fixtures/two-agents.json) scripts Quin: list the workspace, try to read a
// missing file (a real tool error), then answer. Every number and line below comes from that turn.
const shot = (name: string) => `tests/e2e/screenshots/${name}.png`;

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(async ({ method, path, body }) => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    const res = await fetch(path, { method, headers: { 'x-simployees-token': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
    return res.json();
  }, { method, path, body }) as Promise<T>;
}

test.use({ viewport: { width: 1440, height: 900 } });

test('hire from a template, then inspect the employee from the office with the keyboard', async ({ page }) => {
  await page.goto('/hq');

  // Hire from a template: the role is suggested, the department and defaults come from the template.
  await page.getByRole('button', { name: 'Hire Agent' }).click();
  const dlg = page.getByRole('dialog', { name: 'Hire an agent' });
  await dlg.getByLabel('Start from a template (optional)').selectOption('qa_engineer');
  await expect(dlg.getByLabel('Role')).toHaveValue('QA Engineer');
  await dlg.getByLabel('Name').fill('Quin');
  await dlg.getByLabel('Provider and model').selectOption('mock::mock');
  await dlg.getByRole('button', { name: 'Hire agent' }).click();
  await expect(dlg).toBeHidden();

  const emps = await api<{ id: string; name: string; title: string; instructions: string; permissionProfile: string; departmentName: string }[]>(page, 'GET', '/api/employees');
  const quin = emps.find((e) => e.name === 'Quin')!;
  expect(quin).toMatchObject({ title: 'QA Engineer', permissionProfile: 'standard', departmentName: 'Quality Assurance' });
  expect(quin.instructions.length).toBeGreaterThan(20);

  // Real work: the task starts Quin's scripted turn; wait until it finished and its usage was recorded.
  await api(page, 'POST', '/api/tasks', { title: 'Check the QA report', assigneeId: quin.id });
  await expect.poll(async () => (await api<{ totals: { estimated: { turns: number } } }>(page, 'GET', `/api/employees/${quin.id}/usage`)).totals.estimated.turns).toBeGreaterThan(0);

  // Keyboard: Tab through the map until Quin is in focus, Enter opens the inspector.
  await page.getByRole('application', { name: 'Headquarters map' }).focus();
  const focused = page.getByTestId('hq-focused');
  for (let i = 0; i < 30 && !((await focused.textContent()) ?? '').startsWith('Quin'); i++) await page.keyboard.press('Tab');
  await expect(focused).toContainText('Quin');
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: 'Quin' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Restart' })).toBeVisible();

  // Live: what the turn did, each line labelled with its source.
  await sheet.getByRole('tab', { name: 'Live' }).click();
  const live = sheet.getByRole('list', { name: 'Live output' });
  await expect(live).toContainText('Tool call');
  await expect(live).toContainText('list_dir');
  await expect(live).toContainText('Agent text');
  await expect(live).toContainText('Checked the workspace');

  // Tasks.
  await sheet.getByRole('tab', { name: 'Tasks' }).click();
  await expect(sheet.getByRole('list', { name: 'Tasks' })).toContainText('Check the QA report');

  // Usage: the mock runtime estimates, and the tab says so; there is no measured figure to show.
  await sheet.getByRole('tab', { name: 'Usage' }).click();
  await expect(sheet.getByRole('region', { name: 'Estimated usage' })).toBeVisible();
  await expect(sheet.getByRole('region', { name: 'Measured usage' })).toHaveCount(0);

  // Errors: the missing file is a real tool error from the turn.
  await sheet.getByRole('tab', { name: 'Errors' }).click();
  await expect(sheet.getByRole('region', { name: 'Errors' })).toContainText('read_file');

  // Memory is honest about being empty.
  await sheet.getByRole('tab', { name: 'Memory' }).click();
  await expect(sheet.getByText(/has not saved any memory yet/)).toBeVisible();

  await sheet.getByRole('tab', { name: 'Live' }).click();
  await page.waitForTimeout(400); // the slide-in is 16 px; let it settle
  await page.screenshot({ path: shot('m3-inspector') });

  // Escape closes it and focus goes back to the map.
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('application', { name: 'Headquarters map' })).toBeFocused();
});
