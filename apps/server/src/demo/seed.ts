import { newId, WorkflowDefinitionSchema, type TaskStatus } from '@simployees/shared';
import type { AppContext } from '../context';
import type { Db } from '../db/db';
import { createKnowledge } from '../knowledge/repo';
import { insertMeeting, insertTurn, patchMeeting } from '../meetings/repo';
import { createSession } from '../orchestrator/sessions';
import { createDepartment, createEmployee, getCompany, updateCompany } from '../org/repo';
import { updateSettings } from '../settings';
import { addHistory, insertTask, now } from '../tasks/repo';
import { insertRun, insertWorkflow } from '../workflows/repo';

export const DEMO_COMPANY = 'Simployees Demo Co.';
/** Names the demo company had before the rebrand (README.md section 21); a demo.db carrying one is already seeded. */
export const LEGACY_DEMO_COMPANIES = ['NEXUS Demo Co.'];

/** Tables with a `simulated` column. In demo.db a trigger sets it on every insert and update, whatever code wrote the row. */
const SIMULATED_TABLES = ['employees', 'events', 'messages', 'tasks', 'meetings', 'knowledge', 'workflows', 'workflow_runs', 'approvals'];

export function installSimulatedTriggers(db: Db): void {
  for (const t of SIMULATED_TABLES) {
    db.raw.exec(`
      CREATE TRIGGER IF NOT EXISTS demo_sim_${t}_ai AFTER INSERT ON ${t} WHEN NEW.simulated = 0
      BEGIN UPDATE ${t} SET simulated = 1 WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER IF NOT EXISTS demo_sim_${t}_au AFTER UPDATE OF simulated ON ${t} WHEN NEW.simulated = 0
      BEGIN UPDATE ${t} SET simulated = 1 WHERE rowid = NEW.rowid; END;`);
  }
}

const DEPARTMENTS: { name: string; color: string; description: string }[] = [
  { name: 'Engineering', color: '#6c8cff', description: 'Builds and maintains the product.' },
  { name: 'Product', color: '#c58cff', description: 'Decides what gets built and why.' },
  { name: 'Design', color: '#ff8fb1', description: 'Shapes how the product looks and feels.' },
  { name: 'Quality', color: '#5fd4a0', description: 'Tests every change before it ships.' },
  { name: 'Operations', color: '#f2b45c', description: 'Keeps releases and schedules on track.' },
];

const PEOPLE: { name: string; title: string; role: string; dept: string; color: string; shape: string }[] = [
  { name: 'Mara Quill', title: 'Engineering Lead', role: 'Leads the engineering team and reviews code', dept: 'Engineering', color: '#4f6fe0', shape: 'hexagon' },
  { name: 'Theo Brandt', title: 'Backend Engineer', role: 'Builds the checkout and payments services', dept: 'Engineering', color: '#3f9fd6', shape: 'square' },
  { name: 'Iris Kale', title: 'Frontend Engineer', role: 'Builds the web app screens', dept: 'Engineering', color: '#7a5fe0', shape: 'circle' },
  { name: 'Noor Vance', title: 'Product Manager', role: 'Plans the roadmap and writes specs', dept: 'Product', color: '#b06ad9', shape: 'hexagon' },
  { name: 'Owen Pike', title: 'Product Analyst', role: 'Studies usage and reports findings', dept: 'Product', color: '#9a7bd1', shape: 'square' },
  { name: 'Lena Moss', title: 'Product Designer', role: 'Designs flows and screens', dept: 'Design', color: '#e0709a', shape: 'circle' },
  { name: 'Jules Arden', title: 'QA Engineer', role: 'Tests releases by hand and writes bug reports', dept: 'Quality', color: '#3fb889', shape: 'square' },
  { name: 'Remy Cole', title: 'Test Automation Engineer', role: 'Writes automated tests', dept: 'Quality', color: '#56c7a0', shape: 'circle' },
  { name: 'Sasha Wren', title: 'Operations Coordinator', role: 'Runs release schedules and checklists', dept: 'Operations', color: '#e0a040', shape: 'hexagon' },
];

const TASKS: { title: string; status: TaskStatus; who: number | null; reviewer?: number; description: string }[] = [
  { title: 'Draft the Q3 pricing page copy', status: 'backlog', who: null, description: 'Short, plain copy for the three plans.' },
  { title: 'Add coupon support to checkout', status: 'assigned', who: 1, description: 'Customers can enter one coupon code per order.' },
  { title: 'Polish the onboarding checklist', status: 'in_progress', who: 2, description: 'Make each step clickable and show progress.' },
  { title: 'Confirm tax rules with finance', status: 'waiting', who: 3, description: 'Waiting for the finance team to answer.' },
  { title: 'Fix flaky login test', status: 'blocked', who: 7, description: 'Blocked until the staging login service is back.' },
  { title: 'Refactor the cart service', status: 'in_review', who: 1, reviewer: 0, description: 'Split the cart service into smaller modules.' },
  { title: 'Release 2.4 to customers', status: 'awaiting_approval', who: 8, description: 'Ready to ship; waits for the CEO.' },
  { title: 'Write the accessibility checklist', status: 'completed', who: 5, description: 'A checklist every new screen must pass.' },
  { title: 'Migrate old invoices', status: 'failed', who: 1, description: 'The import stopped on malformed rows.' },
  { title: 'Evaluate a second analytics tool', status: 'cancelled', who: 4, description: 'Dropped: the current tool is enough.' },
  { title: 'Usage report for October', status: 'in_progress', who: 4, description: 'Weekly active users and top features.' },
];

