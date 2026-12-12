import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { getEmployee, listEmployees } from '../../org/repo';
import { DEFAULT_DATA } from '../../config';
import { setSettingsOverride } from '../../settings';
import type { TurnRequest } from '../types';
import { HIRE_KEY } from '../../org/hireWithAi';
import { MockAdapter, type MockStep } from './mock';

/**
 * TEST ONLY. With SIMPLOYEES_TEST_PROVIDER=mock the server gets a MockAdapter as its default provider, and
 * SIMPLOYEES_MOCK_SCRIPT=<json> scripts it: `{ "<employee name>": [[...turn 1 steps], [...turn 2 steps]] }`.
 * Names become ids when the employee is hired. Tool args may hold `{{employee:Name}}`, `{{task:latest}}`
 * (the employee's newest assigned task) and `{{thread:latest}}` (newest thread they are in), resolved
 * when the turn runs. The key "@hire" scripts Hire with AI's proposal turns. Refuses to run when NODE_ENV=production or without an explicit SIMPLOYEES_DATA_DIR that is not
 * `<repo>/data`. The mock defaults live in memory only; nothing is written to the settings table.
 * SIMPLOYEES_TEST_SKIP_WIZARD=1 also marks the first-run wizard done, in memory.
 */
const Step = z.union([
  z.object({ text: z.string() }).strict(),
  z.object({ tool: z.string().min(1), args: z.unknown() }).strict(),
  z.object({ error: z.object({ kind: z.enum(['transient', 'rate_limited', 'config', 'fatal']), message: z.string() }) }).strict(),
  z.object({ delayMs: z.number().int().min(0) }).strict(),
]);
const Scenario = z.record(z.string().min(1), z.array(z.array(Step)));
type Scenario = z.infer<typeof Scenario>;

export function loadTestScenario(ctx: AppContext, env: Record<string, string | undefined>): MockAdapter | null {
  if (env.SIMPLOYEES_TEST_PROVIDER !== 'mock') return null;
  if (env.NODE_ENV === 'production') throw new Error('SIMPLOYEES_TEST_PROVIDER=mock is for tests and cannot run with NODE_ENV=production');
  const same = (a: string, b: string) => resolvePath(a).toLowerCase() === resolvePath(b).toLowerCase();
  if (!env.SIMPLOYEES_DATA_DIR || same(ctx.dataDir, DEFAULT_DATA)) {
    throw new Error('SIMPLOYEES_TEST_PROVIDER=mock needs SIMPLOYEES_DATA_DIR set to a throwaway folder (not <repo>/data). Unset SIMPLOYEES_TEST_PROVIDER for a normal run.');
  }
  let scenario: Scenario = {};
  if (env.SIMPLOYEES_MOCK_SCRIPT) {
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(env.SIMPLOYEES_MOCK_SCRIPT, 'utf8'));
    } catch (e) {
      throw new Error(`cannot read mock scenario ${env.SIMPLOYEES_MOCK_SCRIPT}: ${e instanceof Error ? e.message : String(e)}`);
    }
    // keys starting with "_" are notes for people (e.g. which e2e spec owns which names), not employees
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      json = Object.fromEntries(Object.entries(json).filter(([k]) => !k.startsWith('_')));
    }
    const parsed = Scenario.safeParse(json);
    if (!parsed.success) throw new Error(`invalid mock scenario ${env.SIMPLOYEES_MOCK_SCRIPT}: ${parsed.error.message}`);
    scenario = parsed.data;
  }
  const mock = new MockAdapter();
  ctx.adapters.register(mock);
  setSettingsOverride(ctx.db, { defaultProvider: 'mock', defaultModel: 'mock' });
  // shared e2e servers start empty; only the first-run wizard spec wants to see the wizard
  if (env.SIMPLOYEES_TEST_SKIP_WIZARD === '1') setSettingsOverride(ctx.db, { wizardDone: true });
  ctx.testMode = true;

  const byName = new Map(Object.entries(scenario).map(([name, turns]) => [name.toLowerCase(), turns]));
  const load = (id: string, name: string) => {
    for (const turn of byName.get(name.toLowerCase()) ?? []) mock.script(id, turn.map((s) => compile(ctx, s)));
    byName.delete(name.toLowerCase()); // one employee per scripted name
  };
  for (const e of listEmployees(ctx.db)) load(e.id, e.name);
  load(HIRE_KEY, HIRE_KEY);
  ctx.bus.subscribe((ev) => {
    const e = ev.type === 'employee.created' && ev.employeeId ? getEmployee(ctx.db, ev.employeeId) : undefined;
    if (e) load(e.id, e.name);
  });
  return mock;
}

function compile(ctx: AppContext, step: z.infer<typeof Step>): MockStep {
  if (!('tool' in step)) return step;
  return { tool: step.tool, args: (req: TurnRequest) => resolve(ctx, req.employeeId ?? '', step.args) };
}

const PLACEHOLDER = /\{\{(employee|task|thread):([^}]+)\}\}/g;

function resolve(ctx: AppContext, self: string, v: unknown): unknown {
  if (typeof v === 'string') return v.replace(PLACEHOLDER, (all, kind: string, key: string) => lookup(ctx, self, kind, key) ?? all);
  if (Array.isArray(v)) return v.map((x) => resolve(ctx, self, x));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(ctx, self, x)]));
  return v;
}

function lookup(ctx: AppContext, self: string, kind: string, key: string): string | undefined {
  const q = (sql: string, ...p: string[]) => (ctx.db.raw.prepare(sql).get(...p) as { v: string } | undefined)?.v;
  if (kind === 'employee') return listEmployees(ctx.db).find((e) => e.name.toLowerCase() === key.toLowerCase())?.id;
  if (kind === 'task') return q('SELECT id AS v FROM tasks WHERE assignee_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', self);
  return q('SELECT thread_id AS v FROM messages WHERE sender_id = ? OR recipient_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', self, self);
}
