import { expect, test, type Page } from '@playwright/test';

// P8, the root cause of the m4-knowledge flake: an employee hired while the Employees list was still LOADING never
// showed up. The server's "employee.created" event invalidated a query that had no data yet, which only joins the
// request already on its way, and that request was sent before the hire. Here the first list response is held back
// for 1.5 s (after the server has built it) so the hire always lands in that window.
async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(async ({ method, path, body }) => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    const res = await fetch(path, { method, headers: { 'x-simployees-token': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
    return res.json();
  }, { method, path, body }) as Promise<T>;
}

test('an employee hired while the first Employees list is still loading appears without a reload', async ({ page }) => {
  let held = false;
  await page.route('**/api/employees', async (route) => {
    if (route.request().method() !== 'GET' || held) return route.continue();
    held = true;
    const answer = await route.fetch(); // the server answers now, with the list as it is before the hire
    await new Promise((r) => setTimeout(r, 1500));
    await route.fulfill({ response: answer });
  });
  await page.goto('/employees');
  await expect(page.getByRole('heading', { name: 'Employees', level: 1 })).toBeVisible();
  await api(page, 'POST', '/api/employees', { name: 'Inflight', role: 'Onboarding coordinator', provider: 'mock', model: 'mock' });
  await expect(page.getByRole('button', { name: 'Open Inflight' })).toBeVisible();
});
