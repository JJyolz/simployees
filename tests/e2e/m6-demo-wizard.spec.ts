import { tmpdir } from 'node:os';
import { expect, test, type Page } from '@playwright/test';

// Milestone 6, Task 23: the first-run wizard on a fresh company, then the labelled demo company and back.
// Runs on its own server (fresh data dir), because the shared one already has a named company and employees.
/** The wizard server's port (playwright.config.ts WIZARD_PORT). */
const WIZARD_PORT = Number(process.env.SIMPLOYEES_E2E_WIZARD_PORT ?? 4393);
const shot = (name: string) => `tests/e2e/screenshots/${name}.png`;

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(async ({ method, path, body }) => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    const res = await fetch(path, { method, headers: { 'x-simployees-token': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
    return res.json();
  }, { method, path, body }) as Promise<T>;
}

test.use({ baseURL: `http://127.0.0.1:${WIZARD_PORT}`, viewport: { width: 1440, height: 900 } });

test('first run walks through the wizard, then the demo company is labelled and the live company comes back intact', async ({ page }) => {
  // 1. first run: any page leads to the wizard
  await page.goto('/employees');
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByRole('heading', { name: 'Name your company', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Explore the demo company instead' })).toBeVisible();
  await page.getByLabel('Company name').fill('Wizard Works');
  await page.getByRole('button', { name: 'Continue' }).click();

  // 2. provider: the mock runtime is available in test mode
  await expect(page.getByRole('heading', { name: 'Choose a provider', level: 1 })).toBeVisible();
  const providers = page.getByRole('list', { name: 'Providers' });
  await expect(providers.getByText('Mock (test)')).toBeVisible();
  await expect(providers.locator('li', { hasText: 'Mock (test)' }).getByText('Available')).toBeVisible();
  // a reload resumes at the saved step
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Choose a provider', level: 1 })).toBeVisible();
  await page.screenshot({ path: shot('m6-wizard') });
  await page.getByRole('button', { name: 'Continue' }).click();

  // 3. hire the first employee (Quick Hire)
  await expect(page.getByRole('heading', { name: 'Hire your first employee', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await page.getByRole('button', { name: 'Hire an employee' }).click();
  const hire = page.getByRole('dialog', { name: 'Hire an agent' });
  await hire.getByLabel('Name').fill('Ines');
  await hire.getByLabel('Role').fill('Software engineer');
  await hire.getByLabel('Provider and model').selectOption('mock::mock');
  await hire.getByRole('button', { name: 'Hire agent' }).click();
  await expect(hire).toBeHidden();
  await expect(page.getByRole('list', { name: 'Hired' })).toContainText('Ines');
  await page.getByRole('button', { name: 'Continue' }).click();

  // 4. connect a project: a folder that is not a git repository is refused with a clear reason; then skip
  await expect(page.getByRole('heading', { name: 'Connect a project', level: 1 })).toBeVisible();
  await page.getByLabel('Repository folder').fill(tmpdir());
  await page.getByRole('button', { name: 'Connect repository' }).click();
  await expect(page.getByRole('alert')).toContainText(/not inside a git repository|does not exist/);
  await page.getByRole('button', { name: 'Skip for now' }).click();

  // 5. assign the first task
  await expect(page.getByRole('heading', { name: 'Assign the first task', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Assign a task' }).click();
  const assign = page.getByRole('dialog', { name: 'Assign a task' });
  await assign.getByLabel('Title').fill('Write the welcome page');
  await assign.getByLabel('Assign to').selectOption({ label: 'Ines' });
  await assign.getByRole('button', { name: 'Assign task' }).click();
  await expect(assign).toBeHidden();
  await expect(page.getByRole('list', { name: 'Assigned tasks' })).toContainText('Write the welcome page');
  await page.getByRole('button', { name: 'Continue' }).click();

  // 6. land on Headquarters and watch
  await page.getByRole('button', { name: 'Go to Headquarters' }).click();
  await expect(page).toHaveURL(/\/hq$/);
  await expect(page.getByRole('list', { name: 'People in the office' }).getByText(/^Ines — /)).toBeAttached();
  await expect(page.getByText('Wizard Works')).toBeVisible();
  await page.goto('/employees');
  await expect(page).toHaveURL(/\/employees$/); // the wizard is done: no redirect

  // switch to the demo company from Settings (with a confirm)
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Switch to demo' }).click();
  const confirm = page.getByRole('dialog', { name: 'Switch to the demo company?' });
  await expect(confirm).toContainText('stops first');
  await confirm.getByRole('button', { name: 'Stop work and open the demo' }).click();
  await expect(page).toHaveURL(/\/hq$/);
  const banner = page.getByRole('status', { name: 'Demo company' });
  await expect(banner).toHaveText(/DEMO COMPANY — simulated activity, no AI is running/);
  await expect(page.getByText('Simployees Demo Co.')).toBeVisible();
  const office = page.getByRole('list', { name: 'People in the office' });
  await expect(office.getByText(/^Mara Quill — .*\(simulated\)$/)).toBeAttached();
  await expect(office.locator('li')).toHaveCount(9);
  await expect(office.getByText(/^Ines — /)).toHaveCount(0);
  // the seeded approvals ask for a decision, marked simulated; approving one only resolves the demo request
  const ask = page.getByRole('group', { name: 'Approval request from Remy Cole' });
  await expect(ask.getByText('SIMULATED')).toBeVisible();
  await page.waitForTimeout(1500); // let the walk to the desks finish before the picture
  await page.screenshot({ path: shot('m6-demo') });

  // U2 / F8: with both approval toasts up, a real click on Settings -> "Switch to live" must reach the button
  await page.getByRole('link', { name: 'Settings' }).click();
  const stack = page.getByRole('region', { name: 'Approval requests' });
  await expect(stack.getByRole('group')).toHaveCount(2);
  const header = (await page.getByRole('banner').boundingBox())!;
  const stackBox = (await stack.boundingBox())!;
  expect(stackBox.y, 'the toasts stay clear of the top bar').toBeGreaterThanOrEqual(header.y + header.height);
  expect(stackBox.height, 'the stack is capped in height').toBeLessThanOrEqual(900 * 0.45 + 1);
  await page.getByRole('button', { name: 'Switch to live' }).click(); // Playwright fails this click if a toast intercepts it
  const back = page.getByRole('dialog', { name: 'Switch back to your live company?' });
  await expect(back).toBeVisible();
  await back.getByRole('button', { name: 'Cancel' }).click();
  await expect(back).toBeHidden();
  await page.screenshot({ path: shot('m6-demo-settings') });

  await ask.getByRole('button', { name: 'Approve' }).click();
  await expect(ask).toBeHidden();
  const theo = page.getByRole('group', { name: 'Approval request from Theo Brandt' });
  await theo.getByRole('button', { name: 'Later' }).click();
  await expect(theo).toBeHidden();
  await page.reload(); // dismissal is remembered for that approval, across reloads
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(theo).toHaveCount(0);

  // the banner is on every page, and lists tag simulated rows
  await page.getByRole('link', { name: 'Employees' }).click();
  await expect(banner).toBeVisible();
  await expect(page.getByText('SIMULATED').first()).toBeVisible();
  await page.getByRole('link', { name: 'Knowledge' }).click();
  await expect(page.locator('li', { hasText: 'Release checklist' }).getByText('SIMULATED')).toBeVisible();
  await page.getByRole('link', { name: 'Communications' }).click();
  await expect(banner).toBeVisible();
  const providers2 = await api<{ id: string }[]>(page, 'GET', '/api/providers');
  expect(providers2.map((p) => p.id)).toEqual(['demo']);

  // back to live: everything from before is there, nothing from the demo came along
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Switch to live' }).click();
  await page.getByRole('dialog', { name: 'Switch back to your live company?' }).getByRole('button', { name: 'Open the live company' }).click();
  await expect(page).toHaveURL(/\/hq$/);
  await expect(page.getByRole('status', { name: 'Demo company' })).toHaveCount(0);
  await expect(page.getByText('Wizard Works')).toBeVisible();
  const emps = await api<{ name: string }[]>(page, 'GET', '/api/employees');
  expect(emps.map((e) => e.name)).toEqual(['Ines']);
  const tasks = await api<{ title: string }[]>(page, 'GET', '/api/tasks');
  expect(tasks.map((t) => t.title)).toEqual(['Write the welcome page']);
});
