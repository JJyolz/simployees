import { expect, test, type Page } from '@playwright/test';

// P8 (the m4-knowledge flake): the live socket opens a moment after the page loads its lists. An employee hired in that
// gap sent an event nobody heard, and the Employees list never refreshed. A slow socket makes the gap long enough to see.
async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(async ({ method, path, body }) => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    const res = await fetch(path, { method, headers: { 'x-simployees-token': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
    return res.json();
  }, { method, path, body }) as Promise<T>;
}

test('an employee hired before the live connection opens still appears in the Employees list', async ({ page }) => {
  // hold the socket back for 2.5 s: the list below is loaded, and the hire happens, before it connects
  await page.routeWebSocket(/\/ws/, (ws) => { setTimeout(() => ws.connectToServer(), 2500); });
  await page.goto('/employees');
  await expect(page.getByRole('heading', { name: 'Employees', level: 1 })).toBeVisible();
  await api(page, 'POST', '/api/employees', { name: 'Latecomer', role: 'Onboarding coordinator', provider: 'mock', model: 'mock' });
  await expect(page.getByRole('button', { name: 'Open Latecomer' })).toBeVisible();
});
