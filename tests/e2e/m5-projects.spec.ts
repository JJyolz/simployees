import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// Milestone 5, Task 19: the CEO connects a throwaway git repo (in the OS temp dir, beside the server's temp data dir),
// Vega (scripted in tests/e2e/fixtures/two-agents.json) writes checkout.md in her own worktree and commits it, the CEO
// reads the diff in the Code tab, requests the merge, approves it, and the file is on main.
const shot = (name: string) => `tests/e2e/screenshots/${name}.png`;

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(async ({ method, path, body }) => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    const res = await fetch(path, { method, headers: { 'x-simployees-token': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
    return res.json();
  }, { method, path, body }) as Promise<T>;
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
  cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
}).trim();

let repo = '';
test.beforeAll(() => {
  repo = realpathSync.native(mkdtempSync(join(tmpdir(), 'simployees-e2e-repo-')));
  // never the Simployees repo: the test repo must live under the OS temp dir
  expect(relative(realpathSync.native(tmpdir()), repo).startsWith('..')).toBe(false);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Shop Owner');
  git(repo, 'config', 'user.email', 'owner@example.invalid');
  git(repo, 'config', 'core.autocrlf', 'false'); // the same line endings whatever the machine's git config says
  writeFileSync(join(repo, 'README.md'), '# Shop\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial');
});
test.afterAll(() => { if (repo) rmSync(repo, { recursive: true, force: true }); });

test.use({ viewport: { width: 1440, height: 1000 } });

test('connect a repo, an employee commits in her worktree, the CEO reads the diff, approves the merge', async ({ page }) => {
  await page.goto('/employees');
  const vega = await api<{ id: string }>(page, 'POST', '/api/employees', { name: 'Vega', role: 'Frontend engineer', provider: 'mock', model: 'mock' });
  // she may write and commit without asking, so the scripted turn runs straight through (an explicit escalation)
  await api(page, 'PATCH', `/api/employees/${vega.id}`, {
    permissionProfile: 'custom', autonomy: 'autonomous', permissions: { safe: 'allow', message: 'allow', write: 'allow', exec: 'allow' }, confirmEscalation: true,
  });

  // New project, Vega as member
  await page.getByRole('link', { name: 'Projects' }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'New project' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'New project' });
  await dlg.getByLabel('Name').fill('Vega shop');
  await dlg.getByRole('button', { name: 'Create project' }).click();
  await expect(dlg).toBeHidden();
  const detail = page.getByRole('region', { name: 'Vega shop' });
  await detail.getByRole('tab', { name: 'Team' }).click();
  await detail.getByRole('checkbox', { name: 'Vega' }).first().check();
  await detail.getByRole('button', { name: 'Save members' }).click();
  await expect(detail.getByRole('button', { name: 'Save members' })).toBeDisabled();

  // Connect the repository
  await detail.getByRole('tab', { name: 'Code' }).click();
  await detail.getByLabel('Repository folder').fill(repo);
  await detail.getByRole('button', { name: 'Connect repository' }).click();
  await expect(detail.getByText(repo)).toBeVisible();

  // Assign a task; Vega writes, commits and reports
  await detail.getByRole('tab', { name: 'Tasks' }).click();
  await detail.getByRole('button', { name: 'New task' }).click();
  const assign = page.getByRole('dialog', { name: 'Assign a task' });
  await assign.getByLabel('Title').fill('Describe the checkout');
  await assign.getByLabel('Assign to').selectOption(vega.id);
  await assign.getByRole('button', { name: 'Assign task' }).click();
  await expect(assign).toBeHidden();
  await expect(detail.getByRole('region', { name: 'Awaiting approval' }).getByText('Describe the checkout', { exact: true })).toBeVisible({ timeout: 30_000 });

  // The diff in the Code tab
  await detail.getByRole('tab', { name: 'Code' }).click();
  const worktrees = detail.getByRole('list', { name: 'Worktrees' });
  await expect(worktrees.getByText('1 ahead')).toBeVisible();
  await worktrees.getByRole('button', { name: 'View diff' }).click();
  const diff = detail.getByLabel(/^Diff of simployees\/vega-/);
  await expect(diff).toContainText('+Pay with one click.');

  // Request the merge; nothing happens until the CEO approves
  await worktrees.getByRole('button', { name: 'Request merge' }).click();
  const requests = detail.getByRole('list', { name: 'Merge requests' });
  await expect(requests).toContainText('merge simployees/vega-');
  expect(git(repo, 'ls-files')).not.toContain('checkout.md');
  await diff.scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot('m5-projects'), animations: 'disabled' });
  await requests.getByRole('button', { name: 'Approve merge' }).click();
  // the outcome is kept on the worktree row, not only in a toast
  await expect(worktrees.getByLabel("Last merge of Vega's branch")).toContainText('Merged');

  // On main, through the API and on disk
  const project = (await api<{ id: string; name: string }[]>(page, 'GET', '/api/projects')).find((p) => p.name === 'Vega shop')!;
  const history = await api<{ subject: string }[]>(page, 'GET', `/api/projects/${project.id}/history?branch=main`);
  expect(history[0]!.subject).toMatch(/^Merge simployees\/vega-.* into main/);
  expect(history.map((c) => c.subject)).toContain('feat: describe the checkout');
  expect(readFileSync(join(repo, 'checkout.md'), 'utf8')).toContain('Pay with one click.');
  expect(git(repo, 'status', '--porcelain')).toBe('');
});
