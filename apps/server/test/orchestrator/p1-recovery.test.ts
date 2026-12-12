import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { closeContext, openContext, type AppContext } from '../../src/context';
import { recoverOnBoot } from '../../src/orchestrator/reconcile';
import { createEmployee } from '../../src/org/repo';
import { MockAdapter, type MockStep } from '../../src/runtime/mock/mock';
import type { ToolCall } from '../../src/runtime/types';
import { updateSettings } from '../../src/settings';
import { workspaceRootFor } from '../../src/tools/workspace/jail';
import { cleanupRepos, makeRepo } from '../git/helpers';
import { TEST_PORT } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

/**
 * P1 / 1: replay after a crash is scoped to the interrupted operation's recovery lineage and its workspace. An
 * identical call elsewhere (another project, a later unrelated turn) runs normally; an uncertain effect is never run
 * again without an explicit CEO approval, whatever happens to the approval request.
 */

const dirs: string[] = [];
const open: AppContext[] = [];
afterEach(async () => {
  for (const c of open.splice(0)) await closeContext(c).catch(() => {});
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
afterAll(cleanupRepos);

const q = (ctx: AppContext, sql: string, ...p: unknown[]) => ctx.db.raw.prepare(sql).all(...(p as never[])) as any[];
async function until<T>(fn: () => T | undefined): Promise<T> {
  let v: T | undefined;
  await waitFor(() => (v = fn()) !== undefined);
  return v!;
}

async function boot(dir: string, before?: (m: MockAdapter) => void) {
  const mock = new MockAdapter();
  before?.(mock);
  const ctx = await openContext({ host: '127.0.0.1', port: TEST_PORT, dataDir: dir, allowRemote: false }, { adapters: [mock], orchestrator: { abortGraceMs: 50 } });
  open.push(ctx);
  return { ctx, mock };
}
async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'simployees-p1-rec-'));
  dirs.push(dir);
  const c = await boot(dir);
  updateSettings(c.ctx.db, { defaultProvider: 'mock' });
  return { ...c, dir };
}
/** Kill: close without the hung turn settling, reopen on the same folder, run boot recovery. */
async function crashAndBoot(c: { ctx: AppContext; dir: string }, before?: (m: MockAdapter) => void) {
  await closeContext(c.ctx);
  open.splice(open.indexOf(c.ctx), 1);
  const n = await boot(c.dir, before);
  return { ...n, dir: c.dir, rec: recoverOnBoot(n.ctx) };
}
/** The employee's next turn runs `calls`, then hangs forever ignoring abort, as a process that dies mid-turn. */
function crashAfter(mock: MockAdapter, employeeId: string, calls: ToolCall[]) {
  const run = mock.runTurn.bind(mock);
  let used = false;
  mock.runTurn = async (req, s, signal) => {
    if (req.employeeId !== employeeId || used) return run(req, s, signal);
    used = true;
    for (const c of calls) { s.toolCall(c); s.toolResult(c, await s.executeTool(c)); }
    return new Promise(() => {});
  };
}
const writer = (ctx: AppContext, name: string) => createEmployee(ctx.db, {
  name, role: 'r', provider: 'mock', autonomy: 'autonomous', permissionProfile: 'custom',
  permissions: { safe: 'allow', message: 'allow', write: 'allow', exec: 'allow' },
} as never);
const write = (content = 'v1\n'): MockStep => ({ tool: 'write_file', args: { path: 'notes.md', content } });
const opsOf = (ctx: AppContext, empId: string) => q(ctx, "SELECT status FROM tool_ops WHERE employee_id = ? AND name = 'write_file' ORDER BY rowid", empId).map((o) => o.status);

