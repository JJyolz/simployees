import { activityForTool, type Activity, type Settings } from '@simployees/shared';
import type { AppContext } from '../context';
import { createSession, currentSession, setSessionState } from '../orchestrator/sessions';
import { listEmployees } from '../org/repo';
import { addHistory, patchTask } from '../tasks/repo';
import type { ProviderHealth, RuntimeAdapter, TurnRequest, TurnResult, TurnSink } from '../runtime/types';
import { PROGRESS_TASK } from './seed';

/**
 * The demo company's runtime. Registered only in demo mode. It runs no model: a turn writes one labelled line of text
 * and calls no tools, so nothing reaches the network, a process or the disk.
 */
export class DemoAdapter implements RuntimeAdapter {
  id = 'demo' as const;
  label = 'Demo (simulated)';
  capabilities = { resume: false, interrupt: true, usage: 'unavailable' as const };

  async probe(_cfg: Settings): Promise<ProviderHealth> {
    return { available: true, detail: 'Simulated demo runtime. No AI runs and nothing costs credits.', models: ['demo'] };
  }

  async runTurn(req: TurnRequest, sink: TurnSink, signal: AbortSignal): Promise<TurnResult> {
    const history = [...req.history, { role: 'user' as const, content: req.input }];
    if (signal.aborted) return { status: 'aborted', finalText: '', history, usage: { kind: 'unavailable' } };
    const finalText = '[Simulated] This is a demo employee. No AI is running, so this work is not done for real.';
    sink.text(finalText);
    return { status: 'ok', finalText, history: [...history, { role: 'assistant', content: finalText }], usage: { kind: 'unavailable' } };
  }
}

type Step = (ctx: AppContext, people: string[]) => void;

let callN = 0;
function toolCall(ctx: AppContext, employeeId: string, name: string, args: Record<string, unknown>): void {
  const session = currentSession(ctx, employeeId) ?? createSession(ctx, employeeId, 'demo');
  ctx.bus.emit({ type: 'turn.tool_call', employeeId, sessionId: session.id, payload: { activationId: null, id: `demo_${++callN}`, name, args } });
  setSessionState(ctx, session.id, { activity: activityForTool(name, args) });
}
function setActivity(ctx: AppContext, employeeId: string, activity: Activity): void {
  const session = currentSession(ctx, employeeId) ?? createSession(ctx, employeeId, 'demo');
  setSessionState(ctx, session.id, { activity });
}
function say(ctx: AppContext, senderId: string, body: string): void {
  const general = ctx.messaging.listChannels().find((c) => c.kind === 'company');
  if (!general) return;
  const thread = ctx.db.raw.prepare('SELECT id FROM threads WHERE channel_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(general.id) as { id: string } | undefined;
  const threadId = thread?.id ?? ctx.messaging.createThread({ channelId: general.id, subject: 'Demo chatter' }).id;
  ctx.messaging.post({ channelId: general.id, threadId, senderId, body, type: 'chat' });
}
function moveProgressTask(ctx: AppContext): void {
  const t = ctx.db.raw.prepare('SELECT id, title, status, assignee_id FROM tasks WHERE title = ?').get(PROGRESS_TASK) as
    { id: string; title: string; status: 'in_progress' | 'in_review'; assignee_id: string | null } | undefined;
  if (!t) return;
  const to = t.status === 'in_progress' ? 'in_review' : 'in_progress';
  patchTask(ctx.db, t.id, { status: to });
  addHistory(ctx.db, t.id, t.assignee_id ?? 'system', t.status, to, 'simulated progress');
  ctx.bus.emit({ type: 'task.updated', employeeId: t.assignee_id ?? undefined, payload: { taskId: t.id, title: t.title, status: to, from: t.status, assigneeId: t.assignee_id, note: 'simulated progress' } });
}

/** One scripted cycle; `p[i]` is the i-th seeded demo employee. Every write lands in demo.db with simulated=1. */
const SCRIPT: Step[] = [
  (c, p) => toolCall(c, p[1]!, 'write_file', { path: 'src/checkout/coupon.ts' }),
  (c, p) => toolCall(c, p[2]!, 'read_file', { path: 'src/onboarding/checklist.tsx' }),
  (c, p) => say(c, p[1]!, 'Coupon codes now validate on the server. Can someone from Quality try an expired code?'),
  (c) => moveProgressTask(c),
  (c, p) => toolCall(c, p[7]!, 'run_tests', {}),
  (c, p) => { for (const i of [3, 5, 6]) setActivity(c, p[i]!, 'meeting'); },
  (c, p) => say(c, p[6]!, 'Tried an expired coupon: the error message is clear. Looks good to me.'),
  (c, p) => toolCall(c, p[4]!, 'query_knowledge', { query: 'release checklist' }),
  (c, p) => { for (const i of [1, 2, 3, 5, 6, 7]) setActivity(c, p[i]!, 'idle'); },
  (c, p) => toolCall(c, p[0]!, 'request_review', { taskId: 'demo' }),
  (c, p) => { setActivity(c, p[0]!, 'idle'); setActivity(c, p[4]!, 'idle'); },
];

/**
 * Plays the scripted activity on a timer. The timer runs only while demo mode is open and at least one browser is
 * connected over the websocket, so an unwatched demo costs no CPU.
 */
export class DemoActivity {
  private timer: NodeJS.Timeout | undefined;
  private next = 0;
  private closed = false;

  constructor(private ctx: AppContext, private intervalMs: number) {}

  get running(): boolean {
    return this.timer !== undefined;
  }

  setClients(n: number): void {
    if (this.closed) return;
    if (n > 0 && !this.timer) {
      this.timer = setInterval(() => this.tick(), this.intervalMs);
      this.timer.unref();
    } else if (n === 0) {
      this.stop();
    }
  }

  /** Runs the next scripted step. */
  tick(): void {
    if (this.closed) return;
    const people = listEmployees(this.ctx.db).filter((e) => e.provider === 'demo').map((e) => e.id);
    if (people.length < 9) return; // the seeded company was changed (people archived): stay quiet rather than guess
    const step = SCRIPT[this.next % SCRIPT.length]!;
    this.next++;
    try {
      step(this.ctx, people);
    } catch {
      // the demo is decoration; a step that no longer fits the data is skipped
    }
  }

  close(): void {
    this.closed = true;
    this.stop();
  }

  private stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }
}
