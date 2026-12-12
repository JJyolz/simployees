import { expect, test, type Page } from '@playwright/test';

// Milestone 4, Task 18a: the CEO writes a policy; Talia (scripted in tests/e2e/fixtures/two-agents.json) searches the
// knowledge base for it and saves a private note. The policy shows in her Live tab, the note in her Memory tab.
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

test('the CEO writes a policy, an agent finds it, and its private note shows in its Memory tab', async ({ page }) => {
  await page.goto('/employees');
  const talia = await api<{ id: string }>(page, 'POST', '/api/employees', { name: 'Talia', role: 'Onboarding coordinator', provider: 'mock', model: 'mock' });

  // The CEO creates a policy in the Knowledge screen.
  await page.getByRole('link', { name: 'Knowledge' }).click();
  await expect(page.getByRole('heading', { name: 'Knowledge', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'New entry' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'New entry' });
  await dlg.getByLabel('Title').fill('Quokka onboarding policy');
  await dlg.getByLabel('Text').fill('Every new hire gets the quokka checklist and a buddy on their first day.');
  await dlg.getByRole('button', { name: 'Create entry' }).click();
  await expect(dlg).toBeHidden();
  const list = page.getByRole('list', { name: 'Knowledge entries' });
  await expect(list).toContainText('Quokka onboarding policy');
  await expect(list).toContainText('Policy');
  await expect(list).toContainText('Written by the CEO');

  // The search finds it; an unrelated word does not.
  await page.getByLabel('Search knowledge').fill('quokka');
  await expect(list.getByText('Quokka onboarding policy')).toBeVisible();
  await page.getByLabel('Search knowledge').fill('nonexistentword');
  await expect(page.getByText('Nothing matches')).toBeVisible();
  await page.getByLabel('Search knowledge').fill('');
  // the cleared search refetches the full list: shoot only once the policy is back on screen
  await expect(list.getByText('Quokka onboarding policy')).toBeVisible();
  await page.screenshot({ path: shot('m4-knowledge'), animations: 'disabled' });

  // A real turn: Talia queries the knowledge base and saves a note.
  await api(page, 'POST', '/api/tasks', { title: 'Plan the onboarding week', assigneeId: talia.id });
  await expect.poll(async () => (await api<unknown[]>(page, 'GET', `/api/knowledge?scope=employee&employeeId=${talia.id}`)).length).toBe(1);

  await page.getByRole('link', { name: 'Employees' }).click();
  await page.getByRole('button', { name: 'Open Talia' }).click();
  const sheet = page.getByRole('dialog', { name: 'Talia' });
  await sheet.getByRole('tab', { name: 'Live' }).click();
  const live = sheet.getByRole('list', { name: 'Live output' });
  await expect(live).toContainText('query_knowledge');
  await expect(live).toContainText('Quokka onboarding policy');

  await sheet.getByRole('tab', { name: 'Memory' }).click();
  const memory = sheet.getByRole('list', { name: 'Memory' });
  await expect(memory).toContainText('Quokka onboarding habit');
  await expect(memory).toContainText('Written by Talia');
});