/** The task the demo activity moves back and forth, so the board visibly changes. */
export const PROGRESS_TASK = 'Polish the onboarding checklist';

/** Fills a fresh demo.db once, all or nothing (the company name is the marker). Returns false when it is already there. */
export function seedDemo(ctx: AppContext): boolean {
  const name = getCompany(ctx.db).name;
  if (name === DEMO_COMPANY) return false;
  // a demo.db seeded before the rename: already seeded, so only its name changes (seeding again would duplicate it)
  if (LEGACY_DEMO_COMPANIES.includes(name)) { updateCompany(ctx.db, { name: DEMO_COMPANY }); return false; }
  ctx.db.tx(() => seedAll(ctx));
  return true;
}

function seedAll(ctx: AppContext): void {
  const { db } = ctx;
  const ts = now();
  const ids = db.tx(() => {
    updateCompany(db, { name: DEMO_COMPANY, instructions: 'A demonstration company. Everything here is simulated; no AI runs.' });
    updateSettings(db, { defaultProvider: 'demo', defaultModel: 'demo', wizardDone: true });
    const deps = new Map(DEPARTMENTS.map((d) => {
      const dep = createDepartment(db, { name: d.name, description: d.description });
      db.raw.prepare('UPDATE departments SET color = ? WHERE id = ?').run(d.color, dep.id);
      return [d.name, dep.id] as const;
    }));
    const emps = PEOPLE.map((p) => createEmployee(db, {
      name: p.name, title: p.title, role: p.role, provider: 'demo', model: 'demo', departmentId: deps.get(p.dept)!,
      avatar: { color: p.color, shape: p.shape }, autonomy: 'manual', simulated: true,
    }));
    for (const p of PEOPLE.filter((x) => x.title.includes('Lead') || x.title.includes('Manager'))) {
      db.raw.prepare('UPDATE departments SET manager_id = ? WHERE id = ?').run(emps[PEOPLE.indexOf(p)]!.id, deps.get(p.dept)!);
    }
    return emps.map((e) => e.id);
  });
  for (const id of ids) createSession(ctx, id, 'demo');

  const project = ctx.projects.create({
    name: 'Checkout revamp', objective: 'A faster checkout with coupons and clearer errors.',
    members: [0, 1, 2, 6].map((i) => ({ employeeId: ids[i]!, role: i === 0 ? 'lead' : 'member' })),
  });
  let seq = 0;
  for (const t of TASKS) {
    const id = newId('tsk');
    insertTask(db, {
      id, projectId: t.who !== null && [0, 1, 2, 6].includes(t.who) ? project.id : null, parentId: null, title: t.title,
      description: t.description, acceptanceCriteria: [], status: t.status, priority: t.status === 'blocked' ? 'high' : 'normal',
      assigneeId: t.who === null ? null : ids[t.who]!, reviewerId: t.reviewer === undefined ? null : ids[t.reviewer]!, createdBy: 'ceo',
      requiresApproval: t.status === 'awaiting_approval', dueAt: null, budgetUsd: null, assignSeq: ++seq, blockedByDeps: false,
      createdAt: ts, updatedAt: ts,
    });
    addHistory(db, id, 'ceo', null, t.status, 'demo seed');
  }

  // conversations: a company thread, a department thread and a note to the CEO
  const channels = ctx.messaging.listChannels();
  const general = channels.find((c) => c.kind === 'company')!;
  const engDep = (db.raw.prepare('SELECT department_id AS d FROM employees WHERE id = ?').get(ids[0]!) as { d: string }).d;
  const eng = channels.find((c) => c.kind === 'department' && c.refId === engDep) ?? general;
  const talk = (channelId: string, subject: string, lines: [number, string][]) => {
    const thread = ctx.messaging.createThread({ channelId, subject });
    for (const [who, body] of lines) ctx.messaging.post({ channelId, threadId: thread.id, senderId: ids[who]!, body, type: 'chat' });
  };
  talk(general.id, 'Release 2.4 plan', [
    [3, 'Release 2.4 is planned for Thursday. Coupons and the new onboarding checklist are in.'],
    [8, 'I will run the release checklist on Wednesday afternoon.'],
    [6, 'Regression tests are green except the flaky login test. I am on it.'],
  ]);
  talk(eng.id, 'Cart service refactor', [
    [1, 'The cart refactor is up for review. Three modules now instead of one big file.'],
    [0, 'Looks clean. One question about the price rounding; left a note on the task.'],
  ]);
  ctx.messaging.send({ senderId: ids[3]!, recipientId: 'ceo', type: 'chat', body: 'Weekly summary: 2 tasks finished, 1 blocked on staging, release 2.4 waits for your approval.' });

  // one finished meeting with a summary and action items
  const meetingId = newId('mtg');
  insertMeeting(db, {
    id: meetingId, title: 'Release 2.4 go/no-go', type: 'project_planning', objective: 'Decide if release 2.4 ships this week.',
    chairId: ids[3]!, maxRounds: 2, timeoutMs: 900_000, channelId: null, threadId: null, participants: [ids[3]!, ids[0]!, ids[6]!, ids[8]!],
  });
  const said: [number, string][] = [
    [3, 'Goal: decide on shipping 2.4 this week. Coupons and onboarding are done.'],
    [0, 'Engineering is ready. The cart refactor can wait for 2.5.'],
    [6, 'Only the flaky login test is open, and it is a test problem, not a product bug.'],
    [8, 'Release window Thursday 10:00 works. Rollback plan is ready.'],
  ];
  said.forEach(([who, text], i) => insertTurn(db, { meetingId, round: i < 2 ? 1 : 2, speakerId: ids[who]!, kind: 'agent', text, activationId: null, messageId: null }));
  patchMeeting(db, meetingId, {
    status: 'ended', startedAt: ts, endedAt: ts, endReason: 'completed', currentRound: 2, elapsedMs: 540_000,
    summary: {
      summary: 'Release 2.4 ships on Thursday. The cart refactor moves to 2.5.',
      decisions: ['Ship release 2.4 on Thursday at 10:00', 'Move the cart refactor to release 2.5'],
      disagreements: [],
      actionItems: [
        { title: 'Fix the flaky login test before Thursday', ownerName: 'Jules Arden' },
        { title: 'Run the release checklist on Wednesday', ownerName: 'Sasha Wren' },
      ],
    },
  });

  // a workflow and its finished run
  const def = WorkflowDefinitionSchema.parse({
    mode: 'pipeline', objective: 'Design, build and test the coupon field.', completion: 'all_tasks_done',
    roles: [{ key: 'design', employeeId: ids[5]! }, { key: 'build', employeeId: ids[2]! }, { key: 'test', employeeId: ids[7]! }],
    steps: [
      { key: 'design', title: 'Design the coupon field', roleKey: 'design', instruction: 'Sketch the coupon field and its errors.' },
      { key: 'build', title: 'Build the coupon field', roleKey: 'build', instruction: 'Build it from the design.', dependsOn: ['design'] },
      { key: 'test', title: 'Test the coupon field', roleKey: 'test', instruction: 'Test valid, expired and unknown codes.', dependsOn: ['build'] },
    ],
    limits: { maxMessages: 40, timeoutMs: 3_600_000 },
  });
  const workflowId = newId('wf');
  insertWorkflow(db, { id: workflowId, name: 'Coupon field pipeline', mode: 'pipeline', definition: def, status: 'active', projectId: project.id, messageBudget: 40, createdAt: ts });
  insertRun(db, { id: newId('wfr'), workflowId, status: 'completed', state: { launched: true, elapsedMs: 1_260_000, runningSince: null }, note: 'All three steps done.', startedAt: ts, endedAt: ts });

  // knowledge
  const kn: [string, 'policy' | 'procedure' | 'decision' | 'lesson', string][] = [
    ['Code review rule', 'policy', 'Every change is reviewed by someone who did not write it.'],
    ['Release checklist', 'procedure', '1. Freeze the branch. 2. Run all tests. 3. Get CEO approval. 4. Ship. 5. Watch errors for one hour.'],
    ['Coupons: one per order', 'decision', 'Decided in planning: customers may use one coupon per order.'],
    ['Flaky tests hide real bugs', 'lesson', 'Fix or quarantine a flaky test the day it is found.'],
  ];
  for (const [title, kind, body] of kn) createKnowledge(db, { scope: 'company', kind, title, body, tags: 'demo', createdBy: ids[3]! });

  // approvals waiting for the CEO (approving one only touches demo.db)
  ctx.approvals.request({ employeeId: ids[7]!, tool: 'run_command', risk: 'medium', summary: 'run the full end-to-end test suite', args: { argv: ['npm', 'run', 'e2e'] } });
  ctx.approvals.request({ employeeId: ids[1]!, tool: 'write_file', risk: 'medium', summary: 'change the payment timeout setting', args: { path: 'config/payments.json' } });
}
