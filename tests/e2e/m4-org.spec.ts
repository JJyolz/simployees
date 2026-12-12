import { expect, test, type Page } from '@playwright/test';

// Milestone 4, Task 15: create a department, move an employee into it from the Organization screen,
// change a reporting line (and be refused a loop), and see the new wing in the headquarters.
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

test('create a department, assign an employee, re-parent, and see the wing in the office', async ({ page }) => {
  await page.goto('/employees');
  await api(page, 'POST', '/api/employees', { name: 'Orla', role: 'Software engineer', provider: 'mock', model: 'mock' });
  await api(page, 'POST', '/api/employees', { name: 'Bram', role: 'Software engineer', provider: 'mock', model: 'mock' });

  await page.getByRole('link', { name: 'Organization' }).click();
  await expect(page.getByRole('heading', { name: 'Organization', level: 1 })).toBeVisible();
  await expect(page.getByTestId('org-chart')).toBeVisible();
  await expect(page.getByTestId('org-chart').getByText('CEO (Human)')).toBeVisible();

  // Create the department.
  await page.getByLabel('New department').fill('Security');
  await page.getByRole('button', { name: 'Create department' }).click();
  await expect(page.getByRole('list', { name: 'Departments' }).getByText('Security')).toBeVisible();

  // Move Orla into it.
  const movers = page.getByRole('list', { name: 'Employees to move' });
  await movers.getByRole('checkbox', { name: /Orla/ }).check();
  await page.getByLabel('Move selected to').selectOption({ label: 'Security' });
  await page.getByRole('button', { name: 'Move 1 employee' }).click();
  await expect(movers.getByText('Security')).toBeVisible();

  // Reporting lines: Orla reports to Bram; Bram reporting to Orla would be a loop and is refused in words.
  await page.getByText('Reporting lines as a list').click();
  await page.getByLabel('Orla reports to').selectOption({ label: 'Bram' });
  const dlg = page.getByRole('dialog', { name: 'Change reporting line' });
  await expect(dlg).toContainText('Orla will report to Bram.');
  await dlg.getByRole('button', { name: 'Change reporting line' }).click();
  await expect(dlg).toBeHidden();
  await page.getByLabel('Bram reports to').selectOption({ label: 'Orla' });
  await dlg.getByRole('button', { name: 'Change reporting line' }).click();
  await expect(dlg.getByRole('alert')).toContainText('reporting loop');
  await dlg.getByRole('button', { name: 'Cancel' }).click();

  // Drag a person onto another in the chart: confirm, then the line changes (checked through the API).
  const cy = await api<{ id: string }>(page, 'POST', '/api/employees', { name: 'Cleo', role: 'Software engineer', provider: 'mock', model: 'mock' });
  const emps = await api<{ id: string; name: string; managerId: string | null }[]>(page, 'GET', '/api/employees');
  const bo = emps.find((e) => e.name === 'Bram')!;
  const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
  await expect(node(cy.id)).toBeVisible();
  await page.getByTestId('org-chart').scrollIntoViewIfNeeded();
  // the chart opens at 1:1 (readable text, panned); the controls' fit button shows everyone for the drag
  await page.getByTestId('org-chart').getByRole('button', { name: 'fit view' }).click();
  await page.waitForTimeout(800);
  const from = (await node(cy.id).boundingBox())!;
  const to = (await node(bo.id).boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 30, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(dlg).toContainText('Cleo will report to Bram.');
  await dlg.getByRole('button', { name: 'Change reporting line' }).click();
  await expect(dlg).toBeHidden();
  await expect.poll(async () => (await api<{ id: string; managerId: string | null }[]>(page, 'GET', '/api/employees')).find((e) => e.id === cy.id)?.managerId).toBe(bo.id);

  await page.getByRole('button', { name: 'Flat' }).click();
  await expect(page.getByRole('button', { name: 'Flat' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Hierarchical' }).click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: shot('m4-org') });

  // The office shows the new wing and Orla in it, without a reload.
  await page.getByRole('link', { name: 'Headquarters' }).click();
  await expect(page.locator('canvas')).toHaveCount(1);
  await page.getByRole('button', { name: 'Compact' }).click();
  await expect(page.getByRole('button', { name: /^Orla —/ })).toContainText('Security');
  const labels = await page.evaluate(() => (window as unknown as { __simployeesHq: { wingLabels(): { text: string }[] } }).__simployeesHq.wingLabels().map((l) => l.text.split(' · ')[0]));
  expect(labels).toContain('Security');
});
