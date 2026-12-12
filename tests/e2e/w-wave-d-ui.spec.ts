import { expect, test, type Page } from '@playwright/test';

// Task 25, wave D: the UI findings of the gauntlet, each checked in the real app (shared server, mock runtime).
// Named w-* so it runs after the milestone specs and never changes what they count.
const shot = (name: string) => `tests/e2e/screenshots/${name}.png`;

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(async ({ method, path, body }) => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    const res = await fetch(path, { method, headers: { 'x-simployees-token': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
    return res.json();
  }, { method, path, body }) as Promise<T>;
}

test.describe('narrow screens (U3)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('hq, command, employees, comms and settings have no horizontal overflow at 390x844', async ({ page }) => {
    await page.goto('/employees');
    await api(page, 'POST', '/api/employees', { name: 'Wilma', role: 'Designer Named Zed', provider: 'mock', model: 'mock-model-with-a-long-name' });
    for (const [path, name] of [['hq', 'hq'], ['command', 'command'], ['employees', 'employees'], ['comms', 'comms'], ['settings', 'settings']] as const) {
      await page.goto(`/${path}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForTimeout(1200);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over, `${path}: horizontal overflow in px`).toBeLessThanOrEqual(0);
      // the nav collapsed to an icon rail: every link is still reachable by name, the labels are not drawn
      const nav = (await page.getByRole('navigation', { name: 'Main' }).boundingBox())!;
      expect(nav.width, `${path}: nav rail`).toBeLessThanOrEqual(64);
      await expect(page.getByRole('link', { name: 'Settings' })).toBeVisible();
      await page.screenshot({ path: shot(`wave-d-390-${name}`) });
    }
    // the HQ canvas fits the width
    await page.goto('/hq');
    const canvas = (await page.locator('canvas').boundingBox())!;
    expect(canvas.x + canvas.width).toBeLessThanOrEqual(390);
  });
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('U1: HQ counts tasks waiting for CEO approval; U6: the test-mode chip at 1280x720; U7: titles', async ({ page }) => {
    await page.goto('/employees');
    expect(await page.title()).toBe('Employees · Simployees');
    // Wanda (scripted in two-agents.json) reports the task done with evidence, so it waits for the CEO's approval
    const wanda = await api<{ id: string }>(page, 'POST', '/api/employees', { name: 'Wanda', role: 'Coordinator', provider: 'mock', model: 'mock' });
    await api(page, 'POST', '/api/tasks', { title: 'Approve me', assigneeId: wanda.id });
    await expect.poll(async () => (await api<{ approvals: { tasksAwaiting: number } }>(page, 'GET', '/api/stats')).approvals.tasksAwaiting).toBeGreaterThanOrEqual(1);

    await page.goto('/hq');
    expect(await page.title()).toBe('Headquarters · Simployees');
    // the header says what the Command Center says: tool approvals plus tasks awaiting approval (never 0 while a task waits)
    await expect.poll(async () => {
      const text = (await page.getByText(/\d+ waiting for you/).first().textContent()) ?? '';
      const shown = Number(/(\d+) waiting for you/.exec(text)?.[1] ?? -1);
      const s = await api<{ approvals: { pending: number; tasksAwaiting: number } }>(page, 'GET', '/api/stats');
      return shown === s.approvals.pending + s.approvals.tasksAwaiting && shown >= 1;
    }).toBe(true);

    // U6: the test-mode chip shows whole, not cut mid-word, and the whole building is in view
    const chip = page.getByText(/^TEST MODE/).locator('visible=true').first();
    await expect(chip).toBeVisible();
    const clipped = await chip.evaluate((el) => { const box = el.closest('span[class*="border"]') as HTMLElement; return box.scrollWidth > box.clientWidth; });
    expect(clipped).toBe(false);
    // (the whole-building framing at this size is pinned in src/office/framing.test.ts: on this shared server many
    // departments exist by now, and a building that large correctly opens on its core)
    await page.waitForTimeout(1500);
    await page.screenshot({ path: shot('wave-d-1280-hq') });

    // U7: one title per route
    for (const [path, title] of [['command', 'Command Center'], ['org', 'Organization'], ['comms', 'Communications'], ['settings', 'Settings']] as const) {
      await page.goto(`/${path}`);
      await expect(page).toHaveTitle(`${title} · Simployees`);
    }
  });

  test('U5: org chart text is at least 13px on screen', async ({ page }) => {
    await page.goto('/org');
    await expect(page.getByTestId('org-chart').getByText('CEO (Human)')).toBeVisible();
    await page.waitForTimeout(800);
    const smallest = await page.getByTestId('org-chart').evaluate((chart) => {
      const sizes: number[] = [];
      for (const el of chart.querySelectorAll<HTMLElement>('.react-flow__node *')) {
        if (!el.childNodes.length || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim())) continue;
        const scale = el.getBoundingClientRect().width / Math.max(1, el.offsetWidth);
        sizes.push(parseFloat(getComputedStyle(el).fontSize) * scale);
      }
      return Math.min(...sizes);
    });
    expect(smallest).toBeGreaterThanOrEqual(12.9);
  });

  test('U9 / F6: a named hire from the palette shows its plan and asks before running; U10: the disabled Hire button says why', async ({ page }) => {
    await page.goto('/employees');
    await expect(page.getByRole('button', { name: 'Open the command palette' })).toBeVisible(); // the shell (and Ctrl+K) is mounted
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByLabel('Command').fill('hire Mira as a designer');
    await expect(palette.getByText('Hire Mira (Designer)')).toBeVisible();
    await palette.getByLabel('Command').press('Enter');
    await expect(palette.getByRole('button', { name: 'Confirm and run' })).toBeVisible(); // a single hire is previewed too
    await palette.getByRole('button', { name: 'Back' }).click();
    await palette.getByLabel('Command').fill('hire a designer named Zed');
    await expect(palette.getByText('Hire Zed (Designer)')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Hire Agent' }).click();
    const dlg = page.getByRole('dialog', { name: 'Hire an agent' });
    await expect(dlg.getByRole('button', { name: 'Hire agent' })).toBeDisabled();
    await expect(dlg.getByRole('status')).toContainText('Add a name and a role');
    await page.screenshot({ path: shot('wave-d-hire-reason') });
  });

  test('P9: the General department channel shows its name; P10: an Arabic name can be mentioned in the composer', async ({ page }) => {
    await page.goto('/employees');
    await api(page, 'POST', '/api/employees', { name: 'سارة أحمد', role: 'Designer', provider: 'mock', model: 'mock' });
    // a fresh load, so the composer has read the employee list that includes her
    const loaded = page.waitForResponse((r) => /\/api\/employees$/.test(r.url()) && r.request().method() === 'GET');
    await page.goto('/comms');
    await loaded;
    const departments = page.getByRole('navigation', { name: 'Channels' }).getByRole('region', { name: 'Departments' });
    await expect(departments.getByRole('button', { name: /^General/ })).toBeVisible();
    await expect(departments).not.toContainText(/general-[0-9a-f]{6}/);

    const box = page.getByRole('combobox', { name: 'Message' });
    await box.click();
    await box.pressSequentially('مرحبا @سا');
    await expect(page.getByRole('listbox', { name: 'Mention suggestions' }).getByRole('option', { name: /سارة أحمد/ })).toBeVisible();
    await box.press('Enter');
    await expect(box).toHaveValue('مرحبا @سارة ');
    await box.pressSequentially('راجعي الخطة');
    await expect(page.getByRole('alert').filter({ hasText: 'matches nobody' })).toHaveCount(0);
    await box.press('Enter');
    const thread = page.getByRole('list', { name: 'Thread messages' });
    await expect(thread.getByRole('listitem').filter({ hasText: 'مرحبا @سارة راجعي الخطة' })).toContainText('CEO');
  });
});
