import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closeContext, openContext, type AppContext } from '../../src/context';
import { recoverOnBoot } from '../../src/orchestrator/reconcile';
import { createEmployee } from '../../src/org/repo';
import { MockAdapter } from '../../src/runtime/mock/mock';
import type { ChatMessage, ToolCall, TurnSink } from '../../src/runtime/types';
import { updateSettings } from '../../src/settings';
import { workspaceRootFor } from '../../src/tools/workspace/jail';
import { TEST_PORT } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

/**
 * P0 / B: a crash during a turn never repeats an effect that already happened. Finished calls are journaled and
 * shown to the recovery turn; an exact repeat returns the journaled result; a call whose outcome is unknown is held
 * until the CEO decides.
 */

const dirs: string[] = [];
const open: AppContext[] = [];
afterEach(async () => {
  for (const c of open.splice(0)) await closeContext(c).catch(() => {});
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Polls until `fn` returns a value, and returns it. */
async function until<T>(fn: () => T | undefined): Promise<T> {
  let v: T | undefined;
  await waitFor(() => (v = fn()) !== undefined);
  return v!;
}
const q = (ctx: AppContext, sql: string, ...p: unknown[]) => ctx.db.raw.prepare(sql).all(...(p as never[])) as any[];
const one = (ctx: AppContext, sql: string, ...p: unknown[]) => ctx.db.raw.prepare(sql).get(...(p as never[])) as any;
const hire = (ctx: AppContext, name: string, extra: Record<string, unknown> = {}) =>
  createEmployee(ctx.db, { name, role: `${name} role`, provider: 'mock', ...extra } as never);
const history = (ctx: AppContext, employeeId: string): ChatMessage[] =>
  JSON.parse(one(ctx, 'SELECT h.messages FROM session_history h JOIN sessions s ON s.id = h.session_id WHERE s.employee_id = ? ORDER BY s.rowid DESC LIMIT 1', employeeId).messages);

async function company(dataDir?: string) {
  const dir = dataDir ?? mkdtempSync(join(tmpdir(), 'simployees-p0-crash-'));
  if (!dataDir) dirs.push(dir);
  const mock = new MockAdapter();
  const ctx = await openContext({ host: '127.0.0.1', port: TEST_PORT, dataDir: dir, allowRemote: false }, { adapters: [mock], orchestrator: { backoffMs: [10], abortGraceMs: 50 } });
  open.push(ctx);
  if (!dataDir) updateSettings(ctx.db, { defaultProvider: 'mock' });
  return { ctx, mock, dir };
}

/**
 * The next turn of `employeeId` runs `calls` through the real tool host, then hangs and ignores abort, as a process
 * that dies mid-turn: nothing after the calls is ever written. Returns the sink so a test can make a late call.
 */
function crashAfter(mock: MockAdapter, employeeId: string, calls: ToolCall[]): { sink: Promise<TurnSink> } {
  const run = mock.runTurn.bind(mock);
  let got!: (s: TurnSink) => void;
  const sink = new Promise<TurnSink>((r) => { got = r; });
  let used = false;
  mock.runTurn = async (req, s, signal) => {
    if (req.employeeId !== employeeId || used) return run(req, s, signal);
    used = true;
    for (const c of calls) {
      s.toolCall(c);
      s.toolResult(c, await s.executeTool(c));
    }
    got(s);
    return new Promise(() => {}); // the process "dies" here
  };
  return { sink };
}

/** Kill: close without the turn settling (it never returns), then reopen on the same folder and run boot recovery. */
async function crashAndBoot(c: { ctx: AppContext; dir: string }, before?: (mock: MockAdapter) => void) {
  await closeContext(c.ctx);
  open.splice(open.indexOf(c.ctx), 1);
  const n = await company(c.dir);
  before?.(n.mock); // what the model answers in the recovery turn, which boot recovery starts at once
  return { ...n, rec: recoverOnBoot(n.ctx) };
}

describe('P0-B: a crash after an effect, before the turn finished', () => {
  it('the recovery turn sees the calls that ran; an exact repeat is not run again; the request is not re-delivered', async () => {
    const c = await company();
    const a = hire(c.ctx, 'Ada', { autonomy: 'autonomous' });
    const b = hire(c.ctx, 'Bob', { autonomy: 'manual' });
    const send = { id: 'call_1', name: 'send_message', args: { to: b.id, body: 'Deploy plan v1' } };
    const { sink } = crashAfter(c.mock, a.id, [send]);
    c.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'Tell Bob the deploy plan' });
    await sink;
    expect(q(c.ctx, 'SELECT body FROM messages WHERE recipient_id = ?', b.id)).toHaveLength(1);

    // the model repeats the same call (a 7B model often does): it must not send twice
    const n = await crashAndBoot(c, (m) => m.script(a.id, [{ tool: 'send_message', args: { to: b.id, body: 'Deploy plan v1' } }, { text: 'Done.' }]));
    await n.ctx.orchestrator.onIdle();

    expect(q(n.ctx, 'SELECT body FROM messages WHERE recipient_id = ?', b.id)).toEqual([{ body: 'Deploy plan v1' }]);
    const acts = q(n.ctx, 'SELECT status, reason FROM activations WHERE employee_id = ? ORDER BY rowid', a.id);
    expect(acts.map((x) => x.status)).toEqual(['interrupted', 'done']);
    // the CEO request is part of the recovered turn, not delivered again as new
    expect(q(n.ctx, "SELECT delivery_status FROM messages WHERE recipient_id = ?", a.id)).toEqual([{ delivery_status: 'delivered' }]);
    const h = history(n.ctx, a.id);
    expect(h.filter((m) => m.content.includes('Tell Bob the deploy plan'))).toHaveLength(1);
    const call = h.find((m) => m.toolCalls?.some((x) => x.id === 'call_1'));
    expect(call).toBeDefined();
    expect(h.find((m) => m.role === 'tool' && m.toolCallId === 'call_1')?.content).toBeTruthy();
    const replay = h.filter((m) => m.role === 'tool' && m.name === 'send_message').at(-1)!;
    expect(replay.content).toMatch(/already ran before the server restarted/i);
  });

  it('a different call after recovery still runs (legitimate work is not blocked)', async () => {
    const c = await company();
    const a = hire(c.ctx, 'Ada');
    const b = hire(c.ctx, 'Bob', { autonomy: 'manual' });
    crashAfter(c.mock, a.id, [{ id: 'c1', name: 'send_message', args: { to: b.id, body: 'part 1' } }]);
    c.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'send both parts' });
    await waitFor(() => q(c.ctx, 'SELECT 1 FROM messages WHERE recipient_id = ?', b.id).length === 1);
    const n = await crashAndBoot(c, (m) => m.script(a.id, [{ tool: 'send_message', args: { to: b.id, body: 'part 2' } }, { text: 'ok' }]));
    await n.ctx.orchestrator.onIdle();
    expect(q(n.ctx, 'SELECT body FROM messages WHERE recipient_id = ? ORDER BY rowid', b.id).map((m) => m.body)).toEqual(['part 1', 'part 2']);
  });

  it('task creation and file writes that ran before the crash are not repeated', async () => {
    const c = await company();
    const a = hire(c.ctx, 'Ada', { permissionProfile: 'builder', autonomy: 'autonomous' });
    const calls = [
      { id: 'c1', name: 'create_task', args: { title: 'Write the summary' } },
      { id: 'c2', name: 'write_file', args: { path: 'notes.md', content: 'v1\n' } },
    ];
    crashAfter(c.mock, a.id, calls);
    c.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'plan it' });
    await waitFor(() => q(c.ctx, "SELECT 1 FROM tool_ops WHERE status = 'done'").length === 2, 3000).catch((e) => {
      throw new Error(`${e.message}: ${JSON.stringify(q(c.ctx, 'SELECT name, status, result FROM tool_ops'))}`);
    });
    const n = await crashAndBoot(c, (m) => m.script(a.id, [
      { tool: 'create_task', args: { title: 'Write the summary' } },
      { tool: 'write_file', args: { path: 'notes.md', content: 'v1\n' } },
      { text: 'ok' },
    ]));
    await n.ctx.orchestrator.onIdle();
    expect(q(n.ctx, "SELECT title FROM tasks WHERE title = 'Write the summary'")).toHaveLength(1);
    expect(q(n.ctx, "SELECT name, status FROM tool_ops WHERE employee_id = ? ORDER BY rowid", a.id).map((o) => `${o.name}:${o.status}`))
      .toEqual(['create_task:done', 'write_file:done', 'create_task:replayed', 'write_file:replayed']);
  });
});

