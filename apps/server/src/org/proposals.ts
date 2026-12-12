import { randomUUID } from 'node:crypto';
import { WorkflowDefinitionSchema, type Employee, type WorkflowDefinition } from '@simployees/shared';
import { ApiError, invalid, notFound } from '../api/errors';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { now } from '../orchestrator/sessions';
import type { ChatMessage, JSONSchema, RuntimeAdapter } from '../runtime/types';
import { getSettings } from '../settings';
import { getProject, listProjects } from '../tasks/repo';
import { planObjective } from './plan';
import { getEmployee, listEmployees } from './repo';
import { getTemplate, TEMPLATES } from './templates';
import { effectiveSkills, listSkills, usable } from '../skills/repo';

/**
 * P1 items 11–14 and 21: the Chief of Staff. A natural-language CEO objective becomes a proposal across one or more
 * projects, written by the Chief of Staff's LOCAL model and checked by the server (projects, authority, role separation,
 * dependencies and cycles, evidence). The CEO edits or cancels it; dispatch creates one pipeline run per project,
 * exactly once. When the model's answer is unusable, the deterministic single-project draft is offered instead,
 * labelled as a fallback. Nothing is hired and no skill is switched on: staffing gaps are recommendations only.
 */

export interface ProposalStep {
  key: string; title: string; ownerId: string; instruction: string;
  dependsOn?: string[]; acceptanceCriteria?: string[]; requiredEvidence?: ('file_change' | 'test_result' | 'artifact')[]; budgetUsd?: number;
}
export interface ProposalProject { projectId: string; managerId: string; reviewerId: string; steps: ProposalStep[] }
export interface StaffingGap { role: string; skill?: string; reason: string; templateId?: string; skillId?: string; skillName?: string }
export interface Proposal { summary: string; projects: ProposalProject[]; staffingGaps: StaffingGap[] }
export interface ProposalView {
  id: string; objective: string; status: 'draft' | 'dispatched' | 'cancelled'; source: 'model' | 'fallback' | 'edited';
  model: string | null; chiefOfStaffId: string | null; proposal: Proposal; errors: string[]; warnings: string[];
  runs: { projectId: string; runId: string }[] | null; createdAt: string; updatedAt: string; dispatchedAt: string | null;
}

const KEY = /^[a-z][a-z0-9_-]{0,39}$/;
const conflict = (m: string) => new ApiError(409, 'conflict', m);
const EVIDENCE = new Set(['file_change', 'test_result', 'artifact']);

/** What the model must return (Ollama structured output). Names or ids are both accepted for people. */
export const PROPOSAL_SCHEMA: JSONSchema = {
  type: 'object', required: ['summary', 'projects'],
  properties: {
    summary: { type: 'string' },
    projects: { type: 'array', items: { type: 'object', required: ['projectId', 'manager', 'reviewer', 'steps'], properties: {
      projectId: { type: 'string' }, manager: { type: 'string' }, reviewer: { type: 'string' },
      steps: { type: 'array', items: { type: 'object', required: ['key', 'title', 'owner', 'instruction'], properties: {
        key: { type: 'string' }, title: { type: 'string' }, owner: { type: 'string' }, instruction: { type: 'string' },
        dependsOn: { type: 'array', items: { type: 'string' } }, acceptanceCriteria: { type: 'array', items: { type: 'string' } },
        requiredEvidence: { type: 'array', items: { type: 'string', enum: ['file_change', 'test_result', 'artifact'] } },
      } } },
    } } },
    staffingGaps: { type: 'array', items: { type: 'object', required: ['role', 'reason'], properties: { role: { type: 'string' }, skill: { type: 'string' }, reason: { type: 'string' } } } },
  },
};

