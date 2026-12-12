import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closeContext, openContext, type AppContext } from '../../src/context';
import { createDepartment, createEmployee } from '../../src/org/repo';
import { OllamaAdapter } from '../../src/runtime/ollama/ollama';
import { updateSettings } from '../../src/settings';
import { TEST_PORT } from '../helpers/testApp';

/**
 * P1 items 15, 16, 18 and 20, LIVE with the installed local model (SIMPLOYEES_LIVE_OLLAMA=1): short supervised scenarios
 * in a disposable company. The CEO's message names the situation; what the employees do with it (which tools, which
 * colleague, what they say) is the model's own. Each check reads the server's records, never the model's claims.
 */
const live = process.env.SIMPLOYEES_LIVE_OLLAMA === '1';
const MODEL = process.env.SIMPLOYEES_LIVE_MODEL ?? 'qwen2.5:7b';
const URL = 'http://127.0.0.1:11434';
const dirs: string[] = []; const opened: AppContext[] = [];
afterEach(async () => {
  for (const c of opened.splice(0)) await closeContext(c).catch(() => {});
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function boot(dir: string) {
  const ctx = await openContext({ host: '127.0.0.1', port: TEST_PORT, dataDir: dir, allowRemote: false },
    { adapters: [new OllamaAdapter(() => URL, 120_000)], orchestrator: { backoffMs: [1500] } });
  opened.push(ctx);
  updateSettings(ctx.db, { defaultProvider: 'ollama', defaultModel: MODEL, ollamaUrl: URL, maxStepsPerTurn: 8, maxConcurrentAgents: 1 });
  return ctx;
}
async function company() {
  const dir = mkdtempSync(join(tmpdir(), 'simployees-live-collab-')); dirs.push(dir);
  const ctx = await boot(dir);
  const ops = createDepartment(ctx.db, { name: 'Operations' });
  const perms = { safe: 'allow', message: 'allow', write: 'deny', exec: 'deny', network: 'deny' };
  const hire = (name: string, role: string, managerId?: string) => createEmployee(ctx.db, {
    name, role, title: role, provider: 'ollama', model: MODEL, departmentId: ops.id, autonomy: 'autonomous', permissionProfile: 'custom', permissions: perms,
    ...(managerId ? { managerId } : {}),
  } as never);
  const mia = hire('Mia', 'Operations manager');
  const ivan = hire('Ivan', 'Operations analyst', mia.id);
  const vera = hire('Vera', 'Quality reviewer', mia.id);
  return { ctx, dir, mia, ivan, vera };
}
const ask = (ctx: AppContext, to: string, body: string) => ctx.messaging.send({ senderId: 'ceo', recipientId: to, type: 'chat', body });
const calls = (ctx: AppContext, empId: string) => ctx.db.raw.prepare(
  "SELECT o.name, o.status, o.args, o.result FROM tool_ops o WHERE o.employee_id = ? ORDER BY o.rowid").all(empId) as { name: string; status: string; args: string; result: string | null }[];
const log = (label: string, v: unknown) => console.log(`LIVE ${label}:`, JSON.stringify(v).slice(0, 1500));

describe.skipIf(!live)(`LIVE collaboration (${MODEL})`, () => {
  it('item 15: a manager hands a task to her report, who works on it', async () => {
    const { ctx, mia, ivan } = await company();
    // the brief is in the task itself: the assignment wakes Mia, and her first turn reads it
    const task = ctx.tasks.create({ title: 'Count the open supplier invoices',
      description: 'Mia: do not do this yourself. Hand it to Ivan, your analyst, with delegate_task and a short note. Ivan: answer with the number (there are 7 open invoices) and report_completion.',
      assigneeId: mia.id }, 'ceo');
    await ctx.orchestrator.onIdle();
    const t1 = ctx.tasks.get(task.id);
    log('item15 mia calls', calls(ctx, mia.id).map((c) => `${c.name}:${c.status}:${c.args.slice(0, 120)} => ${(c.result ?? '').slice(0, 200)}`));
    log('item15 ivan calls', calls(ctx, ivan.id).map((c) => `${c.name}:${c.status}`));
    log('item15 task', { status: t1.status, assignee: t1.assigneeId === ivan.id ? 'Ivan' : t1.assigneeId });
    expect(t1.assigneeId).toBe(ivan.id);
    expect(calls(ctx, mia.id).some((c) => c.name === 'delegate_task' && c.status === 'done')).toBe(true);
    expect(calls(ctx, ivan.id).length).toBeGreaterThan(0); // the hand-off woke Ivan and he acted on it
  }, 600_000);

  it('item 16: an employee asks a colleague for help and the colleague answers', async () => {
    const { ctx, ivan, vera } = await company();
    ask(ctx, ivan.id, 'Ivan, you are unsure which date format our reports use. Ask Vera for help with request_help (to: "Vera"), then wait for her answer.');
    await ctx.orchestrator.onIdle();
    const help = ctx.db.raw.prepare("SELECT id, sender_id, recipient_id, body FROM messages WHERE type = 'help' AND sender_id = ?").all(ivan.id) as { recipient_id: string }[];
    const answers = ctx.db.raw.prepare("SELECT body FROM messages WHERE sender_id = ? AND recipient_id = ?").all(vera.id, ivan.id) as { body: string }[];
    log('item16', { help: help.length, toVera: help.filter((h) => h.recipient_id === vera.id).length, answers: answers.map((a) => a.body.slice(0, 200)) });
    expect(help.some((h) => h.recipient_id === vera.id)).toBe(true);
    expect(answers.length).toBeGreaterThan(0);
  }, 600_000);

  it('item 18: a reviewer rejects work that misses the criteria; the author reworks it; the second review approves', async () => {
    const { ctx, ivan, vera } = await company();
    const task = ctx.tasks.create({
      title: 'Write the greeting line', description: 'Write one greeting line for new customers.',
      acceptanceCriteria: ['The line contains the word "Welcome"', 'The line mentions Simployees'], assigneeId: ivan.id, reviewerId: vera.id,
    } as never, 'ceo');
    // the first submission misses both criteria: written by the CEO's test fixture, not by a model
    ctx.tasks.transition(task.id, 'in_progress', ivan.id as never);
    ctx.tasks.requestReview(task.id, ivan.id, { summary: 'Draft: "Hello there, nice to see you."', evidence: [{ kind: 'note', summary: 'Hello there, nice to see you.' }] as never });
    await ctx.orchestrator.onIdle();
    const afterFirst = ctx.tasks.get(task.id);
    const reviews1 = calls(ctx, vera.id).filter((c) => c.name === 'review_task');
    log('item18 first review', { status: afterFirst.status, reviews: reviews1.map((r) => r.args) });
    expect(reviews1.some((r) => /"verdict":"changes"/.test(r.args))).toBe(true);
    // the author gets the rejection and reworks on his own
    await ctx.orchestrator.onIdle();
    const ivanCalls = calls(ctx, ivan.id);
    log('item18 ivan', ivanCalls.map((c) => `${c.name}:${c.status}:${c.args.slice(0, 160)} => ${(c.result ?? '').slice(0, 200)}`));
    log('item18 final', { status: ctx.tasks.get(task.id).status, vera: calls(ctx, vera.id).filter((c) => c.name === 'review_task').map((r) => r.args) });
    // the rework reaches the reviewer by either route (request_review or report_completion on a reviewed task)
    expect(ivanCalls.some((c) => ['request_review', 'report_completion'].includes(c.name) && c.status === 'done' && /welcome/i.test(c.args) && /simployees/i.test(c.args))).toBe(true);
    expect(calls(ctx, vera.id).filter((c) => c.name === 'review_task').some((r) => /"verdict":"approve"/.test(r.args))).toBe(true);
  }, 900_000);

  it('item 20: what an employee remembers before a restart, she finds after it', async () => {
    const { ctx, dir, mia } = await company();
    ask(ctx, mia.id, 'Mia, please remember this for later with your remember tool: our biggest client Walrus Ltd pays only by bank transfer, never by card.');
    await ctx.orchestrator.onIdle();
    log('item20 before', calls(ctx, mia.id).map((c) => `${c.name}:${c.status}`));
    expect(calls(ctx, mia.id).some((c) => c.name === 'remember' && c.status === 'done')).toBe(true);
    await closeContext(ctx); opened.splice(opened.indexOf(ctx), 1);
    const again = await boot(dir);
    ask(again, mia.id, 'Mia, a Walrus Ltd invoice is due. How do they pay? Reply to me in one sentence.');
    await again.orchestrator.onIdle();
    const reply = again.db.raw.prepare("SELECT body FROM messages WHERE sender_id = ? AND recipient_id = 'ceo' ORDER BY created_at DESC LIMIT 1").get(mia.id) as { body: string } | undefined;
    log('item20 after', { calls: calls(again, mia.id).map((c) => `${c.name}:${c.status}`), reply: reply?.body });
    expect(reply?.body ?? '').toMatch(/bank transfer/i);
  }, 600_000);
});