describe('P0-B: a crash while a call was running (outcome unknown)', () => {
  async function uncertain(repeat = true) {
    const c = await company();
    const a = hire(c.ctx, 'Ada');
    const b = hire(c.ctx, 'Bob', { autonomy: 'manual' });
    crashAfter(c.mock, a.id, [{ id: 'c1', name: 'send_message', args: { to: b.id, body: 'pay invoice 7' } }]);
    c.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'tell Bob' });
    await waitFor(() => q(c.ctx, "SELECT 1 FROM tool_ops WHERE status = 'done'").length === 1);
    // the effect happened but the process died before the journal said so
    c.ctx.db.raw.prepare("UPDATE tool_ops SET status = 'started', result = NULL, ended_at = NULL").run();
    const n = await crashAndBoot(c, (m) => {
      if (repeat) m.script(a.id, [{ tool: 'send_message', args: { to: b.id, body: 'pay invoice 7' } }, { text: 'ok' }]);
    });
    return { ...n, a, b };
  }

  it('boot marks it uncertain and says so; it is never re-run on its own', async () => {
    const n = await uncertain(false);
    await n.ctx.orchestrator.onIdle();
    expect(one(n.ctx, 'SELECT status FROM tool_ops').status).toBe('uncertain');
    expect(q(n.ctx, 'SELECT 1 FROM messages WHERE recipient_id = ?', n.b.id)).toHaveLength(1);
    expect(q(n.ctx, "SELECT payload FROM events WHERE type = 'system.notice'").some((e) => /may or may not have/i.test(e.payload))).toBe(true);
    const h = history(n.ctx, n.a.id);
    expect(h.find((m) => m.role === 'tool' && m.toolCallId === 'c1')?.content).toMatch(/unknown/i);
  });

  it('a repeat asks the CEO first; a denial keeps it from running', async () => {
    const n = await uncertain();
    const apr = await until(() => n.ctx.approvals.list('pending')[0]);
    expect(apr.summary).toMatch(/may already have run before the server restarted/i);
    n.ctx.approvals.resolve(apr.id, 'deny');
    await n.ctx.orchestrator.onIdle();
    expect(q(n.ctx, 'SELECT 1 FROM messages WHERE recipient_id = ?', n.b.id)).toHaveLength(1);
    expect(q(n.ctx, 'SELECT status FROM tool_ops ORDER BY rowid').map((o) => o.status)).toEqual(['uncertain', 'failed']); // P1: a denial keeps it holding
  });

  it('an approved repeat runs once', async () => {
    const n = await uncertain();
    const apr = await until(() => n.ctx.approvals.list('pending')[0]);
    n.ctx.approvals.resolve(apr.id, 'approve');
    await n.ctx.orchestrator.onIdle();
    expect(q(n.ctx, 'SELECT 1 FROM messages WHERE recipient_id = ?', n.b.id)).toHaveLength(2);
    expect(q(n.ctx, 'SELECT status FROM tool_ops ORDER BY rowid').map((o) => o.status)).toEqual(['resolved', 'done']);
  });
});

