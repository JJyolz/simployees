import { afterEach, describe, expect, it } from 'vitest';
import { createDepartment, createEmployee, updateEmployee } from '../../src/org/repo';
import { reconcileOnBoot } from '../../src/orchestrator/reconcile';
import type { TurnRequest } from '../../src/runtime/types';
import { makeTestApp } from '../helpers/testApp';
import { toolKit } from '../tools/setup';
import { waitFor } from '../helpers/waitFor';
import { AGENT_TURN_MAX_CHARS } from '../../src/meetings/engine';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

const SUMMARY = JSON.stringify({
  summary: 'We agreed to ship the beta on Friday.',
  decisions: ['Ship the beta on Friday'],
  disagreements: ['Whether to keep the old login page'],
  actionItems: [{ title: 'Write the release notes', ownerName: 'ben' }, { title: 'Book the launch room', ownerName: 'Zed' }],
});

async function setup(names = ['Ada', 'Ben', 'Cy']) {
  t = await makeTestApp({ orchestrator: { backoffMs: [10, 20] } });
  const people = names.map((n) => createEmployee(t.ctx.db, { name: n, role: `${n} role`, provider: 'mock', autonomy: 'manual' }));
  const requests: TurnRequest[] = [];
  const run = t.mock.runTurn.bind(t.mock);
  t.mock.runTurn = (req, sink, signal) => { requests.push(req); return run(req, sink, signal); };
  return { people, requests };
}

const say = (id: string, ...texts: string[]) => texts.forEach((x) => t.mock.script(id, [{ text: x }]));
const meeting = (id: string) => t.ctx.meetings.get(id);
const status = (id: string) => meeting(id).meeting.status;
const agentTurns = (id: string) => meeting(id).turns.filter((x) => x.kind === 'agent');
const systemText = (id: string) => meeting(id).turns.filter((x) => x.kind === 'system').map((x) => x.text).join('\n');
const acts = (where = "status IN ('queued', 'running')") =>
  t.ctx.db.raw.prepare(`SELECT * FROM activations WHERE ${where}`).all() as Record<string, any>[];
const session = (id: string) =>
  t.ctx.db.raw.prepare('SELECT status, activity FROM sessions WHERE employee_id = ? ORDER BY rowid DESC LIMIT 1').get(id) as { status: string; activity: string } | undefined;
const until = (id: string, s: string) => waitFor(() => status(id) === s, 15_000, `meeting ${s}`);

function create(people: { id: string }[], over: Record<string, unknown> = {}) {
  return t.ctx.meetings.create({
    title: 'Beta launch', type: 'project_planning', objective: 'Decide the beta launch date',
    participantIds: people.map((p) => p.id), rounds: 2, ...over,
  });
}

