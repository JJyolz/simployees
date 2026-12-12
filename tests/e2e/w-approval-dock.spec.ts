import { expect, test, type Page } from '@playwright/test';

// Wave D fix round 1: a pending approval must never cover a page's own controls, and the office's text
// alternative must exist at every width in both views. Every click here is a real click (Playwright fails it if
// anything else receives the pointer).
async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(async ({ method, path, body }) => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    const res = await fetch(path, { method, headers: { 'x-simployees-token': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
    return res.json();
  }, { method, path, body }) as Promise<T>;
}

const SIZES = [{ width: 1280, height: 720 }, { width: 390, height: 844 }];
const shot = (name: string) => `tests/e2e/screenshots/${name}.png`;

for (const size of SIZES) {
  test.describe(`${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    test('with an approval pending, page controls stay clickable', async ({ page }) => {
      await page.goto('/employees');
      let id = (await api<{ id: string; name: string }[]>(page, 'GET', '/api/employees')).find((e) => e.name === 'Wendy')?.id;
      if (!id) {
        id = (await api<{ id: string }>(page, 'POST', '/api/employees', { name: 'Wendy', role: 'Coordinator', provider: 'mock', model: 'mock' })).id;
        await api(page, 'POST', '/api/tasks', { title: 'Write dock.md', assigneeId: id });
      }
      await expect.poll(async () => (await api<unknown[]>(page, 'GET', '/api/approvals?status=pending')).length).toBeGreaterThanOrEqual(1);

      // Employees: the row actions
      await page.goto('/employees');
      const dock = page.getByRole('region', { name: 'Approval requests' });
      await expect(dock).toBeVisible();
      await page.getByRole('button', { name: 'Studio for Wendy' }).click();
      await page.keyboard.press('Escape');
      await page.screenshot({ path: shot(`dock-employees-${size.width}`) });

      // Communications: the textbox (its right end too) and Send
      await page.goto('/comms');
      await expect(dock).toBeVisible();
      const box = page.getByRole('combobox', { name: 'Message' });
      const b = (await box.boundingBox())!;
      await box.click({ position: { x: b.width - 8, y: 8 } });
      await box.pressSequentially('hello');
      await page.getByRole('button', { name: 'Send' }).click();
      await page.screenshot({ path: shot(`dock-comms-${size.width}`) });

      // Settings: the provider check button and the mode switch
      await page.goto('/settings');
      await expect(dock).toBeVisible();
      await page.getByRole('button', { name: 'Check again' }).click();
      await page.getByRole('button', { name: /^Switch to demo$/ }).click();
      await page.keyboard.press('Escape');

      // Headquarters: the map toolbar; Compact view where it exists
      await page.goto('/hq');
      await expect(dock).toBeVisible();
      await page.getByRole('button', { name: 'Show the whole building' }).click();
      const compact = page.getByRole('button', { name: 'Compact' });
      if (size.width >= 900) {
        await compact.click();
        const people = page.getByRole('complementary', { name: 'People' });
        await expect(people).toBeVisible();
        await people.getByRole('button').first().click(); // opens the inspector
        await page.keyboard.press('Escape');
        await page.screenshot({ path: shot(`dock-hq-compact-${size.width}`) });
      } else {
        // narrow: Compact cannot be chosen, and the people list (the office's text alternative) is still there
        await expect(compact).toBeHidden();
        await expect(page.getByRole('list', { name: 'People in the office' }).getByRole('listitem').first()).toBeAttached();
      }
    });
  });
}