describe('P0-B: a crash while a call waited for the CEO', () => {
  it('nothing ran, so nothing is uncertain: the approval expires and the request goes back to the inbox', async () => {
    const c = await company();
    const a = hire(c.ctx, 'Ada'); // standard profile: write_file asks the CEO
    crashAfter(c.mock, a.id, [{ id: 'c1', name: 'write_file', args: { path: 'x.md', content: 'x' } }]);
    c.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'write x.md' });
    await until(() => c.ctx.approvals.list('pending')[0]);
    const n = await crashAndBoot(c);
    expect(q(n.ctx, 'SELECT status FROM tool_ops')).toEqual([]);
    expect(n.ctx.approvals.list()[0]!.status).toBe('expired');
    expect(n.rec.continued).toBe(0);
  });
});

describe('P0-B: approved commands and late results', () => {
  it('an approved command that ran before the crash is not run again and needs no new approval', async () => {
    const c = await company();
    updateSettings(c.ctx.db, { commandAllowlist: ['node'] });
    const a = hire(c.ctx, 'Ada');
    const ws = workspaceRootFor(c.ctx, a as never, undefined as never);
    writeFileSync(join(ws, 'count.js'), 'require("fs").appendFileSync("count.txt", "x");\n');
    const argv = ['node', 'count.js'];
    // Ada's standard profile asks the CEO for exec: approve it, it runs, then the process dies
    crashAfter(c.mock, a.id, [{ id: 'c1', name: 'run_command', args: { argv } }]);
    c.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'count' });
    const apr = await until(() => c.ctx.approvals.list('pending')[0]);
    c.ctx.approvals.resolve(apr.id, 'approve');
    await waitFor(() => q(c.ctx, "SELECT 1 FROM tool_ops WHERE status = 'done'").length === 1);
    expect(readFileSync(join(ws, 'count.txt'), 'utf8')).toBe('x');

    const n = await crashAndBoot(c, (m) => m.script(a.id, [{ tool: 'run_command', args: { argv } }, { text: 'ok' }]));
    await n.ctx.orchestrator.onIdle();
    expect(readFileSync(join(ws, 'count.txt'), 'utf8')).toBe('x');
    expect(n.ctx.approvals.list().filter((x) => x.status === 'pending')).toHaveLength(0);
    expect(n.ctx.approvals.list()).toHaveLength(1); // the one approval is not consumed twice, and no new one was needed
  });

  it('a late tool call from the dead turn changes nothing after the restart', async () => {
    const c = await company();
    const a = hire(c.ctx, 'Ada', { permissionProfile: 'builder' });
    const { sink } = crashAfter(c.mock, a.id, []);
    c.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' });
    const s = await sink;
    const ws = workspaceRootFor(c.ctx, a as never, undefined as never);
    const n = await crashAndBoot(c);
    const out = await s.executeTool({ id: 'late', name: 'write_file', args: { path: 'late.md', content: 'late' } });
    expect(out.ok).toBe(false);
    expect(existsSync(join(ws, 'late.md'))).toBe(false);
    expect(q(n.ctx, "SELECT 1 FROM tool_ops WHERE call_id = 'late'")).toHaveLength(0);
  });
});
