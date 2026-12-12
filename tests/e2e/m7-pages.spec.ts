import { expect, test } from '@playwright/test';

// Task 24: one current screenshot of every page in the nav (apps/web/src/nav.ts), taken after the other specs
// have filled the shared server with employees, tasks, messages and meetings (files run in name order).
const PAGES = [
  ['hq', 'Headquarters'], ['command', 'Command Center'], ['employees', 'Employees'], ['org', 'Organization'],
  ['projects', 'Projects'], ['comms', 'Communications'], ['meetings', 'Meetings'], ['workflows', 'Workflows'],
  ['knowledge', 'Knowledge'], ['skills', 'Skills'], ['analytics', 'Analytics'], ['settings', 'Settings'],
] as const;

test.use({ viewport: { width: 1440, height: 900 } });

for (const [path, label] of PAGES) {
  test(`page screenshot: ${label}`, async ({ page }) => {
    await page.goto(`/${path}`);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await expect(page.getByRole('navigation').getByRole('link', { name: label }).first()).toHaveAttribute('aria-current', 'page');
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `tests/e2e/screenshots/page-${path}.png`, animations: 'disabled' });
  });
}