type Row = Record<string, any>;
const toView = (ctx: AppContext, r: Row): ProposalView => {
  const proposal = JSON.parse(r.proposal) as Proposal;
  const { errors, warnings } = validate(ctx, proposal);
  return {
    id: r.id, objective: r.objective, status: r.status, source: r.source, model: r.model, chiefOfStaffId: r.chief_of_staff_id,
    proposal, errors, warnings, runs: r.runs ? JSON.parse(r.runs) : null, createdAt: r.created_at, updatedAt: r.updated_at, dispatchedAt: r.dispatched_at,
  };
};

function chiefOfStaff(ctx: AppContext, id?: string): Employee {
  const e = id ? getEmployee(ctx.db, id) : listEmployees(ctx.db).find((x) => x.status === 'active' && /chief of staff/i.test(`${x.title ?? ''} ${x.role}`));
  if (!e) throw conflict(id ? 'That employee was not found.' : 'There is no Chief of Staff. Hire one (template "Chief of Staff") to plan company objectives.');
  if (e.status !== 'active') throw conflict(`${e.name} is ${e.status}.`);
  return e;
}

/** The facts the Chief of Staff plans from: projects with members (role, department, manager) and the skills in use. */
function companyBrief(ctx: AppContext, projectIds?: string[]): string {
  const people = new Map(listEmployees(ctx.db).map((e) => [e.id, e]));
  const projects = listProjects(ctx.db).filter((p) => p.status === 'active' && (!projectIds?.length || projectIds.includes(p.id)));
  const lines = projects.map((p) => {
    const members = p.members.map((m) => people.get(m.employeeId)).filter((e): e is Employee => !!e && e.status === 'active')
      .map((e) => {
        const skills = effectiveSkills(ctx.db, e).map((k) => k.name);
        return `    - ${e.name} (id ${e.id}): ${e.title || e.role}${e.managerId ? `, reports to ${people.get(e.managerId)?.name ?? e.managerId}` : ''}${skills.length ? `; skills: ${skills.join(', ')}` : ''}`;
      });
    return `- Project "${p.name}" (id ${p.id})${p.kind === 'code' && p.repoPath ? ', code project with a repository' : ''}\n  Members:\n${members.join('\n') || '    (none)'}`;
  });
  const library = listSkills(ctx.db).filter((k) => k.enabled && usable(k)).map((k) => `- ${k.name}: ${k.description}`);
  return `${lines.join('\n') || '(no active projects)'}${library.length ? `\n\nSkills in the company library (use the exact name in staffingGaps.skill when one fits):\n${library.join('\n')}` : ''}`;
}

const SYSTEM = (cos: Employee) => `You are ${cos.name}, Chief of Staff. Turn the CEO's objective into a plan for the projects listed.
Rules:
- Use only the listed projects and only their listed members, by name or id.
- For each project choose a manager (a member), a reviewer, and steps.
- The reviewer checks the work independently, so the reviewer must NOT own any step. Do not write review, QA or testing-only
  steps: Simployees adds an independent review step owned by the reviewer to every project.
- Every project needs a reviewer who is one of its members. The manager may be the reviewer when the manager owns no step;
  in a two-person project one member does the work and the other reviews.
- Each step has a short lowercase key (letters, digits, - or _), a title, an owner (a member), an instruction, and dependsOn (keys of earlier steps in the same project).
- In a code project, steps that change code need requiredEvidence ["file_change","test_result"].
- Give acceptance criteria that can be checked.
- If a skill or role is missing, list it in staffingGaps instead of assigning someone unsuitable.
Answer only with JSON in the requested format.`;

const REVIEW_STEP = /\b(review|qa|quality|verify|verification|test(s|ing)?|check)\b/i;

/**
 * A model often adds its own review or QA steps owned by the project's reviewer. Simployees adds the independent review
 * step itself, so those steps are folded into it (and dependencies on them dropped); any other step the reviewer
 * owns stays and fails the independent-review check.
 */