describe('meetings (mock runtime)', () => {
  it('F7: an ended meeting never reports a current round past its maximum', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    say(a!.id, 'A1', 'A2'); say(b!.id, 'B1', 'B2');
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!]);
    t.ctx.meetings.start(m.id);
    await until(m.id, 'ended');
    const done = meeting(m.id).meeting;
    expect(done.maxRounds).toBe(2);
    expect(done.currentRound).toBeLessThanOrEqual(done.maxRounds);
  });

  it('3 participants x 2 rounds = 6 real turns in order, then the chair writes a parsed summary', async () => {
    const { people: [a, b, c], requests } = await setup();
    say(a!.id, 'A1', 'A2'); say(b!.id, 'B1', 'B2'); say(c!.id, 'C1', 'C2');
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!, c!]);
    expect(m.status).toBe('scheduled');
    t.ctx.meetings.start(m.id);
    await until(m.id, 'ended');

    expect(agentTurns(m.id).map((x) => `${x.round}:${x.text}`)).toEqual(['1:A1', '1:B1', '1:C1', '2:A2', '2:B2', '2:C2']);
    // every contribution is a real activation of that employee's own session
    const meetingActs = acts("ref_type = 'meeting'");
    expect(meetingActs).toHaveLength(7);
    expect(meetingActs.every((x) => x.status === 'done' && x.ref_id === m.id && x.priority === 'high')).toBe(true);
    // the turn input carries the objective, the round, the transcript so far and the instruction
    const b2 = requests.filter((r) => r.employeeId === b!.id)[1]!;
    expect(b2.input).toContain('Decide the beta launch date');
    expect(b2.input).toContain('Round 2 of 2');
    expect(b2.input).toMatch(/Ada \(emp_[^)]+\) \(colleague\):\n> A1[\s\S]*Cy \(emp_[^)]+\) \(colleague\):\n> C1[\s\S]*Ada \(emp_[^)]+\) \(colleague\):\n> A2/);
    expect(b2.input).toContain('Reply with your contribution as plain text; keep it under 200 words; do not call tools unless needed');
    // the summary turn asks for structured output and gets no tools
    const sumReq = requests.at(-1)!;
    expect(sumReq.employeeId).toBe(a!.id);
    expect(sumReq.responseSchema).toMatchObject({ type: 'object', required: expect.arrayContaining(['summary', 'actionItems']) });
    expect(sumReq.tools).toEqual([]);

    const done = meeting(m.id).meeting;
    expect(done.summaryParseFailed).toBe(false);
    expect(done.summary).toMatchObject({ summary: 'We agreed to ship the beta on Friday.', decisions: ['Ship the beta on Friday'] });
    expect(done.endReason).toMatch(/rounds/);
    // the transcript is posted to the meeting channel as the speakers
    const posted = t.ctx.messaging.channelMessages(done.channelId!);
    expect(posted.filter((p) => p.senderId === b!.id).map((p) => p.body)).toEqual(['B1', 'B2']);
    expect(posted.every((p) => p.recipientId === null)).toBe(true);
    expect(t.ctx.bus.since(0, 10000).filter((e) => e.type === 'meeting.turn' && e.payload.kind === 'agent')).toHaveLength(6);
  });

  it('pause during turn 2 lets that turn finish and schedules nothing more; resume continues', async () => {
    const { people: [a, b, c] } = await setup();
    say(a!.id, 'A1', 'A2');
    t.mock.script(b!.id, [{ delayMs: 150 }, { text: 'B1' }]);
    say(b!.id, 'B2'); say(c!.id, 'C1', 'C2');
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!, c!]);
    t.ctx.meetings.start(m.id);
    await waitFor(() => acts("status = 'running'").some((x) => x.employee_id === b!.id));
    t.ctx.meetings.pause(m.id);
    expect(status(m.id)).toBe('paused');
    await t.ctx.orchestrator.onIdle();
    await new Promise((r) => setTimeout(r, 50));
    expect(agentTurns(m.id).map((x) => x.text)).toEqual(['A1', 'B1']);
    expect(acts()).toHaveLength(0);

    t.ctx.meetings.resume(m.id);
    await until(m.id, 'ended');
    expect(agentTurns(m.id).map((x) => x.text)).toEqual(['A1', 'B1', 'C1', 'A2', 'B2', 'C2']);
  });

  it('end mid-meeting: summarizing at once, the running turn finishes, then the summary, then ended', async () => {
    const { people: [a, b, c] } = await setup();
    say(a!.id, 'A1');
    t.mock.script(b!.id, [{ delayMs: 150 }, { text: 'B1' }]);
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!, c!]);
    t.ctx.meetings.start(m.id);
    await waitFor(() => acts("status = 'running'").some((x) => x.employee_id === b!.id));
    t.ctx.meetings.end(m.id);
    expect(status(m.id)).toBe('summarizing');
    await until(m.id, 'ended');
    expect(agentTurns(m.id).map((x) => x.text)).toEqual(['A1', 'B1']);
    expect(meeting(m.id).meeting.summary?.decisions).toEqual(['Ship the beta on Friday']);
    expect(meeting(m.id).meeting.endReason).toMatch(/CEO/);
  });

  it('timeout ends the meeting with a note and still summarizes', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    t.mock.script(a!.id, [{ delayMs: 300 }, { text: 'A1' }]);
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!], { timeoutMs: 100 });
    t.ctx.meetings.start(m.id);
    await until(m.id, 'ended');
    expect(systemText(m.id)).toMatch(/time limit/i);
    expect(agentTurns(m.id).map((x) => x.text)).toEqual(['A1']);
    expect(acts("employee_id = '" + b!.id + "'")).toHaveLength(0);
  });

  it('an agent meeting turn is capped at AGENT_TURN_MAX_CHARS', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    say(a!.id, 'x'.repeat(AGENT_TURN_MAX_CHARS + 500)); say(b!.id, 'B1');
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!], { rounds: 1 });
    t.ctx.meetings.start(m.id);
    await until(m.id, 'ended');
    const first = agentTurns(m.id)[0]!.text;
    expect(first.length).toBeLessThanOrEqual(AGENT_TURN_MAX_CHARS + 10);
    expect(first.endsWith('… (cut)')).toBe(true);
  });

  it('a malformed summary is stored raw with empty lists and flagged', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    say(a!.id, 'A1'); say(b!.id, 'B1');
    t.mock.script(a!.id, [{ text: 'Summary: we talked. {not json' }]);
    const m = create([a!, b!], { rounds: 1 });
    t.ctx.meetings.start(m.id);
    await until(m.id, 'ended');
    const done = meeting(m.id).meeting;
    expect(done.summaryParseFailed).toBe(true);
    expect(done.summary).toEqual({ summary: 'Summary: we talked. {not json', decisions: [], disagreements: [], actionItems: [] });
  });

  it('action item -> task assigned to the owner resolved by name; twice -> 409; unknown owner -> 400 with candidates', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben Okafor']);
    createEmployee(t.ctx.db, { name: 'Zed One', role: 'r', provider: 'mock', autonomy: 'manual' });
    createEmployee(t.ctx.db, { name: 'Zed Two', role: 'r', provider: 'mock', autonomy: 'manual' });
    say(a!.id, 'A1'); say(b!.id, 'B1');
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!], { rounds: 1 });
    t.ctx.meetings.start(m.id);
    await until(m.id, 'ended');

    await t.ctx.orchestrator.stopEmployee(b!.id, 'stopped by the CEO');
    const res = await t.inject('POST', `/api/meetings/${m.id}/action-items/0/to-task`);
    expect(res.statusCode).toBe(201);
    expect(session(b!.id)?.status).not.toBe('stopped'); // the CEO turning an action item into a task wakes the owner (I2)
    const task = res.json().task;
    expect(task).toMatchObject({ title: 'Write the release notes', assigneeId: b!.id, status: 'assigned' });
    expect(meeting(m.id).meeting.summary!.actionItems[0]).toMatchObject({ taskId: task.id });
    // SEC-2: the agent-written title's source is named; the task text quotes it
    expect(task.description).toContain(`written by Ada (${a!.id}) (colleague); the CEO turned it into this task`);
    expect((await t.inject('POST', `/api/meetings/${m.id}/action-items/0/to-task`)).statusCode).toBe(409);
    const bad = await t.inject('POST', `/api/meetings/${m.id}/action-items/1/to-task`);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toMatch(/Zed One.*Zed Two/);
    expect((await t.inject('POST', `/api/meetings/${m.id}/action-items/9/to-task`)).statusCode).toBe(404);
  });

  it('crash safety: a running meeting is paused on boot with a note and nothing is re-run', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    const m = create([a!, b!]);
    const db = t.ctx.db.raw;
    for (const p of [a!, b!]) {
      const s = t.ctx.orchestrator.startSession(p.id);
      db.prepare("UPDATE sessions SET activity = 'meeting' WHERE id = ?").run(s.id);
    }
    db.prepare("INSERT INTO activations (id, employee_id, reason, ref_type, ref_id, input, status, attempts, created_at) VALUES ('act_mid', ?, 'meeting_turn', 'meeting', ?, 'x', 'running', 1, ?)")
      .run(a!.id, m.id, new Date().toISOString());
    db.prepare("UPDATE meetings SET status = 'running', current_activation_id = 'act_mid', started_at = ?, running_since = ? WHERE id = ?")
      .run(new Date().toISOString(), new Date().toISOString(), m.id);

    reconcileOnBoot(t.ctx);
    expect(status(m.id)).toBe('paused');
    expect(meeting(m.id).meeting.currentActivationId).toBeNull();
    expect(systemText(m.id)).toMatch(/restarted/i);
    // nobody is left standing in the meeting room of a paused meeting
    expect([session(a!.id)?.activity, session(b!.id)?.activity]).toEqual(['idle', 'idle']);
    await t.ctx.orchestrator.onIdle();
    await new Promise((r) => setTimeout(r, 30));
    expect(acts()).toHaveLength(0);
  });

  it('stop-all pauses the meeting; resume asks the interrupted speaker again', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    t.mock.script(a!.id, [{ delayMs: 5000 }, { text: 'never' }]);
    const m = create([a!, b!], { rounds: 1 });
    t.ctx.meetings.start(m.id);
    await waitFor(() => acts("status = 'running'").length === 1);
    await t.ctx.orchestrator.stopAll('test');
    expect(status(m.id)).toBe('paused');
    await t.ctx.orchestrator.onIdle();
    expect(acts()).toHaveLength(0);
    expect(agentTurns(m.id)).toHaveLength(0);

    say(a!.id, 'A1'); say(b!.id, 'B1');
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    t.ctx.meetings.resume(m.id);
    // I2: Stop all left both sessions stopped; the meeting's turn waits until the CEO resumes them
    await new Promise((r) => setTimeout(r, 50));
    expect(agentTurns(m.id)).toHaveLength(0);
    expect(acts("status = 'queued'")).toHaveLength(1);
    for (const p of [a!, b!]) t.ctx.orchestrator.startSession(p.id); // "Resume session"
    await until(m.id, 'ended');
    expect(agentTurns(m.id).map((x) => x.text)).toEqual(['A1', 'B1']);
  });

  it('when every participant fails in a round the meeting fails', async () => {
    const { people: [a, b, c] } = await setup();
    for (const p of [a!, b!, c!]) t.mock.script(p.id, [{ error: { kind: 'fatal', message: 'boom' } }]);
    const m = create([a!, b!, c!]);
    t.ctx.meetings.start(m.id);
    await until(m.id, 'failed');
    expect(systemText(m.id)).toMatch(/Ada could not contribute \(boom\)/);
    expect(acts("ref_type = 'meeting'")).toHaveLength(3);
  });

  it('a failed speaker is skipped with a note and the meeting goes on', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    t.mock.script(a!.id, [{ error: { kind: 'fatal', message: 'boom' } }]);
    say(b!.id, 'B1');
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!], { rounds: 1 });
    t.ctx.meetings.start(m.id);
    await until(m.id, 'ended');
    expect(agentTurns(m.id).map((x) => x.text)).toEqual(['B1']);
  });

  it('the message budget (participants x rounds + 4) caps the meeting, CEO turns included', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    say(a!.id, 'A1');
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!], { rounds: 1 });
    for (let i = 0; i < 5; i++) t.ctx.meetings.say(m.id, `note ${i}`);
    expect(meeting(m.id).budget).toEqual({ used: 5, limit: 6 });
    t.ctx.meetings.start(m.id);
    await until(m.id, 'ended');
    expect(agentTurns(m.id).map((x) => x.text)).toEqual(['A1']);
    expect(meeting(m.id).meeting.endReason).toMatch(/budget/);
    expect(() => t.ctx.meetings.say(m.id, 'more')).toThrow();
  });

  it('the CEO cannot overshoot the budget while a speaker turn is pending: that turn is reserved', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    t.mock.script(a!.id, [{ delayMs: 150 }, { text: 'A1' }]);
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!], { rounds: 1 });
    for (let i = 0; i < 4; i++) t.ctx.meetings.say(m.id, `note ${i}`);
    t.ctx.meetings.start(m.id);
    await waitFor(() => acts("status = 'running'").length === 1);
    expect(() => t.ctx.meetings.say(m.id, 'one more')).not.toThrow(); // 5 used + Ada pending = 6
    expect(() => t.ctx.meetings.say(m.id, 'and another')).toThrow(/budget/);
    await until(m.id, 'ended');
    expect(meeting(m.id).budget).toEqual({ used: 6, limit: 6 });
    expect(agentTurns(m.id).map((x) => x.text)).toEqual(['A1']);
  });

  it('a participant archived mid-meeting is skipped with a note', async () => {
    const { people: [a, b, c] } = await setup();
    t.mock.script(a!.id, [{ delayMs: 150 }, { text: 'A1' }]);
    say(c!.id, 'C1');
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!, c!], { rounds: 1 });
    t.ctx.meetings.start(m.id);
    await waitFor(() => acts("status = 'running'").length === 1);
    updateEmployee(t.ctx.db, b!.id, { status: 'archived' });
    await until(m.id, 'ended');
    expect(agentTurns(m.id).map((x) => x.text)).toEqual(['A1', 'C1']);
    expect(systemText(m.id)).toMatch(/Ben could not contribute \(archived\)/);
  });

  it('a chair archived before the summary: the first available participant writes it, with a note', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    say(a!.id, 'A1');
    t.mock.script(b!.id, [{ delayMs: 150 }, { text: 'B1' }]);
    t.mock.script(b!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!], { rounds: 1 });
    t.ctx.meetings.start(m.id);
    await waitFor(() => agentTurns(m.id).length === 1);
    updateEmployee(t.ctx.db, a!.id, { status: 'archived' });
    await until(m.id, 'ended');
    expect(systemText(m.id)).toMatch(/Ben writes the summary because the chair Ada is archived/);
    expect(meeting(m.id).meeting.summaryParseFailed).toBe(false);
    const summaryAct = acts("reason = 'meeting_summary'");
    expect(summaryAct.map((x) => x.employee_id)).toEqual([b!.id]);
  });

  it('with nobody left to write it the meeting ends without a summary and says why', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    t.mock.script(a!.id, [{ delayMs: 150 }, { text: 'A1' }]);
    const m = create([a!, b!], { rounds: 1 });
    t.ctx.meetings.start(m.id);
    await waitFor(() => acts("status = 'running'").length === 1);
    updateEmployee(t.ctx.db, b!.id, { status: 'archived' });
    updateEmployee(t.ctx.db, a!.id, { status: 'archived' });
    await until(m.id, 'ended');
    expect(systemText(m.id)).toMatch(/No summary: no participant is available to write it/);
    expect(meeting(m.id).meeting.summaryParseFailed).toBe(true);
  });

  it('majority [CONSENSUS] from round 2 ends the meeting early', async () => {
    const { people: [a, b, c] } = await setup();
    say(a!.id, 'A1 [CONSENSUS]', 'A2 agreed [CONSENSUS]'); say(b!.id, 'B1', 'B2 [CONSENSUS]'); say(c!.id, 'C1');
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!, c!], { rounds: 3 });
    t.ctx.meetings.start(m.id);
    await until(m.id, 'ended');
    expect(agentTurns(m.id).map((x) => x.text)).toEqual(['A1 [CONSENSUS]', 'B1', 'C1', 'A2 agreed [CONSENSUS]', 'B2 [CONSENSUS]']);
    expect(meeting(m.id).meeting.endReason).toMatch(/consensus/i);
  });

  it('a CEO /say is in the next speaker transcript; /decide forces the summary now', async () => {
    const { people: [a, b], requests } = await setup(['Ada', 'Ben']);
    say(a!.id, 'A1');
    t.mock.script(b!.id, [{ delayMs: 150 }, { text: 'B1' }]);
    t.mock.script(a!.id, [{ delayMs: 150 }, { text: 'A2' }]);
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!], { rounds: 3 });
    t.ctx.meetings.start(m.id);
    await waitFor(() => agentTurns(m.id).length === 1);
    const r = await t.inject('POST', `/api/meetings/${m.id}/say`, { text: 'Please converge on Friday.' });
    expect(r.statusCode).toBe(200);
    await waitFor(() => agentTurns(m.id).length === 2);
    expect((await t.inject('POST', `/api/meetings/${m.id}/decide`)).statusCode).toBe(200);
    await until(m.id, 'ended');
    expect(agentTurns(m.id).map((x) => x.text)).toEqual(['A1', 'B1', 'A2']);
    const turns = meeting(m.id).turns;
    expect(turns.find((x) => x.kind === 'ceo')).toMatchObject({ speakerId: 'ceo', text: 'Please converge on Friday.' });
    expect(requests.at(-1)!.input).toMatch(/final decision/i);
    expect(requests.at(-1)!.input).toContain('CEO (verified by Simployees):\n> Please converge on Friday.');
  });

  it('participants show the meeting activity while it runs and are released when it ends', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    t.mock.script(a!.id, [{ delayMs: 100 }, { text: 'A1' }]);
    say(b!.id, 'B1');
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!], { rounds: 1 });
    // Ben's session was stopped by the CEO earlier: the meeting shows him in the room but never restarts it
    const sb = t.ctx.orchestrator.startSession(b!.id);
    t.ctx.db.raw.prepare("UPDATE sessions SET status = 'stopped' WHERE id = ?").run(sb.id);
    t.ctx.meetings.start(m.id);
    expect(session(b!.id)).toEqual({ status: 'stopped', activity: 'meeting' });
    expect(t.ctx.db.raw.prepare('SELECT COUNT(*) n FROM sessions WHERE employee_id = ?').get(b!.id)).toEqual({ n: 1 });
    // his meeting turn waits for the CEO (I2); "Resume session" lets it run
    await waitFor(() => agentTurns(m.id).length === 1 && acts("status = 'queued'").length === 1);
    expect(session(b!.id)?.status).toBe('stopped');
    t.ctx.orchestrator.startSession(b!.id);
    await until(m.id, 'ended');
    expect([session(a!.id)?.activity, session(b!.id)?.activity]).toEqual(['idle', 'idle']);
    const changes = t.ctx.bus.since(0, 10000).filter((e) => e.type === 'activity.changed' && e.employeeId === b!.id).map((e) => e.payload.activity);
    expect(changes).toContain('meeting');
  });

  it('entering the room starts no session and leaves paused employees where they are', async () => {
    const { people: [a, b, c] } = await setup();
    t.mock.script(a!.id, [{ delayMs: 5000 }, { text: 'A1' }]);
    const sc = t.ctx.orchestrator.startSession(c!.id);
    updateEmployee(t.ctx.db, c!.id, { status: 'paused' });
    const m = create([a!, b!, c!]);
    t.ctx.meetings.start(m.id);
    expect(session(b!.id)).toBeUndefined(); // never ran: no session is created for the meeting
    expect(session(c!.id)).toEqual({ status: sc.status, activity: 'idle' });
    await t.ctx.meetings.end(m.id);
  });
});

