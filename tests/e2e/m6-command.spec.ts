import { expect, test, type Page } from '@playwright/test';

// Milestone 6, Task 22: Ctrl+K, say "Hire two QA testers", see the plan, confirm, and the Command Center counts two more employees.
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

test('hire two QA testers from the command palette and see them counted in the Command Center', async ({ page }) => {
  await page.goto('/command');
  await expect(page.getByRole('heading', { name: 'Command Center', level: 1 })).toBeVisible();
  const total = page.locator('li', { hasText: 'Total employees' }).locator('p.font-mono');
  await expect(total).toBeVisible();
  const before = Number(await total.innerText());
  const known = (await api<{ name: string }[]>(page, 'GET', '/api/employees')).map((e) => e.name);
  expect(known).toHaveLength(before);

  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Command palette' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Command')).toBeFocused();
  await dialog.getByLabel('Command').fill('Hire two QA testers');
  await expect(dialog.getByRole('list', { name: 'Planned actions' }).getByRole('listitem')).toHaveCount(2); // the live plan
  await dialog.getByLabel('Command').press('Enter');

  // flagged plan: a confirm step, and nothing has been created yet
  await expect(dialog.getByRole('alert')).toContainText('creates 2 employees');
  expect(await api<unknown[]>(page, 'GET', '/api/employees')).toHaveLength(before);
  await dialog.getByRole('button', { name: 'Confirm and run' }).click();
  await expect(page.getByText(/Hired QA Tester \d+\. Hired QA Tester \d+/)).toBeVisible();
  await expect(dialog).toBeHidden();

  await expect(total).toHaveText(String(before + 2));
  const created = (await api<{ name: string }[]>(page, 'GET', '/api/employees')).map((e) => e.name).filter((n) => !known.includes(n));
  expect(created).toHaveLength(2);
  expect(created.every((n) => /^QA Tester \d+$/.test(n))).toBe(true);

  await page.getByRole('link', { name: 'Employees' }).click();
  for (const n of created) await expect(page.getByText(n).first()).toBeVisible();
  await page.getByRole('link', { name: 'Command Center' }).click();
  await expect(page.getByRole('heading', { name: 'Command Center', level: 1 })).toBeVisible();
  await expect(total).toHaveText(String(before + 2));
  await page.screenshot({ path: shot('m6-command') });

  // analytics opens and is honest about an empty window
  await page.getByRole('link', { name: 'Analytics' }).click();
  await expect(page.getByRole('heading', { name: 'Analytics', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Usage by employee' })).toBeVisible();
});