export function foldReviewSteps(p: Proposal): { proposal: Proposal; folded: string[] } {
  const folded: string[] = [];
  const projects = p.projects.map((pp) => {
    const drop = new Set(pp.steps.filter((s) => s.ownerId === pp.reviewerId && REVIEW_STEP.test(`${s.key} ${s.title}`)).map((s) => s.key));
    if (!drop.size || drop.size === pp.steps.length) return pp;
    folded.push(...[...drop].map((k) => `${pp.projectId}:${k}`));
    return { ...pp, steps: pp.steps.filter((s) => !drop.has(s.key)).map((s) => ({ ...s, dependsOn: (s.dependsOn ?? []).filter((d) => !drop.has(d)) })) };
  });
  return { proposal: { ...p, projects }, folded };
}

/** Model output (names or ids) → a proposal with ids; unknown people stay as given so validation can name them. */
function normalize(ctx: AppContext, raw: Row): Proposal {
  const people = listEmployees(ctx.db);
  const id = (who: unknown) => {
    const s = String(who ?? '').trim();
    return people.find((e) => e.id === s)?.id ?? people.find((e) => e.name.toLowerCase() === s.toLowerCase())?.id ?? s;
  };
  return {
    summary: String(raw.summary ?? '').slice(0, 2000),
    projects: (Array.isArray(raw.projects) ? raw.projects : []).map((p: Row) => ({
      projectId: String(p.projectId ?? ''), managerId: id(p.manager ?? p.managerId), reviewerId: id(p.reviewer ?? p.reviewerId),
      steps: (Array.isArray(p.steps) ? p.steps : []).map((s: Row) => ({
        key: String(s.key ?? '').toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40), title: String(s.title ?? '').slice(0, 200),
        ownerId: id(s.owner ?? s.ownerId), instruction: String(s.instruction ?? '').slice(0, 4000),
        dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn.map((d: unknown) => String(d).toLowerCase()) : [],
        acceptanceCriteria: Array.isArray(s.acceptanceCriteria) ? s.acceptanceCriteria.map((c: unknown) => String(c).slice(0, 500)).slice(0, 20) : [],
        requiredEvidence: Array.isArray(s.requiredEvidence) ? s.requiredEvidence.filter((x: unknown) => EVIDENCE.has(String(x))) : [],
        ...(typeof s.budgetUsd === 'number' && s.budgetUsd > 0 ? { budgetUsd: s.budgetUsd } : {}),
      })),
    })),
    staffingGaps: (Array.isArray(raw.staffingGaps) ? raw.staffingGaps : []).map((g: Row) => ({ role: String(g.role ?? ''), ...(g.skill ? { skill: String(g.skill) } : {}), reason: String(g.reason ?? '') })),
  };
}

