import { expect, test, type Page } from '@playwright/test';

// Milestone 5, Task 20: the CEO builds a 3-step pipeline in the wizard. Xavi, Yara and Zeno (scripted in
// tests/e2e/fixtures/two-agents.json) each report their step; the CEO approves each one in the run view, the next
// step starts only then, and the graph turns green.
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

test('a 3-step pipeline runs step by step to completion and its graph turns green', async ({ page }) => {
  await page.goto('/employees');
  const hire = (name: string, role: string) => api<{ id: string }>(page, 'POST', '/api/employees', { name, role, provider: 'mock', model: 'mock' });
  const xavi = await hire('Xavi', 'Release writer');
  const yara = await hire('Yara', 'Release checker');
  const zeno = await hire('Zeno', 'Release publisher');

  await page.getByRole('link', { name: 'Workflows' }).click();
  await expect(page.getByRole('heading', { name: 'Workflows', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'New workflow' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'New workflow' });
  await dlg.getByRole('button', { name: 'Pipeline mode' }).click();
  await dlg.getByLabel('Name').fill('Release notes run');
  await dlg.getByLabel('Objective').fill('Publish the release notes for version 2');

  // roles: the template's writer and reviewer, plus a publisher
  await dlg.getByLabel('Role writer employee').selectOption(xavi.id);
  await dlg.getByLabel('Role reviewer employee').selectOption(yara.id);
  await dlg.getByRole('button', { name: 'Add role' }).click();
  await dlg.getByLabel('Role 3 key').fill('publisher');
  await dlg.getByLabel('Role publisher employee').selectOption(zeno.id);

  // a third step after the check
  await dlg.getByRole('button', { name: 'Add step' }).click();
  const step3 = dlg.getByRole('group', { name: 'Step 3' });
  await step3.getByLabel('Step 3 key').fill('publish');
  await step3.getByLabel('Step 3 role').selectOption('publisher');
  await step3.getByLabel('Step 3 instruction').fill('Publish the notes.');
  await step3.getByRole('checkbox', { name: 'check' }).check();
  await expect(dlg.getByRole('list', { name: 'Definition problems' })).toHaveCount(0);
  await dlg.getByRole('button', { name: 'Start workflow' }).click();
  await expect(dlg).toBeHidden();

  const view = page.getByRole('region', { name: 'Release notes run' });
  await expect(view.getByText('Running', { exact: true })).toBeVisible();
  const tasks = view.getByRole('region', { name: 'Run tasks' });
  const graph = view.getByRole('figure', { name: 'Workflow graph' });
  await expect(graph.locator('.react-flow__node')).toHaveCount(3);

  // each step reports in turn; the next one starts only after the CEO approves
  for (const title of ['1. Write the first draft.', '2. Check the draft and fix what is wrong.', '3. Publish the notes.']) {
    const approve = tasks.getByRole('button', { name: `Approve ${title}` });
    await expect(approve).toBeVisible({ timeout: 30_000 });
    await approve.click();
  }

  await expect(view.getByText('Completed', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await expect(view.getByLabel('Run note')).toContainText('All 3 steps finished.');
  await expect(graph.locator('.react-flow__node.run-node-done')).toHaveCount(3);
  await expect(graph.getByLabel(/^3\. Publish the notes\., Completed/)).toBeVisible();
  await page.screenshot({ path: shot('m5-workflows'), animations: 'disabled' });

  // the list shows the finished run with its budget
  const runs = await api<{ name: string; status: string; budget: { used: number; limit: number } }[]>(page, 'GET', '/api/workflow-runs');
  const run = runs.find((r) => r.name === 'Release notes run')!;
  expect(run.status).toBe('completed');
  expect(run.budget.used).toBe(3);
});
