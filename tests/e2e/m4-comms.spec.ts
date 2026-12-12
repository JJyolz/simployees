import { expect, test, type Page } from '@playwright/test';

// Milestone 4, Task 16: the CEO talks to an employee by @name, sees the real messages agents exchange
// (user, agent and system rows), and finds them again with search. The scripted mock agent Mina sends
// Noor a note when she is asked to (tests/e2e/fixtures/two-agents.json).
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

test('@mention an employee, see the thread and the agent note, and find it by search', async ({ page }) => {
  await page.goto('/employees');
  await api(page, 'POST', '/api/employees', { name: 'Mina', role: 'Operations analyst', provider: 'mock', model: 'mock' });
  await api(page, 'POST', '/api/employees', { name: 'Noor', role: 'Board secretary', provider: 'mock', model: 'mock' });

  await page.getByRole('link', { name: 'Communications' }).click();
  await expect(page.getByRole('heading', { name: 'Communications', level: 1 })).toBeVisible();

  // Typing @ offers people; an unknown name is flagged before sending.
  const box = page.getByRole('combobox', { name: 'Message' });
  await box.click();
  await box.pressSequentially('@Mi');
  await expect(page.getByRole('listbox', { name: 'Mention suggestions' }).getByRole('option', { name: /Mina/ })).toBeVisible();
  await box.press('Enter');
  await expect(box).toHaveValue('@Mina ');
  await box.pressSequentially('please send a note to Noor @Zed');
  await expect(page.getByRole('alert').filter({ hasText: '@Zed matches nobody' })).toBeVisible();
  await box.fill('@Mina please send a note to Noor');
  await box.press('Enter');

  // The CEO's own message shows in its thread, labelled as the CEO.
  const thread = page.getByRole('list', { name: 'Thread messages' });
  await expect(thread.getByRole('listitem').filter({ hasText: '@Mina please send a note to Noor' })).toContainText('CEO');

  // Mina's note to Noor is a real agent message in their direct channel, which the CEO can read.
  await page.getByRole('navigation', { name: 'Channels' }).getByRole('button', { name: /Mina, Noor|Noor, Mina/ }).click();
  await page.getByRole('list', { name: 'Threads' }).getByRole('button', { name: /zebra figures/ }).click();
  const note = page.getByRole('list', { name: 'Thread messages' }).getByRole('listitem').filter({ hasText: 'quarterly zebra figures' });
  await expect(note).toContainText('Agent');
  await expect(note).toContainText('Mina → Noor');
  await expect(note).toContainText('SIMULATED');
  await expect(page.getByRole('combobox', { name: 'Reply in this thread' })).toBeDisabled();
  await page.screenshot({ path: shot('m4-comms'), animations: 'disabled' });

  // Search finds it from anywhere.
  await page.getByRole('searchbox', { name: 'Search messages' }).fill('zebra');
  await expect(page.getByRole('list', { name: 'Search results' }).getByRole('listitem').filter({ hasText: 'quarterly zebra figures' })).toBeVisible();
});
