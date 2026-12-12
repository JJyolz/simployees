import { expect, test, type Page } from '@playwright/test';

// Task 24: the Stop all button halts every running turn after a confirm. Tamsin's scripted turn (fixtures/two-agents.json) lasts two minutes.
async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(async ({ method, path, body }) => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    const res = await fetch(path, { method, headers: { 'x-simployees-token': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
    return res.json();
  }, { method, path, body }) as Promise<T>;
}

test('Stop all stops a running agent after a confirm', async ({ page }) => {
  await page.goto('/employees');
  const tamsin = await api<{ id: string }>(page, 'POST', '/api/employees', { name: 'Tamsin', role: 'Analyst on a long job', provider: 'mock' });
  await api(page, 'POST', '/api/messages', { recipientId: tamsin.id, type: 'chat', body: 'Start the long analysis.' });
  const row = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Open Tamsin' }) });
  await expect(row).toContainText('Running');

  await page.getByRole('button', { name: 'Stop all' }).click();
  const confirm = page.getByRole('dialog', { name: 'Stop every agent?' });
  await confirm.getByRole('button', { name: 'Stop every agent' }).click();
  await expect(confirm).toBeHidden();
  await expect(row).toContainText('Stopped');
  const sessions = await api<{ status: string }[]>(page, 'GET', `/api/employees/${tamsin.id}/sessions`);
  expect(sessions[0]?.status).toBe('stopped');
});
