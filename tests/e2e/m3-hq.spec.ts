import { expect, test, type Page } from '@playwright/test';

// Milestone 3: the isometric headquarters. The mock scenario (tests/e2e/fixtures/two-agents.json) scripts
// Hana (reads a file), Ivo (blocks his task, then reads) and Juno (searches knowledge); every state the map and its
// text list show comes from those real tool calls.
const shot = (name: string) => `tests/e2e/screenshots/${name}.png`;

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(async ({ method, path, body }) => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    const res = await fetch(path, { method, headers: { 'x-simployees-token': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
    return res.json();
  }, { method, path, body }) as Promise<T>;
}

async function hire(page: Page, name: string, role: string) {
  await page.getByRole('button', { name: 'Hire Agent' }).click();
  const dlg = page.getByRole('dialog', { name: 'Hire an agent' });
  await dlg.getByLabel('Name').fill(name);
  await dlg.getByLabel('Role').fill(role);
  await dlg.getByLabel('Provider and model').selectOption('mock::mock');
  await dlg.getByRole('button', { name: 'Hire agent' }).click();
  await expect(dlg).toBeHidden();
}

test.use({ viewport: { width: 1440, height: 900 } });

type Emp = { id: string; name: string; departmentId: string | null; departmentName: string | null };

test('the HQ shows real activity, opens people from the keyboard and follows department changes', async ({ page }) => {
  await page.goto('/hq');
  await api(page, 'PATCH', '/api/settings', { maxConcurrentAgents: 4 });

  // Two departments from the hire dialog (the role picks the department), plus a few colleagues.
  await hire(page, 'Hana', 'Software engineer');
  await hire(page, 'Ivo', 'Research analyst');
  for (const [name, role] of [['Juno', 'Data analyst'], ['Kira', 'QA tester'], ['Leo', 'Project manager'], ['Maren', 'Marketing lead'], ['Nadia', 'Frontend engineer'], ['Remy', 'Technical writer who writes documentation']]) {
    await api(page, 'POST', '/api/employees', { name, role, provider: 'mock', model: 'mock' });
  }
  const emps = await api<Emp[]>(page, 'GET', '/api/employees');
  const byName = (n: string) => emps.find((e) => e.name === n)!;
  expect(byName('Hana').departmentName).toBe('Engineering');
  expect(byName('Ivo').departmentName).toBe('Research');

  // One canvas, however React mounted it.
  await expect(page.locator('canvas')).toHaveCount(1);

  // Real work: each task starts that employee's scripted turn.
  for (const n of ['Hana', 'Ivo', 'Juno']) await api(page, 'POST', '/api/tasks', { title: `${n}'s task`, assigneeId: byName(n).id });
  const people = page.getByRole('list', { name: 'People in the office' });
  await expect(people.getByText('Hana — Reading (simulated)')).toBeAttached();
  await expect(people.getByText('Juno — Researching (simulated)')).toBeAttached();
  // Ivo blocked his task, then went on reading: the blocked task still shows.
  await expect(people.getByText('Ivo — Reading, has a blocked task (simulated)')).toBeAttached();
  await page.waitForTimeout(1500); // let the walk to the desks finish before the picture

  // Six departments at 1440×900: the map opens on the whole building, every department name readable and
  // clear of the title (128 px) and the toolbar (92 px), as Office.tsx insets the expanded view.
  const canvas = (await page.locator('canvas').boundingBox())!;
  const hq = await page.evaluate(() => {
    const h = (window as unknown as { __simployeesHq: { wingLabels(): { text: string; visible: boolean; x: number; y: number; w: number; h: number }[]; zoom(): number } }).__simployeesHq;
    return { labels: h.wingLabels(), zoom: h.zoom() };
  });
  expect(hq.labels.map((l) => l.text.split(' · ')[0]).sort()).toEqual(['Business', 'Engineering', 'General', 'Operations', 'Quality Assurance', 'Research']);
  for (const l of hq.labels) {
    expect(l.visible, l.text).toBe(true);
    expect(l.x, l.text).toBeGreaterThanOrEqual(0);
    expect(l.x + l.w, l.text).toBeLessThanOrEqual(canvas.width);
    expect(l.y, l.text).toBeGreaterThanOrEqual(128);
    expect(l.y + l.h, l.text).toBeLessThanOrEqual(canvas.height - 92);
  }
  await page.screenshot({ path: shot('m3-hq') });

  // Keyboard: Tab from the map focuses the first person, Enter opens them.
  await page.getByRole('application', { name: 'Headquarters map' }).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const detail = page.getByRole('dialog');
  await expect(detail).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  // Focus comes back to the map and to the same person; Escape then Shift+Tab leaves the map.
  const map = page.getByRole('application', { name: 'Headquarters map' });
  await expect(map).toBeFocused();
  await expect(page.getByTestId('hq-focused')).not.toBeEmpty();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('hq-focused')).toBeEmpty();
  await page.keyboard.press('Shift+Tab');
  await expect(map).not.toBeFocused();

  // Compact view: the visible People list.
  await page.getByRole('button', { name: 'Compact' }).click();
  const hana = page.getByRole('button', { name: 'Hana — Reading (simulated)' });
  await expect(hana).toContainText('Engineering');
  await page.waitForTimeout(800);
  await page.screenshot({ path: shot('m3-hq-compact') });

  // Moving Hana to Research moves her in the list and the map, without a crash.
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await api(page, 'PATCH', `/api/employees/${byName('Hana').id}`, { departmentId: byName('Ivo').departmentId });
  await expect(hana).toContainText('Research');
  await expect(page.locator('canvas')).toHaveCount(1);
  expect(errors).toEqual([]);

  // These scripted turns wait ten minutes. Release their slots on the shared test server.
  for (const name of ['Hana', 'Ivo', 'Juno']) {
    await api(page, 'POST', '/api/employees/' + byName(name).id + '/stop', {});
  }
});
