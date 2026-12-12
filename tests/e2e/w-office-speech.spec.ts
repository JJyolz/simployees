import { expect, test, type Page } from '@playwright/test';

// The office shows what an employee just said in a speech bubble over them. Sol (fixtures/two-agents.json)
// messages Tove when given a task; the bubble must carry Sol's words and stand over Sol, on screen.
const shot = (name: string) => `tests/e2e/screenshots/${name}.png`;

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(async ({ method, path, body }) => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    const res = await fetch(path, { method, headers: { 'x-simployees-token': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
    return res.json();
  }, { method, path, body }) as Promise<T>;
}

type Bubble = { id: string; text: string; visible: boolean } | null;
const bubble = (page: Page) => page.evaluate(() =>
  (window as unknown as { __simployeesHq?: { speech(): Bubble } }).__simployeesHq?.speech() ?? null);

test.use({ viewport: { width: 1440, height: 900 } });

test('an employee who sends a message shows it in a speech bubble over them', async ({ page }) => {
  await page.goto('/hq');
  const sol = await api<{ id: string }>(page, 'POST', '/api/employees', { name: 'Sol', role: 'Project manager', provider: 'mock', model: 'mock' });
  await api(page, 'POST', '/api/employees', { name: 'Tove', role: 'QA tester', provider: 'mock', model: 'mock' });
  await expect(page.getByRole('list', { name: 'People in the office' }).getByText(/^Sol/)).toBeAttached();

  // Centre the camera on Sol so the bubble is on screen.
  await page.getByLabel('Go to').selectOption(sol.id);
  await api(page, 'POST', '/api/tasks', { title: 'Check the launch', assigneeId: sol.id });

  await expect.poll(() => bubble(page)).toEqual({ id: sol.id, text: 'Tove, can you check the launch checklist?', visible: true });
  await page.waitForTimeout(400); // camera settles
  await page.screenshot({ path: shot('w-office-speech') });

  // It goes away on its own a few seconds later.
  await expect.poll(() => bubble(page), { timeout: 10_000 }).toBeNull();
});