/** Server-side checks. Errors block dispatch; warnings do not. */
export function validate(ctx: AppContext, p: Proposal): { errors: string[]; warnings: string[] } {
  const errors: string[] = []; const warnings: string[] = [];
  if (!p.projects.length) errors.push('The proposal has no projects.');
  const seen = new Set<string>();
  for (const pp of p.projects) {
    const proj = getProject(ctx.db, pp.projectId);
    if (!proj) { errors.push(`Project "${pp.projectId}" does not exist.`); continue; }
    const at = `Project "${proj.name}"`;
    if (proj.status !== 'active') errors.push(`${at} is not active.`);
    if (seen.has(proj.id)) errors.push(`${at} appears twice.`);
    seen.add(proj.id);
    const member = (id: string) => proj.members.some((m) => m.employeeId === id);
    const names = proj.members.map((m) => getEmployee(ctx.db, m.employeeId)?.name).filter(Boolean).join(', ');
    const choose = ` Choose from this project's members: ${names}.`;
    const person = (id: string, role: string) => {
      const e = getEmployee(ctx.db, id);
      if (!e) { errors.push(`${at}: the ${role} "${id}" is not an employee.${choose}`); return undefined; }
      if (!member(e.id)) errors.push(`${at}: ${e.name} (${role}) is not a member of the project.${choose}`);
      if (e.status !== 'active') errors.push(`${at}: ${e.name} (${role}) is ${e.status}.`);
      return e;
    };
    const manager = person(pp.managerId, 'manager');
    const reviewer = person(pp.reviewerId, 'reviewer');
    if (!pp.steps.length) errors.push(`${at} has no steps.`);
    const keys = new Set<string>();
    for (const s of pp.steps) {
      if (!KEY.test(s.key)) errors.push(`${at}: step key "${s.key}" must be lowercase letters, digits, - or _.`);
      if (keys.has(s.key)) errors.push(`${at}: step key "${s.key}" is used twice.`);
      keys.add(s.key);
      if (!s.title.trim() || !s.instruction.trim()) errors.push(`${at}: step "${s.key}" needs a title and an instruction.`);
      const owner = person(s.ownerId, `owner of step "${s.key}"`);
      // authority: the manager may only hand work to their reports, or to colleagues in their own department
      if (owner && manager && owner.id !== manager.id && owner.managerId !== manager.id && !(manager.departmentId && owner.departmentId === manager.departmentId)) {
        errors.push(`${at}: ${manager.name} may not assign step "${s.key}" to ${owner.name} (not their report or department colleague).`);
      }
      if (reviewer && s.ownerId === reviewer.id) {
        const others = proj.members.map((m) => getEmployee(ctx.db, m.employeeId)).filter((e) => e && e.id !== reviewer.id && e.status === 'active').map((e) => e!.name);
        errors.push(`${at}: ${reviewer.name} reviews the project, so cannot own step "${s.key}" (independent review).${others.length ? ` Give the step to ${others.join(' or ')}, or make one of them the reviewer and ${reviewer.name} the author.` : ''}`);
      }
      if (proj.kind === 'code' && proj.repoPath && /implement|code|build|fix|write/i.test(`${s.title} ${s.instruction}`) && !(s.requiredEvidence ?? []).includes('test_result')) {
        warnings.push(`${at}: step "${s.key}" changes code but does not require test_result evidence.`);
      }
    }
    for (const s of pp.steps) for (const d of s.dependsOn ?? []) if (!keys.has(d)) errors.push(`${at}: step "${s.key}" depends on unknown step "${d}".`);
    // cycles
    const deps = new Map(pp.steps.map((s) => [s.key, s.dependsOn ?? []]));
    const state = new Map<string, 0 | 1 | 2>();
    const visit = (k: string): boolean => {
      if (state.get(k) === 1) return true; if (state.get(k) === 2) return false;
      state.set(k, 1); for (const d of deps.get(k) ?? []) if (deps.has(d) && visit(d)) return true; state.set(k, 2); return false;
    };
    if (pp.steps.some((s) => visit(s.key))) errors.push(`${at}: the step dependencies form a cycle.`);
  }
  return { errors, warnings };
}

/** Adds the library sentence once: an edited proposal comes back with it already in the reason. */
const libraryNote = (reason: string, skill: string) => {
  const note = `"${skill}" is already in the skill library: assigning it to a member may be enough.`;
  return reason.includes(note) ? reason : `${reason} ${note}`;
};

/** Staffing gaps grounded in this company: who is missing for what was proposed, and which hire templates fit. */
function staffing(ctx: AppContext, p: Proposal): StaffingGap[] {
  const out: StaffingGap[] = [];
  const add = (g: StaffingGap) => { if (!out.some((x) => x.role === g.role)) out.push(g); };
  const library = listSkills(ctx.db).filter((k) => k.enabled && usable(k));
  for (const g of p.staffingGaps) {
    const t = TEMPLATES.find((x) => x.title.toLowerCase() === g.role.toLowerCase() || g.role.toLowerCase().includes(x.title.toLowerCase()));
    // an existing skill may cover the gap without a hire; it is only named here, never assigned or switched on
    const want = g.skill?.toLowerCase().trim();
    const k = want ? library.find((x) => x.name.toLowerCase().includes(want) || want.includes(x.name.toLowerCase())) : undefined;
    add({
      ...g, ...(t && t.id !== 'custom' ? { templateId: t.id } : {}),
      ...(k ? { skillId: k.id, skillName: k.name, reason: libraryNote(g.reason, k.name) } : {}),
    });
  }
  for (const pp of p.projects) {
    const proj = getProject(ctx.db, pp.projectId);
    if (!proj) continue;
    const people = proj.members.map((m) => getEmployee(ctx.db, m.employeeId)).filter((e): e is Employee => !!e && e.status === 'active');
    if (!people.some((e) => /\bqa\b|quality|test|review/i.test(`${e.title ?? ''} ${e.role}`))) {
      add({ role: getTemplate('qa_engineer')!.title, templateId: 'qa_engineer', reason: `Project "${proj.name}" has nobody whose role is testing or review.` });
    }
  }
  return out;
}

