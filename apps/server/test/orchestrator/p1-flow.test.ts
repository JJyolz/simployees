import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { Employee } from '@simployees/shared';
import { closeContext, openContext, type AppContext } from '../../src/context';
import { recoverOnBoot } from '../../src/orchestrator/reconcile';
import { createEmployee } from '../../src/org/repo';
import { MockAdapter, type MockStep } from '../../src/runtime/mock/mock';
import type { TurnRequest } from '../../src/runtime/types';
import { updateSettings } from '../../src/settings';
import { cleanupRepos, g, makeRepo } from '../git/helpers';
import { TEST_PORT } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

/**
 * P1 acceptance (MOCK): one objective delegated through a custom workflow to a spec owner, an implementer and an
 * independent reviewer, on the verified engineering path (file_change + test_result), supervised by the CEO, across a
 * hard restart. Includes a false completion claim. The model is scripted: this proves the server, not a model.
 */

const dirs: string[] = [];
const open: AppContext[] = [];
afterEach(async () => {
  for (const c of open.splice(0)) await closeContext(c).catch(() => {});
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
afterAll(cleanupRepos);

const q = (ctx: AppContext, sql: string, ...p: unknown[]) => ctx.db.raw.prepare(sql).all(...(p as never[])) as any[];
const taskIn = (req: TurnRequest) => /Task (tsk_[\w-]+)/.exec(`${req.input}\n${req.history.map((m) => m.content).join('\n')}`)?.[1] ?? 'none';

/** A scripted "model" per employee: each of its turns gets the steps `plan` returns for the task in that turn. */
type Plan = MockStep[] | { thenDie: { tool: string; args: unknown }[] };
/** `thenDie`: the turn runs those calls, then the process dies (the adapter never returns and ignores abort). */
function model(mock: MockAdapter, employeeId: string, plan: (taskId: string, turn: number) => Plan) {
  const run = mock.runTurn.bind(mock);
  const prev = mock.runTurn.bind(mock);
  let turn = 0;
  mock.runTurn = async (req, s, signal) => {
    if (req.employeeId !== employeeId) return prev(req, s, signal);
    const steps = plan(taskIn(req), turn++);
    if (!Array.isArray(steps)) {
      for (const [i, c] of steps.thenDie.entries()) {
        const call = { id: `die_${i}`, name: c.tool, args: c.args };
        s.toolCall(call); s.toolResult(call, await s.executeTool(call));
      }
      return new Promise(() => {});
    }
    mock.script(employeeId, steps);
    return run(req, s, signal);
  };
}

const SPEC = '# summarizeTasks\nCounts tasks by `status`. [] gives {}. Statuses that do not occur are absent.\n';
const IMPL = 'export function summarizeTasks(tasks: { status: string }[]): Record<string, number> {\n'
  + '  const out: Record<string, number> = {};\n  for (const t of tasks) out[t.status] = (out[t.status] ?? 0) + 1;\n  return out;\n}\n';
const tests = (name: string, cases: [string, string][]) => "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n"
  + "import { summarizeTasks } from '../src/summarize.ts';\n"
  + cases.map(([i, o], n) => `test('${name} ${n}', () => assert.deepEqual(summarizeTasks(${i}), ${o}));\n`).join('');
const report = (taskId: string, evidence: object[] = []): MockStep => ({ tool: 'report_completion', args: { taskId, summary: 'done', evidence } });

async function boot(dir: string) {
  const mock = new MockAdapter();
  const ctx = await openContext({ host: '127.0.0.1', port: TEST_PORT, dataDir: dir, allowRemote: false }, { adapters: [mock], orchestrator: { abortGraceMs: 50 } });
  open.push(ctx);
  return { ctx, mock };
}

/** The CEO: merge the assignee's branch for the task (when it has commits), then approve the task. */
async function ceoApproves(ctx: AppContext, projectId: string, taskId: string) {
  await waitFor(() => q(ctx, 'SELECT status FROM tasks WHERE id = ?', taskId)[0]?.status === 'awaiting_approval', 15_000, `task ${taskId} awaiting approval`)
    .catch((e) => {
      const dump = {
        tasks: q(ctx, 'SELECT title, status FROM tasks'), acts: q(ctx, 'SELECT employee_id, reason, status, error FROM activations'),
        ops: q(ctx, 'SELECT employee_id, name, status, substr(result, 1, 160) AS r FROM tool_ops'),
      };
      throw new Error(`${e.message}\n${JSON.stringify(dump, null, 1)}`);
    });
  const t = ctx.tasks.get(taskId);
  const m = await ctx.git.mergeRequest(projectId, t.assigneeId!, taskId);
  const outcome = await ctx.git.completeMerge(ctx.approvals.resolve(m.id, 'approve'));
  expect(outcome.status, outcome.note).toBe('merged');
  const v = ctx.tasks.verification(taskId);
  expect(v.status, `${t.title}: ${v.reasons.join(' ')}`).toBe('verified');
  ctx.tasks.approve(taskId, 'ceo');
}

describe('P1 acceptance (MOCK): supervised delegation through a workflow, verified, across a hard restart', () => {
  it('spec, implementation and independent review complete verified; the false claim and the crash change nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'simployees-p1-flow-'));
    dirs.push(dir);
    const repo = makeRepo({ 'package.json': '{ "type": "module" }\n' });
    let { ctx, mock } = await boot(dir);
    updateSettings(ctx.db, { defaultProvider: 'mock', commandAllowlist: ['node'], defaultTestCommand: ['node', '--test'] });
    const perms = { permissionProfile: 'custom', permissions: { safe: 'allow', message: 'allow', write: 'allow', exec: 'allow' }, autonomy: 'autonomous' };
    const [sana, ivan, vera] = ['Sana', 'Ivan', 'Vera'].map((name) => createEmployee(ctx.db, { name, role: name, provider: 'mock', ...perms } as never)) as [Employee, Employee, Employee];
    const p = ctx.projects.create({ name: 'Task summary', members: [sana, ivan, vera].map((e) => ({ employeeId: e.id, role: 'member' })) });
    await ctx.git.connect(p.id, repo);
    ctx.projects.update(p.id, { testCommand: 'node --test' } as never);

    const scripts = (m: MockAdapter, crashIvan: boolean) => {
      model(m, sana.id, (task) => [{ tool: 'write_file', args: { path: 'SPEC.md', content: SPEC } }, { tool: 'commit_work', args: { message: 'spec' } }, report(task)]);
      model(m, ivan.id, (task, turn) => {
        if (crashIvan && turn === 0) {
          return { thenDie: [
            // a false claim first: refused, nothing was committed or tested yet
            report(task, [{ kind: 'file_change', summary: 'wrote src/summarize.ts' }, { kind: 'test_result', summary: 'all pass' }]) as never,
            { tool: 'write_file', args: { path: 'src/summarize.ts', content: IMPL } },
          ] };
        }
        return [
          { tool: 'write_file', args: { path: 'src/summarize.ts', content: IMPL } }, // a repeat: answered from the journal
          { tool: 'write_file', args: { path: 'test/summarize.test.ts', content: tests('spec', [['[]', '{}'], ['[{status:"done"},{status:"todo"},{status:"done"}]', '{done:2,todo:1}']]) } },
          { tool: 'commit_work', args: { message: 'summarizeTasks' } }, { tool: 'run_tests', args: {} }, report(task),
        ];
      });
      model(m, vera.id, (task) => [
        { tool: 'write_file', args: { path: 'test/verify.test.ts', content: tests('verify', [['[]', '{}'], ['[{status:"a"}]', '{a:1}'], ['[{status:"a"},{status:"b"},{status:"a"}]', '{a:2,b:1}']]) } },
        { tool: 'commit_work', args: { message: 'independent checks' } }, { tool: 'run_tests', args: {} }, report(task),
      ]);
    };
    // Ivan's first turn: the false claim and the write; the mock then needs a turn that dies
    scripts(mock, true);
    const run = ctx.workflows.create({ name: 'summarizeTasks', definition: {
      mode: 'custom', objective: 'Build summarizeTasks(tasks) in src/summarize.ts, tested.', completion: 'all_tasks_done', projectId: p.id,
      limits: { maxMessages: 200, timeoutMs: 3_600_000 },
      roles: [{ key: 'spec', employeeId: sana.id }, { key: 'impl', employeeId: ivan.id }, { key: 'review', employeeId: vera.id }],
      steps: [
        { key: 'spec', roleKey: 'spec', title: 'Specify', instruction: 'Write SPEC.md and commit it.', requiredEvidence: ['file_change'] },
        { key: 'impl', roleKey: 'impl', title: 'Implement', dependsOn: ['spec'], instruction: 'Implement SPEC.md with tests; commit; run_tests.', requiredEvidence: ['file_change', 'test_result'] },
        { key: 'review', roleKey: 'review', title: 'Independent review', dependsOn: ['impl'], instruction: 'Write your own tests from SPEC.md; commit; run_tests.', requiredEvidence: ['test_result'] },
      ],
    } } as never);
    expect(run.error).toBeUndefined();
    const ids = run.state.taskIds as Record<'spec' | 'impl' | 'review', string>;
    await ceoApproves(ctx, p.id, ids.spec);
    // Ivan's first turn makes the false claim, writes the file, then the process dies
    await waitFor(() => q(ctx, "SELECT 1 FROM tool_ops WHERE employee_id = ? AND name = 'write_file' AND status = 'done'", ivan.id).length === 1);
    expect(q(ctx, "SELECT status FROM tool_ops WHERE employee_id = ? AND name = 'report_completion'", ivan.id)).toEqual([{ status: 'failed' }]);

    // ---- hard kill, restart on the same folder ----
    await closeContext(ctx);
    open.splice(open.indexOf(ctx), 1);
    ({ ctx, mock } = await boot(dir));
    scripts(mock, false);
    const rec = recoverOnBoot(ctx);
    expect(rec).toMatchObject({ continued: 1, workflowsPaused: 1 });
    ctx.workflows.resume(run.id); // the CEO resumes the run the restart paused
    await ceoApproves(ctx, p.id, ids.impl);
    await ceoApproves(ctx, p.id, ids.review);
    await ctx.orchestrator.onIdle();

    // ---- what happened ----
    await waitFor(() => ctx.workflows.get(run.id).status === 'completed', 5000, 'workflow run completed');
    for (const id of Object.values(ids)) expect(ctx.tasks.verification(id).status).toBe('verified');
    // the implementation was written once: the recovery turn's repeat was answered from the journal, and any later
    // identical rewrite (the run's resume reminder) changed nothing
    const writes = q(ctx, "SELECT status, result FROM tool_ops WHERE employee_id = ? AND name = 'write_file' AND json_extract(args, '$.path') = 'src/summarize.ts' ORDER BY rowid", ivan.id);
    expect(writes.slice(0, 2).map((o) => o.status)).toEqual(['done', 'replayed']);
    for (const w of writes.slice(2)) expect(w.result).toMatch(/^No change:/);
    const impl = ctx.tasks.verification(ids.impl);
    expect(g(repo, 'merge-base', '--is-ancestor', impl.commitSha!, 'main') === '').toBe(true); // HEAD of main holds the verified commit
    // an independent check of main, written here, not by the employees
    g(repo, 'checkout', '-q', 'main');
    const check = join(repo, 'check.mjs');
    writeFileSync(check, "import { summarizeTasks } from './src/summarize.ts';\nconsole.log(JSON.stringify([summarizeTasks([]), summarizeTasks([{status:'x'},{status:'y'},{status:'x'}])]));\n");
    expect(execFileSync(process.execPath, [check], { cwd: repo, encoding: 'utf8' }).trim()).toBe('[{},{"x":2,"y":1}]');
    expect(execFileSync(process.execPath, ['--test'], { cwd: repo, encoding: 'utf8' })).toMatch(/fail 0/); // and a failing test would have thrown (non-zero exit)
    await ctx.orchestrator.stopAll('end of exercise');
    expect(q(ctx, "SELECT 1 FROM activations WHERE status IN ('running', 'queued')")).toEqual([]);
  }, 90_000);
});