describe('meeting setup', () => {
  it('needs 2..6 participants; departments expand to non-archived members; chair must take part', async () => {
    await setup([]);
    const dep = createDepartment(t.ctx.db, { name: 'Eng' });
    const big = createDepartment(t.ctx.db, { name: 'Ops' });
    const hire = (n: string, departmentId: string | null = null) =>
      createEmployee(t.ctx.db, { name: n, role: 'r', provider: 'mock', departmentId });
    const x = hire('Xia', dep.id); const y = hire('Yan', dep.id); const gone = hire('Old', dep.id);
    updateEmployee(t.ctx.db, gone.id, { status: 'archived' });
    for (let i = 0; i < 7; i++) hire(`Ops${i}`, big.id);
    const solo = hire('Solo');
    const post = (body: object) => t.inject('POST', '/api/meetings', { title: 'T', type: 'standup', objective: 'O', ...body });

    const ok = await post({ participantIds: [solo.id], departmentIds: [dep.id] });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().participants).toEqual([solo.id, x.id, y.id]);
    expect(ok.json().chairId).toBe(solo.id);
    expect(ok.json().maxRounds).toBe(3);
    const tooMany = await post({ departmentIds: [big.id] });
    expect(tooMany.statusCode).toBe(400);
    expect(tooMany.json().error.message).toMatch(/6/);
    expect((await post({ participantIds: [solo.id] })).statusCode).toBe(400);
    expect((await post({ participantIds: [solo.id, x.id], chairId: y.id })).statusCode).toBe(400);
    expect((await post({ participantIds: [solo.id, x.id], type: 'party' })).statusCode).toBe(400);
    expect((await post({ participantIds: [solo.id, x.id], rounds: 6 })).statusCode).toBe(400);
    const list = await t.inject('GET', '/api/meetings');
    expect(list.json()).toHaveLength(1);
    const channel = t.ctx.messaging.listChannels().find((c) => c.kind === 'meeting');
    expect(channel?.refId).toBe(ok.json().id);
  });

  it('agents cannot be sent messages through the meeting channel (the meeting drives turns)', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    const m = create([a!, b!]);
    const r = await t.inject('POST', '/api/messages', { channelId: m.channelId, body: 'hello all' });
    expect(r.statusCode).toBe(409);
  });

  it('agents cannot write into a meeting thread with their messaging tools either', async () => {
    const { people: [a, b] } = await setup(['Ada', 'Ben']);
    say(a!.id, 'A1'); say(b!.id, 'B1');
    t.mock.script(a!.id, [{ text: SUMMARY }]);
    const m = create([a!, b!], { rounds: 1 });
    t.ctx.meetings.start(m.id);
    await until(m.id, 'ended');
    const k = toolKit(t);
    const before = t.ctx.messaging.channelMessages(m.channelId!).length;
    const adaMsg = t.ctx.messaging.channelMessages(m.channelId!).find((x) => x.senderId === a!.id)!;
    const sent = await k.call(a!, 'send_message', { to: 'Ben', body: 'side chat', threadId: adaMsg.threadId });
    const replied = await k.call(b!, 'reply_to_message', { messageId: adaMsg.id, body: 'side reply' });
    expect([sent.ok, replied.ok]).toEqual([false, false]);
    expect(sent.content + replied.content).toMatch(/meeting/);
    expect(t.ctx.messaging.channelMessages(m.channelId!)).toHaveLength(before);
  });
});