export class ProposalService {
  constructor(private ctx: AppContext) {}

  private row(id: string): Row {
    const r = this.ctx.db.raw.prepare('SELECT * FROM objective_proposals WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw notFound('proposal');
    return r;
  }
  get(id: string): ProposalView { return toView(this.ctx, this.row(id)); }

  /** Asks the Chief of Staff's local model. An unusable answer gives the labelled deterministic fallback. */
  async propose(input: { objective: string; projectIds?: string[]; chiefOfStaffId?: string }, signal: AbortSignal): Promise<ProposalView> {
    const { ctx } = this;
    const cos = chiefOfStaff(ctx, input.chiefOfStaffId);
    for (const pid of input.projectIds ?? []) if (!getProject(ctx.db, pid)) throw notFound('project');
    const settings = getSettings(ctx.db);
    const provider = cos.provider || settings.defaultProvider;
    let adapter: RuntimeAdapter;
    try { adapter = ctx.adapters.get(provider as RuntimeAdapter['id']); } catch { throw conflict(`${cos.name}'s model provider "${provider}" is not available.`); }
    const model = cos.model || settings.defaultModel;
    let proposal: Proposal | undefined; let note = ''; let repaired = '';
    const ask = (history: ChatMessage[], text: string) => adapter.runTurn({
      sessionId: `proposal-${randomUUID()}`, employeeId: cos.id, model, system: SYSTEM(cos), history, tools: [], cwd: ctx.dataDir, maxSteps: 1,
      responseSchema: PROPOSAL_SCHEMA, input: text,
    }, { text() {}, toolCall() {}, executeTool: async () => ({ ok: false, content: 'no tools' }), toolResult() {} }, AbortSignal.any([signal, AbortSignal.timeout(settings.turnTimeoutMs)]));
    const read = (text: string): Proposal | undefined => {
      try {
        const f = foldReviewSteps(normalize(ctx, JSON.parse(text.replace(/^```(json)?|```$/g, '').trim())));
        if (f.folded.length) f.proposal.summary = `${f.proposal.summary} (Review steps the model wrote for the reviewer were folded into the independent review: ${f.folded.join(', ')}.)`.trim();
        return f.proposal;
      } catch { return undefined; }
    };
    const first = `Objective from the CEO:\n${input.objective}\n\nProjects you may plan for:\n${companyBrief(ctx, input.projectIds)}`;
    const res = await ask([], first);
    if (res.status === 'ok') {
      proposal = read(res.finalText);
      if (!proposal) note = 'The Chief of Staff answered with text that is not the requested JSON.';
      // one correction round: the same model sees the server's checks and fixes its own draft
      const errs = proposal ? validate(ctx, proposal).errors : [];
      if (errs.length) {
        const fix = await ask([{ role: 'user', content: first }, { role: 'assistant', content: res.finalText }],
          `The server rejected this plan:\n- ${errs.join('\n- ')}\nReturn the whole corrected plan as JSON. Change only what these problems need.`);
        const second = fix.status === 'ok' ? read(fix.finalText) : undefined;
        if (second && validate(ctx, second).errors.length < errs.length) { proposal = second; repaired = errs.join(' '); }
      }
    } else note = `The Chief of Staff's model did not answer (${res.error?.message ?? res.status}).`;
    let source: 'model' | 'fallback' = 'model';
    if (!proposal || validate(ctx, proposal).errors.length) {
      const why = note || `The Chief of Staff's proposal did not pass the checks: ${validate(ctx, proposal!).errors.slice(0, 5).join(' ')}`;
      const fb = this.fallback(ctx, input, cos);
      if (fb) { proposal = { ...fb, summary: `FALLBACK (deterministic draft, not written by a model). ${why}` }; source = 'fallback'; }
      else if (!proposal) throw conflict(`${why} No deterministic fallback was possible for these projects.`);
    }
    if (source === 'model' && repaired) proposal.summary = `${proposal.summary} (Corrected once after the server's checks: ${repaired})`.trim();
    proposal.staffingGaps = staffing(ctx, proposal);
    const id = `obj_${randomUUID()}`; const ts = now();
    ctx.db.raw.prepare(
      `INSERT INTO objective_proposals (id, objective, chief_of_staff_id, status, proposal, source, model, created_at, updated_at) VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
    ).run(id, input.objective, cos.id, JSON.stringify(proposal), source, `${provider}:${model}`, ts, ts);
    audit(ctx.db, 'ceo', 'objective.propose', id, { source, projects: proposal.projects.map((p) => p.projectId) });
    return this.get(id);
  }

  /** The existing single-project draft per project, as a proposal (needs a manager among the members). */
  private fallback(ctx: AppContext, input: { objective: string; projectIds?: string[] }, cos: Employee): Proposal | undefined {
    const projects = listProjects(ctx.db).filter((p) => p.status === 'active' && p.kind === 'code' && p.repoPath && (!input.projectIds?.length || input.projectIds.includes(p.id)));
    const out: ProposalProject[] = [];
    for (const p of projects) {
      const managerId = p.members.map((m) => getEmployee(ctx.db, m.employeeId)).find((e) => e && e.status === 'active' && /manager|lead|chief/i.test(`${e.title ?? ''} ${e.role}`))?.id
        ?? p.members[0]?.employeeId;
      if (!managerId) continue;
      try {
        const d = planObjective(ctx, { objective: input.objective, projectId: p.id, managerId });
        const role = (k: string) => d.definition.roles.find((r) => r.key === k)!.employeeId;
        out.push({ projectId: p.id, managerId, reviewerId: role('review'), steps: d.definition.steps!.filter((s) => s.key !== 'review').map((s) => ({
          key: s.key!, title: s.title!, ownerId: role(s.roleKey!), instruction: s.instruction, dependsOn: s.dependsOn ?? [], requiredEvidence: s.requiredEvidence ?? [], acceptanceCriteria: [],
        })) });
      } catch { /* no honest plan for this project */ }
    }
    void cos;
    return out.length ? { summary: '', projects: out, staffingGaps: [] } : undefined;
  }

  update(id: string, proposal: unknown): ProposalView {
    const r = this.row(id);
    if (r.status !== 'draft') throw conflict(`The proposal is ${r.status}; only a draft can be edited.`);
    const p = normalize(this.ctx, proposal as Row);
    p.staffingGaps = staffing(this.ctx, p);
    this.ctx.db.raw.prepare("UPDATE objective_proposals SET proposal = ?, source = 'edited', updated_at = ? WHERE id = ?").run(JSON.stringify(p), now(), id);
    return this.get(id);
  }

  cancel(id: string): ProposalView {
    const r = this.row(id);
    if (r.status === 'dispatched') throw conflict('The proposal was already dispatched; cancel its workflow runs instead.');
    this.ctx.db.raw.prepare("UPDATE objective_proposals SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now(), id);
    audit(this.ctx.db, 'ceo', 'objective.cancel', id, {});
    return this.get(id);
  }

  /** Exactly once: a second call returns the same runs. One pipeline run per project, with an independent review step. */
  dispatch(id: string): ProposalView {
    const { ctx } = this;
    const r = this.row(id);
    if (r.status === 'dispatched') return this.get(id);
    if (r.status === 'cancelled') throw conflict('The proposal was cancelled.');
    const view = toView(ctx, r);
    if (view.errors.length) throw invalid(`The proposal cannot be dispatched yet: ${view.errors.join(' ')}`);
    const defs = view.proposal.projects.map((pp) => { const pr = getProject(ctx.db, pp.projectId)!; return { pp, def: toDefinition(view.objective, pp, pr.kind === 'code' && !!pr.repoPath) }; });
    const runs: { projectId: string; runId: string }[] = [];
    ctx.db.tx(() => {
      const claimed = ctx.db.raw.prepare("UPDATE objective_proposals SET status = 'dispatched', dispatched_at = ?, updated_at = ? WHERE id = ? AND status = 'draft'").run(now(), now(), id);
      if (!claimed.changes) return;
      for (const { pp, def } of defs) {
        const run = ctx.workflows.create({ name: `${view.objective.slice(0, 60)} · ${getProject(ctx.db, pp.projectId)!.name}`, definition: def });
        if (run.error) throw conflict(`Could not start the run for project ${pp.projectId}: ${run.error}`);
        runs.push({ projectId: pp.projectId, runId: run.id });
        // budgets the proposal gave its steps go on the tasks the run created
        for (const s of pp.steps) if (s.budgetUsd) {
          const tid = (run.state.taskIds as Record<string, string> | undefined)?.[s.key];
          if (tid) ctx.tasks.update(tid, { budgetUsd: s.budgetUsd } as never, 'ceo');
        }
      }
      ctx.db.raw.prepare('UPDATE objective_proposals SET runs = ? WHERE id = ?').run(JSON.stringify(runs), id);
    });
    audit(ctx.db, 'ceo', 'objective.dispatch', id, { runs });
    return this.get(id);
  }
}

/** One project of a proposal → a pipeline: its steps, then an independent review step owned by the reviewer. */
export function toDefinition(objective: string, pp: ProposalProject, code: boolean): WorkflowDefinition {
  const people = [...new Set([...pp.steps.map((s) => s.ownerId), pp.reviewerId])];
  const roleOf = (id: string) => `p${people.indexOf(id) + 1}`;
  const leaves = pp.steps.filter((s) => !pp.steps.some((o) => (o.dependsOn ?? []).includes(s.key))).map((s) => s.key);
  return WorkflowDefinitionSchema.parse({
    mode: 'pipeline', objective, projectId: pp.projectId, completion: 'all_tasks_done', limits: { maxMessages: 300, timeoutMs: 8 * 3_600_000 },
    roles: people.map((id) => ({ key: roleOf(id), employeeId: id })),
    steps: [
      ...pp.steps.map((s) => ({
        key: s.key, title: s.title, roleKey: roleOf(s.ownerId), instruction: s.instruction,
        ...(s.dependsOn?.length ? { dependsOn: s.dependsOn } : {}), ...(s.acceptanceCriteria?.length ? { acceptanceCriteria: s.acceptanceCriteria } : {}),
        ...(s.requiredEvidence?.length ? { requiredEvidence: s.requiredEvidence } : {}),
      })),
      { key: pp.steps.some((s) => s.key === 'independent-review') ? 'final-independent-review' : 'independent-review', title: 'Independent review', roleKey: roleOf(pp.reviewerId), dependsOn: leaves,
        instruction: code
          ? 'Review the work independently: you did not do it. Write your own tests from the acceptance criteria, commit them, run run_tests, and report what passes or fails. Do not change the work.'
          : 'Review the work independently: you did not do it. Check it against the acceptance criteria and report what is right or wrong.',
        ...(code ? { requiredEvidence: ['test_result'] } : {}) },
    ],
  });
}