describe('P1-1: recovery replay is scoped to its lineage and workspace', () => {
  it('the same relative write in another project after a crash runs there; it is not answered from the first project', async () => {
    const c = await fresh();
    const a = writer(c.ctx, 'Ada');
    const projects = [];
    for (const name of ['A', 'B']) {
      const p = c.ctx.projects.create({ name, members: [{ employeeId: a.id, role: 'member' }] });
      await c.ctx.git.connect(p.id, makeRepo());
      projects.push(p);
    }
    const [pa, pb] = projects as [typeof projects[0], typeof projects[0]];
    const ta = c.ctx.tasks.create({ title: 'A work', projectId: pa.id }, 'ceo');
    crashAfter(c.mock, a.id, [{ id: 'w1', name: 'write_file', args: { path: 'notes.md', content: 'v1\n' } }]);
    c.ctx.tasks.assign(ta.id, a.id, 'ceo');
    await waitFor(() => opsOf(c.ctx, a.id).join() === 'done');
    const wa = (await c.ctx.git.listWorktrees(pa.id))[0]!.path;
    // the recovery turn of A does not repeat the write; then Ada works on B with the identical call
    const n = await crashAndBoot(c, (m) => {
      m.script(a.id, [{ text: 'A is done.' }]);
      m.script(a.id, [write(), { text: 'B is done.' }]);
    });
    await n.ctx.orchestrator.onIdle();
    const tb = n.ctx.tasks.create({ title: 'B work', projectId: pb.id }, 'ceo');
    n.ctx.tasks.assign(tb.id, a.id, 'ceo');
    await n.ctx.orchestrator.onIdle();
    const wb = (await n.ctx.git.listWorktrees(pb.id))[0]!.path;
    expect(readFileSync(join(wa, 'notes.md'), 'utf8')).toBe('v1\n');
    expect(existsSync(join(wb, 'notes.md'))).toBe(true);
    expect(opsOf(n.ctx, a.id)).toEqual(['done', 'done']);
  });

  it('a later unrelated turn in the same workspace runs the identical call; only the recovery turn gets the replay', async () => {
    const c = await fresh();
    const a = writer(c.ctx, 'Ada');
    crashAfter(c.mock, a.id, [{ id: 'w1', name: 'write_file', args: { path: 'notes.md', content: 'v1\n' } }]);
    c.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'write notes' });
    await waitFor(() => opsOf(c.ctx, a.id).join() === 'done');
    const n = await crashAndBoot(c, (m) => {
      m.script(a.id, [{ text: 'nothing left' }]);
      m.script(a.id, [write(), { text: 'wrote again on purpose' }]);
    });
    await n.ctx.orchestrator.onIdle();
    n.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'write the notes again' });
    await n.ctx.orchestrator.onIdle();
    expect(opsOf(n.ctx, a.id)).toEqual(['done', 'done']);
  });

  it('a restart during recovery: the second recovery turn still gets the replay, exactly once', async () => {
    const c = await fresh();
    const a = writer(c.ctx, 'Ada');
    crashAfter(c.mock, a.id, [{ id: 'w1', name: 'write_file', args: { path: 'notes.md', content: 'v1\n' } }]);
    c.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'write notes' });
    await waitFor(() => opsOf(c.ctx, a.id).join() === 'done');
    // the first recovery turn dies before doing anything
    const n1 = await crashAndBoot(c, (m) => crashAfter(m, a.id, []));
    await waitFor(() => q(n1.ctx, "SELECT 1 FROM activations WHERE reason = 'recovery' AND status = 'running'").length === 1);
    const n2 = await crashAndBoot(n1, (m) => m.script(a.id, [write(), write(), { text: 'done' }]));
    expect(n2.rec.continued).toBe(1);
    await n2.ctx.orchestrator.onIdle();
    expect(opsOf(n2.ctx, a.id)).toEqual(['done', 'replayed', 'done']); // the second identical call is new work
  });
});

