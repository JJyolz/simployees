import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { closeContext, openContext, type AppContext } from '../../src/context';
import { recoverOnBoot } from '../../src/orchestrator/reconcile';
import { createEmployee } from '../../src/org/repo';
import { MockAdapter, type MockStep } from '../../src/runtime/mock/mock';
import type { ToolCall } from '../../src/runtime/types';
import { updateSettings } from '../../src/settings';
import { cleanupRepos, g, makeRepo } from '../git/helpers';
import { TEST_PORT } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

/**
 * P0 section 4, the deterministic (MOCK) version of the three-employee exercise: a specifier, an implementer and an
 * independent verifier build a tiny TypeScript utility in a disposable git repository through real Simployees sessions,
 * tools, worktrees, merges and evidence. The server is killed once mid-implementation and restarted on the same data.
 * The model is scripted: this proves the machinery, not a model's ability.
 */

const dirs: string[] = [];
const open: AppContext[] = [];
afterEach(async () => {
  for (const c of open.splice(0)) await closeContext(c).catch(() => {});
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
afterAll(cleanupRepos);

const q = (ctx: AppContext, sql: string, ...p: unknown[]) => ctx.db.raw.prepare(sql).all(...(p as never[])) as any[];

async function boot(dir: string, before?: (m: MockAdapter) => void) {
  const mock = new MockAdapter();
  before?.(mock);
  const ctx = await openContext({ host: '127.0.0.1', port: TEST_PORT, dataDir: dir, allowRemote: false }, { adapters: [mock], orchestrator: { abortGraceMs: 50 } });
  open.push(ctx);
  return { ctx, mock };
}

const SPEC = '# summarizeTasks\n\nsummarizeTasks(tasks) counts tasks by their string field `status`.\n'
  + 'A status that does not occur is not a key. [] gives {}.\n'
  + 'Example: [{status:"done"},{status:"todo"},{status:"done"}] gives {"done":2,"todo":1}.\n';
const IMPL = 'export function summarizeTasks(tasks: { status: string }[]): Record<string, number> {\n'
  + '  const out: Record<string, number> = {};\n  for (const t of tasks) out[t.status] = (out[t.status] ?? 0) + 1;\n  return out;\n}\n';
const TEST = (name: string, cases: [string, string][]) => "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n"
  + "import { summarizeTasks } from '../src/summarize.ts';\n"
  + cases.map(([input, out], i) => `test('${name} ${i}', () => assert.deepEqual(summarizeTasks(${input}), ${out}));\n`).join('');

/** A turn that runs `calls`, then the process "dies" (the adapter never returns and ignores abort). */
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

/** The CEO merges a task's branch and approves the task, through the same services the API uses. */
async function ceoApproves(ctx: AppContext, projectId: string, taskId: string, employeeId: string) {
  await waitFor(() => q(ctx, 'SELECT status FROM tasks WHERE id = ?', taskId)[0]?.status === 'awaiting_approval', 15_000, `task ${taskId} awaiting approval`);
  const m = await ctx.git.mergeRequest(projectId, employeeId, taskId);
  const a = ctx.approvals.resolve(m.id, 'approve');
  const outcome = await ctx.git.completeMerge(a);
  expect(outcome.status, JSON.stringify(outcome)).toBe('merged');
  ctx.tasks.approve(taskId, 'ceo');
}

describe('P0 section 4 (MOCK): three employees, one crash, verified delivery', () => {
  it('spec, implementation and independent verification complete once each, across a hard restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'simployees-p0-three-'));
    dirs.push(dir);
    const repo = makeRepo({ 'package.json': '{ "type": "module" }\n' });
    let { ctx, mock } = await boot(dir);
    updateSettings(ctx.db, { defaultProvider: 'mock', commandAllowlist: ['node'], defaultTestCommand: ['node', '--test'] });
    const perms = { permissionProfile: 'custom', permissions: { safe: 'allow', message: 'allow', write: 'allow', exec: 'allow' }, autonomy: 'autonomous' };
    const [sana, ivan, vera] = ['Sana', 'Ivan', 'Vera'].map((name) => createEmployee(ctx.db, { name, role: name, provider: 'mock', ...perms } as never));
    const p = ctx.projects.create({ name: 'Task summary', members: [sana, ivan, vera].map((e) => ({ employeeId: e!.id, role: 'member' })) });
    await ctx.git.connect(p.id, repo);
    ctx.projects.update(p.id, { testCommand: 'node --test' } as never);

    const report = (taskId: string, summary: string): MockStep => ({ tool: 'report_completion', args: { taskId, summary } });
    const t1 = ctx.tasks.create({ title: 'Spec', projectId: p.id }, 'ceo');
    const t2 = ctx.tasks.create({ title: 'Implement', projectId: p.id, dependsOn: [t1.id] } as never, 'ceo');
    const t3 = ctx.tasks.create({ title: 'Verify', projectId: p.id, dependsOn: [t2.id] } as never, 'ceo');
    mock.script(sana!.id, [
      { tool: 'write_file', args: { path: 'SPEC.md', content: SPEC } }, { tool: 'commit_work', args: { message: 'spec' } }, report(t1.id, 'SPEC.md written'),
    ]);
    // Ivan writes the implementation, then the server is killed before his turn finishes
    crashAfter(mock, ivan!.id, [{ id: 'w1', name: 'write_file', args: { path: 'src/summarize.ts', content: IMPL } }]);
    ctx.tasks.assign(t1.id, sana!.id, 'ceo');
    ctx.tasks.assign(t2.id, ivan!.id, 'ceo');
    ctx.tasks.assign(t3.id, vera!.id, 'ceo');
    await ceoApproves(ctx, p.id, t1.id, sana!.id);
    await waitFor(() => q(ctx, "SELECT 1 FROM tool_ops WHERE employee_id = ? AND name = 'write_file' AND status = 'done'", ivan!.id).length === 1);

    // ---- hard kill and restart on the same data folder ----
    await closeContext(ctx);
    open.splice(open.indexOf(ctx), 1);
    ({ ctx, mock } = await boot(dir, (m) => {
      m.script(ivan!.id, [
        { tool: 'write_file', args: { path: 'src/summarize.ts', content: IMPL } }, // a 7B model often repeats: answered from the journal
        { tool: 'write_file', args: { path: 'test/summarize.test.ts', content: TEST('spec', [['[]', '{}'], ['[{status:"done"},{status:"todo"},{status:"done"}]', '{done:2,todo:1}']]) } },
        { tool: 'run_tests', args: {} }, { tool: 'commit_work', args: { message: 'summarizeTasks' } }, report(t2.id, 'implemented, tests pass'),
      ]);
      m.script(vera!.id, [
        { tool: 'write_file', args: { path: 'test/verify.test.ts', content: TEST('verify', [['[]', '{}'], ['[{status:"a"}]', '{a:1}'], ['[{status:"a"},{status:"b"},{status:"a"},{status:"c"}]', '{a:2,b:1,c:1}']]) } },
        { tool: 'run_tests', args: {} }, { tool: 'commit_work', args: { message: 'independent checks' } }, report(t3.id, 'verified: all pass'),
      ]);
    }));
    const rec = recoverOnBoot(ctx);
    expect(rec).toMatchObject({ interrupted: 1, continued: 1 }); // only Ivan's turn; nobody else woke up
    await ceoApproves(ctx, p.id, t2.id, ivan!.id);
    await ceoApproves(ctx, p.id, t3.id, vera!.id);
    await ctx.orchestrator.onIdle();

    // ---- what happened ----
    expect(q(ctx, 'SELECT title, status FROM tasks ORDER BY rowid').map((t) => `${t.title}:${t.status}`)).toEqual(['Spec:completed', 'Implement:completed', 'Verify:completed']);
    expect(q(ctx, "SELECT status FROM tool_ops WHERE employee_id = ? AND name = 'write_file' AND args_hash = (SELECT args_hash FROM tool_ops WHERE call_id = 'w1')", ivan!.id)
      .map((o) => o.status)).toEqual(['done', 'replayed']);
    expect(q(ctx, 'SELECT exit_code FROM test_runs ORDER BY started_at').map((r) => r.exit_code)).toEqual([0, 0]);
    // each employee's activations: Sana 1, Ivan 1 interrupted + 1 continuation, Vera 1 (no surprise wakeups)
    const acts = (id: string) => q(ctx, 'SELECT status FROM activations WHERE employee_id = ? ORDER BY rowid', id).map((a) => a.status);
    expect(acts(sana!.id)).toEqual(['done']);
    expect(acts(ivan!.id)).toEqual(['interrupted', 'done']);
    expect(acts(vera!.id)).toEqual(['done']);

    // ---- an independent check of the merged result, with cases written here, not by the employees ----
    g(repo, 'checkout', '-q', 'main');
    expect(readFileSync(join(repo, 'src', 'summarize.ts'), 'utf8')).toBe(IMPL);
    const check = join(repo, 'check.mjs');
    writeFileSync(check, "import { summarizeTasks } from './src/summarize.ts';\n"
      + 'console.log(JSON.stringify([summarizeTasks([]), summarizeTasks([{status:"x"},{status:"y"},{status:"x"}])]));\n');
    expect(execFileSync(process.execPath, [check], { cwd: repo, encoding: 'utf8' }).trim()).toBe('[{},{"x":2,"y":1}]');

    // ---- Stop all leaves nothing running ----
    await ctx.orchestrator.stopAll('end of exercise');
    expect(q(ctx, "SELECT 1 FROM activations WHERE status IN ('running', 'queued')")).toEqual([]);
  }, 60_000);
});
