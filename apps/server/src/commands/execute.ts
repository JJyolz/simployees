import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { ApiError } from '../api/errors';
import type { Action, CommandPlan } from './parse';

export const PLAN_TTL_MS = 5 * 60_000;
const MAX_PLANS = 100;

interface Stored { text: string; plan: CommandPlan; at: number }

/** Plans waiting to be executed. In memory on purpose: a plan is a five-minute offer, not a record. */
export class PlanStore {
  private plans = new Map<string, Stored>();

  save(text: string, plan: CommandPlan): string {
    const id = `pln_${randomUUID()}`;
    this.plans.set(id, { text, plan, at: Date.now() });
    for (const [k] of this.plans) if (this.plans.size > MAX_PLANS) this.plans.delete(k);
    return id;
  }

  /** The stored plan, without using it up. 404 when unknown or used, 410 when older than five minutes. */
  peek(id: string): Stored {
    const s = this.plans.get(id);
    if (!s) throw new ApiError(404, 'not_found', 'That plan is unknown or was already used. Type the command again.');
    if (Date.now() - s.at > PLAN_TTL_MS) {
      this.plans.delete(id);
      throw new ApiError(410, 'gone', 'That plan expired after five minutes. Type the command again.');
    }
    return s;
  }

  /** Uses the plan up. Returns false if someone else already did. */
  take(id: string): boolean {
    return this.plans.delete(id);
  }
}

export interface ActionResult {
  type: Action['type'];
  ok: boolean;
  message: string;
  error?: string;
  /** For actions that only open a form in the app. */
  open?: { path: string; meetingType: string; title: string; participantIds: string[] };
}

type Call = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: object) => Promise<{ status: number; body: any }>;

/** Every action goes through the same HTTP routes the screens use, so validation, escalation gates, limits and audit all apply. */
export function internalCall(app: FastifyInstance, ctx: AppContext): Call {
  return async (method, url, body) => {
    const res = await app.inject({
      method, url, payload: body,
      headers: { host: `127.0.0.1:${ctx.cfg.port}`, 'x-simployees-token': ctx.token },
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };
}

async function run(ctx: AppContext, call: Call, a: Action): Promise<ActionResult> {
  const done = (message: string): ActionResult => ({ type: a.type, ok: true, message });
  const send = async (method: 'POST' | 'PATCH', url: string, body: object | undefined, message: string) => {
    const r = await call(method, url, body);
    if (r.status >= 400) return { type: a.type, ok: false, message: 'Failed', error: r.body?.error?.message ?? `request failed (${r.status})` } as ActionResult;
    return done(message);
  };
  switch (a.type) {
    case 'hire':
      return send('POST', '/api/employees', {
        name: a.name, role: a.role, provider: a.provider, model: a.model, templateId: a.templateId, ...(a.title ? { title: a.title } : {}),
        // sent only for a hire that goes above the standard profile, and only because the CEO confirmed the plan
        ...(a.escalations.length ? { confirmEscalation: true } : {}),
      }, `Hired ${a.name}`);
    case 'create_department':
      return send('POST', '/api/departments', { name: a.name }, `Created the ${a.name} department`);
    case 'assign_project_team': {
      const project = ctx.projects.get(a.projectId);
      const members = [...project.members];
      for (const id of a.employeeIds) if (!members.some((m) => m.employeeId === id)) members.push({ employeeId: id, role: 'member' });
      return send('PATCH', `/api/projects/${a.projectId}`, { members }, `Added ${a.departmentName} to the "${a.projectName}" team`);
    }
    case 'create_task':
      return send('POST', '/api/tasks', { title: a.title, assigneeId: a.assigneeId }, `Created "${a.title}" for ${a.assigneeName}`);
    case 'stop':
    case 'pause':
    case 'resume':
      return send('POST', `/api/employees/${a.employeeId}/${a.type}`, undefined, `${{ stop: 'Stopped', pause: 'Paused', resume: 'Resumed' }[a.type]} ${a.name}`);
    case 'stop_all':
      return send('POST', '/api/stop-all', undefined, 'Stopped all running agents');
    case 'message':
      return send('POST', '/api/messages', { recipientId: a.employeeId, body: a.text }, `Sent ${a.name} a message`);
    case 'open_meeting':
      return { ...done(`Opening the ${a.title} form`), open: { path: '/meetings', meetingType: a.meetingType, title: a.title, participantIds: a.participantIds } };
  }
}

const targetOf = (a: Action) => ('employeeId' in a ? a.employeeId : 'name' in a ? a.name : a.type === 'assign_project_team' ? a.projectId : a.type);

/** Runs the stored plan's actions in order and stops at the first one that fails. Everything is audited with the original text. */
export async function executePlan(ctx: AppContext, call: Call, planId: string, s: Stored, confirmed: boolean) {
  const results: ActionResult[] = [];
  for (const a of s.plan.actions) {
    const r = await run(ctx, call, a).catch((e): ActionResult => ({ type: a.type, ok: false, message: 'Failed', error: e instanceof Error ? e.message : String(e) }));
    results.push(r);
    audit(ctx.db, 'ceo', 'command.action', targetOf(a), { text: s.text, planId, action: a.type, ok: r.ok, ...(r.error ? { error: r.error } : {}) });
    if (!r.ok) break;
  }
  const ok = results.length === s.plan.actions.length && results.every((r) => r.ok);
  audit(ctx.db, 'ceo', 'command.execute', planId, { text: s.text, planId, confirmed, actions: s.plan.actions.length, ok });
  return { ok, results };
}
