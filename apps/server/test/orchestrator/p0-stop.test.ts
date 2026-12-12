import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/context';
import { createEmployee } from '../../src/org/repo';
import { updateSettings } from '../../src/settings';
import { workspaceRootFor } from '../../src/tools/workspace/jail';
import { makeTestApp } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

/** P0 / A: once stopped, nothing a stopped turn started keeps running or comes back, through the real orchestrator. */

let t: Awaited<ReturnType<typeof makeTestApp>> | undefined;
afterEach(async () => { await t?.close(); t = undefined; });

const q = (ctx: AppContext, sql: string, ...p: unknown[]) => ctx.db.raw.prepare(sql).all(...(p as never[])) as any[];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A command that writes `done.txt` after 1.5 s: if it is not killed, the file appears. */
function slowWriter(ctx: AppContext, emp: { id: string }) {
  updateSettings(ctx.db, { commandAllowlist: ['node'] });
  const ws = workspaceRootFor(ctx, emp as never);
  writeFileSync(join(ws, 'slow.js'), 'setTimeout(() => require("fs").writeFileSync("done.txt", "x"), 1500);\n');
  return { ws, argv: ['node', 'slow.js'] };
}

describe('P0-A: Stop and Stop all reach managed work', () => {
  it('Stop during a running command kills it: its effect never happens; the session is stopped and nothing is running', async () => {
    t = await makeTestApp();
    const a = createEmployee(t.ctx.db, { name: 'Ada', role: 'r', provider: 'mock', permissionProfile: 'custom', permissions: { safe: 'allow', exec: 'allow' }, autonomy: 'autonomous' } as never);
    const { ws, argv } = slowWriter(t.ctx, a);
    t.mock.script(a.id, [{ tool: 'run_command', args: { argv } }, { text: 'ran' }]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'run it' });
    await waitFor(() => q(t!.ctx, "SELECT 1 FROM tool_ops WHERE name = 'run_command' AND status = 'started'").length === 1);
    await t.ctx.orchestrator.stopEmployee(a.id, 'CEO stop');
    await sleep(2000);
    expect(existsSync(join(ws, 'done.txt'))).toBe(false);
    expect(q(t.ctx, 'SELECT status FROM activations WHERE employee_id = ?', a.id)).toEqual([{ status: 'cancelled' }]);
    expect(q(t.ctx, 'SELECT status FROM sessions WHERE employee_id = ?', a.id)).toEqual([{ status: 'stopped' }]);
    expect(q(t.ctx, "SELECT 1 FROM activations WHERE status IN ('running', 'queued')")).toEqual([]);
  });

  it('Stop all kills every running command', async () => {
    t = await makeTestApp({ settings: { maxConcurrentAgents: 2 } });
    const mk = (name: string) => createEmployee(t!.ctx.db, { name, role: 'r', provider: 'mock', permissionProfile: 'custom', permissions: { safe: 'allow', exec: 'allow' }, autonomy: 'autonomous' } as never);
    const people = [mk('Ada'), mk('Bob')].map((e) => ({ e, ...slowWriter(t!.ctx, e) }));
    for (const p of people) {
      t.mock.script(p.e.id, [{ tool: 'run_command', args: { argv: p.argv } }, { text: 'ran' }]);
      t.ctx.orchestrator.enqueue({ employeeId: p.e.id, reason: 'manual', input: 'run it' });
    }
    await waitFor(() => q(t!.ctx, "SELECT 1 FROM tool_ops WHERE status = 'started'").length === 2);
    await t.ctx.orchestrator.stopAll('CEO stop all');
    await sleep(2000);
    for (const p of people) expect(existsSync(join(p.ws, 'done.txt'))).toBe(false);
    expect(q(t.ctx, "SELECT 1 FROM activations WHERE status IN ('running', 'queued')")).toEqual([]);
  });

  it('an approval the CEO answers after Stop cannot start the work', async () => {
    t = await makeTestApp();
    const a = createEmployee(t.ctx.db, { name: 'Ada', role: 'r', provider: 'mock' }); // standard: write asks
    t.mock.script(a.id, [{ tool: 'write_file', args: { path: 'x.md', content: 'x' } }, { text: 'wrote' }]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'write' });
    await waitFor(() => t!.ctx.approvals.list('pending').length === 1);
    const apr = t.ctx.approvals.list('pending')[0]!;
    await t.ctx.orchestrator.stopEmployee(a.id, 'CEO stop');
    expect(t.ctx.approvals.get(apr.id)!.status).toBe('expired');
    expect((await t.inject('POST', `/api/approvals/${apr.id}`, { decision: 'approve' })).statusCode).toBe(409);
    await sleep(200);
    expect(existsSync(join(workspaceRootFor(t.ctx, a as never), 'x.md'))).toBe(false);
    expect(q(t.ctx, "SELECT 1 FROM activations WHERE status IN ('running', 'queued')")).toEqual([]);
  });

  it('a turn waiting out a retry backoff does not run after Stop', async () => {
    t = await makeTestApp({ orchestrator: { backoffMs: [300] } });
    const a = createEmployee(t.ctx.db, { name: 'Ada', role: 'r', provider: 'mock' });
    t.mock.script(a.id, [{ error: { kind: 'transient', message: 'down' } }]);
    t.mock.script(a.id, [{ text: 'should never run' }]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'go' });
    await waitFor(() => q(t!.ctx, "SELECT 1 FROM activations WHERE status = 'queued' AND not_before IS NOT NULL").length === 1);
    await t.ctx.orchestrator.stopEmployee(a.id, 'CEO stop');
    await sleep(600);
    expect(q(t.ctx, 'SELECT status, attempts FROM activations WHERE employee_id = ?', a.id)).toEqual([{ status: 'cancelled', attempts: 1 }]);
  });
});