describe('P1-1: an uncertain effect never runs again silently', () => {
  async function uncertain(approvalTimeoutMs = 60_000) {
    const c = await fresh();
    updateSettings(c.ctx.db, { approvalTimeoutMs });
    const a = writer(c.ctx, 'Ada');
    crashAfter(c.mock, a.id, [{ id: 'w1', name: 'write_file', args: { path: 'notes.md', content: 'v1\n' } }]);
    c.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'write notes' });
    await waitFor(() => opsOf(c.ctx, a.id).join() === 'done');
    c.ctx.db.raw.prepare("UPDATE tool_ops SET status = 'started', result = NULL, ended_at = NULL").run();
    const n = await crashAndBoot(c, (m) => m.script(a.id, [write(), { text: 'ok' }]));
    return { ...n, a };
  }
  const repeatAsks = async (n: Awaited<ReturnType<typeof uncertain>>) => {
    n.mock.script(n.a.id, [write(), { text: 'ok' }]);
    n.ctx.orchestrator.enqueue({ employeeId: n.a.id, reason: 'manual', input: 'try again' });
    return until(() => n.ctx.approvals.list('pending')[0]);
  };

  it('an expired approval leaves it held: the next repeat asks again', async () => {
    const n = await uncertain(300);
    await until(() => n.ctx.approvals.list('pending')[0]);
    await waitFor(() => n.ctx.approvals.list('expired').length === 1);
    await n.ctx.orchestrator.onIdle();
    expect(q(n.ctx, 'SELECT status FROM tool_ops ORDER BY rowid')[0].status).toBe('uncertain');
    updateSettings(n.ctx.db, { approvalTimeoutMs: 60_000 });
    expect((await repeatAsks(n)).summary).toMatch(/may already have run/);
  });

  it('a denial keeps it held too: a later repeat asks again instead of running', async () => {
    const n = await uncertain();
    n.ctx.approvals.resolve((await until(() => n.ctx.approvals.list('pending')[0])).id, 'deny');
    await n.ctx.orchestrator.onIdle();
    expect(q(n.ctx, 'SELECT status FROM tool_ops ORDER BY rowid').map((o) => o.status)).toEqual(['uncertain', 'failed']);
    const again = await repeatAsks(n);
    n.ctx.approvals.resolve(again.id, 'deny');
    await n.ctx.orchestrator.onIdle();
    expect(q(n.ctx, "SELECT 1 FROM tool_ops WHERE status = 'done'")).toEqual([]);
  });

  it('Stop while the CEO is asked: nothing runs and it stays held', async () => {
    const n = await uncertain();
    await until(() => n.ctx.approvals.list('pending')[0]);
    await n.ctx.orchestrator.stopEmployee(n.a.id, 'CEO stop');
    expect(q(n.ctx, 'SELECT status FROM tool_ops ORDER BY rowid')[0].status).toBe('uncertain');
    expect(q(n.ctx, "SELECT 1 FROM tool_ops WHERE status = 'done'")).toEqual([]);
    expect(existsSync(join(workspaceRootFor(n.ctx, n.a as never), 'notes.md'))).toBe(true); // only the pre-crash effect
  });

  it('only an approval runs it, once', async () => {
    const n = await uncertain();
    n.ctx.approvals.resolve((await until(() => n.ctx.approvals.list('pending')[0])).id, 'approve');
    await n.ctx.orchestrator.onIdle();
    expect(q(n.ctx, 'SELECT status FROM tool_ops ORDER BY rowid').map((o) => o.status)).toEqual(['resolved', 'done']);
  });
});

describe('P0 item 4: a graceful shutdown mid-turn after an effect is recovered like a crash', () => {
  it('the turn is continued at boot; the request is not delivered again as new; the effect is not repeated', async () => {
    const c = await fresh();
    const a = writer(c.ctx, 'Ada');
    const b = createEmployee(c.ctx.db, { name: 'Bob', role: 'r', provider: 'mock', autonomy: 'manual' } as never);
    // the turn sends a message, then waits on the model; this adapter honours abort, as the real one does
    const run = c.mock.runTurn.bind(c.mock);
    c.mock.runTurn = async (req, s, signal) => {
      if (req.employeeId !== a.id) return run(req, s, signal);
      const call = { id: 'm1', name: 'send_message', args: { to: b.id, body: 'once' } };
      s.toolCall(call); s.toolResult(call, await s.executeTool(call));
      await new Promise<void>((r) => signal.addEventListener('abort', () => r()));
      return { status: 'aborted', finalText: '', history: [...req.history, { role: 'user', content: req.input }], usage: { kind: 'unavailable' } };
    };
    c.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'Tell Bob once.' });
    await waitFor(() => q(c.ctx, "SELECT 1 FROM tool_ops WHERE status = 'done'").length === 1);
    const n = await crashAndBoot(c, (m) => m.script(a.id, [{ tool: 'send_message', args: { to: b.id, body: 'once' } }, { text: 'done' }])); // closeContext: a graceful stop
    expect(n.rec.continued).toBe(1);
    await n.ctx.orchestrator.onIdle();
    expect(q(n.ctx, 'SELECT 1 FROM messages WHERE recipient_id = ?', b.id)).toHaveLength(1);
    expect(q(n.ctx, "SELECT delivery_status FROM messages WHERE recipient_id = ?", a.id)).toEqual([{ delivery_status: 'delivered' }]);
    expect(q(n.ctx, 'SELECT reason, status FROM activations ORDER BY rowid')).toEqual([{ reason: 'message', status: 'interrupted' }, { reason: 'recovery', status: 'done' }]);
  });
});
