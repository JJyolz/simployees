import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { escalations, HireProposalSchema, PERMISSION_PROFILES, AUTONOMIES } from '@simployees/shared';
import { ApiError } from '../api/errors';
import type { AppContext } from '../context';
import type { JSONSchema, TurnSink } from '../runtime/types';
import { getSettings } from '../settings';
import { listSkills, usable } from '../skills/repo';
import { listDepartments } from './repo';

/** The mock runtime's script key for the proposal turn (tests and the e2e scenario's "@hire" entry). */
export const HIRE_KEY = '@hire';

export interface HireProposal {
  name: string; title: string; role: string; department: string; instructions: string;
  permissionProfile: 'readonly' | 'standard' | 'builder'; autonomy: 'manual' | 'assisted' | 'autonomous'; skills: string[];
  /** The existing department with that name, or null (hiring then creates it). */
  departmentId: string | null;
  /** Library skills the proposal named (usable ones only), and names the library does not have. */
  matchedSkills: { id: string; name: string }[]; unknownSkills: string[];
  /** True when the proposal asks for more than the safe default; the CEO must confirm before hiring. */
  escalated: boolean; reasons: string[];
}

export const HIRE_PROPOSAL_JSON_SCHEMA: JSONSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' }, title: { type: 'string' }, role: { type: 'string' }, department: { type: 'string' },
    instructions: { type: 'string' },
    permissionProfile: { type: 'string', enum: [...PERMISSION_PROFILES] },
    autonomy: { type: 'string', enum: [...AUTONOMIES] },
    skills: { type: 'array', items: { type: 'string' } },
  },
  required: ['name', 'title', 'role', 'department', 'instructions', 'permissionProfile', 'autonomy', 'skills'],
};

const MAX_DESCRIPTION = 4000;

function systemPrompt(departments: string[], skills: string[]): string {
  return [
    'You help the CEO of a company of AI employees write a job profile for one new employee.',
    'Reply with ONE JSON object only, matching the schema: name (a short first name), title, role (one or two sentences),',
    'department, instructions (how this employee should work, a few short lines), permissionProfile, autonomy, skills.',
    'permissionProfile: "readonly" (reads only), "standard" (asks before writing files or running commands; the default),',
    '"builder" (writes files without asking). Choose the lowest that fits. Do not choose "custom".',
    'autonomy: "manual", "assisted" (the default: every write or command needs approval) or "autonomous". Prefer "assisted".',
    `Existing departments: ${departments.length ? departments.join(', ') : 'none yet'}. Prefer one of these.`,
    `Skills in the company library: ${skills.length ? skills.join(', ') : 'none'}. Only list skills from this library.`,
  ].join('\n');
}

/** Tolerates a ```json fence or text around one JSON object. */
function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return undefined; }
}

/**
 * Runs ONE turn on the default provider (no tools, structured output) and validates the answer. Creates nothing:
 * no employee, session, activation or audit row. The CEO reviews the proposal and hires through the normal path.
 */
export async function proposeHire(ctx: AppContext, description: string): Promise<HireProposal> {
  const settings = getSettings(ctx.db);
  const text = description.trim().slice(0, MAX_DESCRIPTION);
  let adapter;
  try { adapter = ctx.adapters.get(settings.defaultProvider); } catch {
    throw new ApiError(503, 'provider_unavailable', `The default provider "${settings.defaultProvider}" is not installed. Choose another in Settings.`);
  }
  const health = (await ctx.adapters.health(settings))[adapter.id];
  if (!health?.available) {
    throw new ApiError(503, 'provider_unavailable', `${adapter.label} is unavailable: ${health?.detail ?? 'not probed'}`);
  }

  const departments = listDepartments(ctx.db);
  const library = listSkills(ctx.db).filter((s) => s.enabled && usable(s));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), settings.turnTimeoutMs);
  const sink: TurnSink = {
    text: () => {}, toolCall: () => {}, toolResult: () => {},
    executeTool: async () => ({ ok: false, content: 'No tools are available here.' }),
  };
  let result;
  try {
    result = await adapter.runTurn({
      sessionId: `hire_${randomUUID()}`, employeeId: HIRE_KEY, model: settings.defaultModel,
      system: systemPrompt(departments.map((d) => d.name), library.map((s) => s.name)),
      history: [], input: `Describe the employee the CEO wants:\n${text}`, tools: [], cwd: join(ctx.dataDir, 'workspaces'),
      maxSteps: 1, responseSchema: HIRE_PROPOSAL_JSON_SCHEMA,
    }, sink, AbortSignal.any([controller.signal, ctx.lifetime.signal])); // a mode switch stops it too
  } catch (e) {
    throw new ApiError(503, 'provider_unavailable', `${adapter.label} could not answer: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    clearTimeout(timer);
  }
  if (result.status !== 'ok') {
    throw new ApiError(503, 'provider_unavailable', `${adapter.label} could not answer: ${result.error?.message ?? result.status}`);
  }
  const parsed = HireProposalSchema.safeParse(extractJson(result.finalText));
  if (!parsed.success) {
    throw new ApiError(502, 'invalid_proposal', 'The model did not return a valid proposal. Try again, or describe the role differently.');
  }
  const p = parsed.data;
  const reasons: string[] = [];
  let profile = p.permissionProfile;
  if (profile === 'custom') {
    profile = 'standard';
    reasons.push('The model asked for custom permissions; this proposal uses the standard profile instead. Custom permissions are set only in the Studio.');
  }
  reasons.push(...escalations({ permissionProfile: profile, autonomy: p.autonomy, permissions: {} }));

  const byName = new Map(library.map((s) => [s.name.toLowerCase(), s]));
  const named = [...new Set(p.skills.map((s) => s.trim()).filter(Boolean))];
  const dep = departments.find((d) => d.name.toLowerCase() === p.department.toLowerCase());
  return {
    ...p, permissionProfile: profile, department: dep?.name ?? p.department, departmentId: dep?.id ?? null,
    matchedSkills: named.flatMap((n) => { const s = byName.get(n.toLowerCase()); return s ? [{ id: s.id, name: s.name }] : []; }),
    unknownSkills: named.filter((n) => !byName.has(n.toLowerCase())),
    escalated: reasons.length > 0, reasons,
  };
}
