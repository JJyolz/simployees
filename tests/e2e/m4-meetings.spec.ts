import { expect, test, type Page } from '@playwright/test';

// Milestone 4, Task 17: the CEO sets up a 3-person, 2-round meeting; each scripted mock employee (Petra, Rafael,
// Sunniva in tests/e2e/fixtures/two-agents.json) takes two real turns, the chair Petra writes the summary, and one
// action item becomes a task assigned to its owner.
const shot = (name: string) => `tests/e2e/screenshots/${name}.png`;

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(async ({ method, path, body }) => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    const res = await fetch(path, { method, headers: { 'x-simployees-token': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
    return res.json();
  }, { method, path, body }) as Promise<T>;
}

test.use({ viewport: { width: 1440, height: 1000 } });

test('a bounded meeting: 6 real turns, a summary, and an action item turned into a task', async ({ page }) => {
  await page.goto('/employees');
  for (const name of ['Petra', 'Rafael', 'Sunniva']) {
    await api(page, 'POST', '/api/employees', { name, role: 'Expansion planner', provider: 'mock', model: 'mock' });
  }

  await page.getByRole('link', { name: 'Meetings' }).click();
  await expect(page.getByRole('heading', { name: 'Meetings', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'New meeting' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'New meeting' });
  await dlg.getByLabel('Title').fill('Lisbon office');
  await dlg.getByLabel('Type').selectOption('project_planning');
  await dlg.getByLabel('Objective').fill('Decide when to open the Lisbon office and who plans the hiring.');
  for (const name of ['Petra', 'Rafael', 'Sunniva']) await dlg.getByRole('checkbox', { name: new RegExp(`^${name}`) }).check();
  await dlg.getByLabel('Rounds').fill('2');
  await expect(dlg.getByLabel('Chair')).toHaveValue(/emp_/);
  await dlg.getByRole('button', { name: 'Create meeting' }).click();

  // The meeting room: start it and watch the six turns arrive in order.
  await expect(page.getByRole('heading', { name: 'Lisbon office', level: 1 })).toBeVisible();
  await page.getByRole('toolbar', { name: 'Meeting controls' }).getByRole('button', { name: 'Start' }).click();
  const transcript = page.getByRole('list', { name: 'Transcript' });
  const agentTurns = transcript.locator('li[data-kind="agent"]');
  await expect(agentTurns).toHaveCount(6, { timeout: 30_000 });
  await expect(agentTurns.nth(0)).toContainText('Petra');
  await expect(agentTurns.nth(1)).toContainText('Rafael');
  await expect(agentTurns.nth(2)).toContainText('Sunniva');
  await expect(agentTurns.nth(5)).toContainText('I still prefer relocating first');
  await expect(agentTurns.nth(0)).toContainText('SIMULATED');

  // The chair's summary, decisions, disagreements and action items.
  await expect(page.getByText('Ended', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Petra, Rafael and Sunniva agreed to open the Lisbon office in March.')).toBeVisible();
  await expect(page.getByText('Open the Lisbon office in March', { exact: true })).toBeVisible();
  await expect(page.getByText('Whether to hire locally or relocate staff')).toBeVisible();
  await page.getByRole('button', { name: 'Create task: Draft the Lisbon hiring plan' }).click();
  const created = page.getByRole('button', { name: 'Task created for Rafael' });
  await expect(created).toBeVisible();
  await page.screenshot({ path: shot('m4-meetings'), animations: 'disabled' });

  // The task is a real task on Rafael's list.
  await created.click();
  const sheet = page.getByRole('dialog', { name: 'Rafael' });
  await sheet.getByRole('tab', { name: 'Tasks' }).click();
  await expect(sheet.getByRole('list', { name: 'Tasks' })).toContainText('Draft the Lisbon hiring plan');
});
