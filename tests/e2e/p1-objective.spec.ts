import { expect, test } from '@playwright/test';

test('manual objective waits for preview, dispatches once and names the blocking owner', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/projects');
  // Playwright's disposable company only. Leave the prerequisite unfinished so no turn starts.
  const project = await page.evaluate(async () => {
    const token = document.querySelector('meta[name="simployees-token"]')?.getAttribute('content') ?? '';
    async function post(path: string, body: unknown) {
      const result = await fetch('/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-simployees-token': token }, body: JSON.stringify(body) });
      if (!result.ok) throw Error(await result.text());
      return result.json();
    }
    const boot = await fetch('/api/bootstrap', { headers: { 'x-simployees-token': token } });
    if (!(await boot.json()).testMode) throw Error('Requires the test runtime');
    const a = await post('employees', { name: 'Quinn North', role: 'Engineer', provider: 'mock', model: 'mock' });
    const b = await post('employees', { name: 'Jae Park', role: 'Reviewer', provider: 'mock', model: 'mock' });
    const p = await post('projects', { name: 'Release rehearsal', members: [{ employeeId: a.id }, { employeeId: b.id }] });
    const dep = await post('tasks', { title: 'Confirm release date', projectId: p.id });
    return { id: p.id, owner: a.id, reviewer: b.id, dep: dep.id };
  });
  await page.goto('/projects/' + project.id);
  await expect(page.getByRole('heading', { name: 'Release rehearsal' })).toBeVisible();
  const posts: unknown[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().endsWith('/api/tasks')) posts.push(req.postDataJSON());
  });
  await page.keyboard.press('Control+k');
  await page.locator('#palette-input').fill('Release checklist');
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Plan objective').click();
  await dialog.getByLabel('Project', { exact: true }).selectOption(project.id);
  await dialog.getByLabel('Proposed owner').selectOption(project.owner);
  await dialog.getByLabel('Reviewer').selectOption(project.reviewer);
  await dialog.getByLabel('Acceptance criteria').fill('Include test evidence');
  await dialog.getByLabel(/Confirm release date/).check();
  await dialog.getByText('Preview task').press('Enter');
  await expect(dialog.getByText('Release checklist')).toBeVisible();
  expect(posts).toHaveLength(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByText('Dispatch task').press('Enter');
  await expect(dialog).toBeHidden();
  expect(posts).toEqual([{ title: 'Release checklist', description: '', projectId: project.id, assigneeId: project.owner,
    reviewerId: project.reviewer, requiresApproval: true, acceptanceCriteria: ['Include test evidence'], dependsOn: [project.dep] }]);
  const row = page.getByRole('listitem').filter({ hasText: 'Release checklist' });
  await expect(row.getByText('Waiting on Confirm release date')).toBeVisible();
  await row.getByText('Details & evidence').press('Enter');
  await expect(dialog.getByText('Unverified', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Owner · Quinn North/)).toContainText('Jae Park');
  await expect(dialog.getByText('Include test evidence')).toBeVisible();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // A task notification must open its own evidence even with a different search active.
  await page.goto('/deliverables');
  await page.getByLabel('Find a deliverable').fill('unrelated');
  await page.getByRole('button', { name: 'CEO inbox' }).press('Enter');
  const inbox = page.getByRole('dialog', { name: 'CEO inbox' });
  await inbox.getByRole('button', { name: 'Activity' }).press('Enter');
  const event = inbox.getByRole('listitem').filter({ hasText: 'Release checklist' }).first();
  await event.getByRole('link', { name: 'Review task' }).press('Enter');
  await expect(inbox).toBeHidden();
  const preview = page.getByLabel('Task preview');
  await expect(preview.getByRole('heading', { name: 'Release checklist' })).toBeVisible();
  await expect(preview.getByText('Unverified', { exact: true })).toBeVisible();
  expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(preview.getByRole('heading', { name: 'Release checklist' })).toBeInViewport();
  await page.screenshot({ path: 'tests/e2e/screenshots/task-review-mobile.png' });
  await preview.getByRole('link', { name: /Waiting on Confirm release date/ }).press('Enter');
  await expect(preview.getByRole('heading', { name: 'Confirm release date' })).toBeVisible();
});
