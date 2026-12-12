import {
  escalations, matchEmployeesByName, MEETING_TYPE_LABELS, MEETING_TYPES,
  type Department, type Employee, type MeetingType, type ProviderId,
} from '@simployees/shared';
import { getTemplate } from '../org/templates';

/**
 * Rule-based command parser. Pure and deterministic: the same text and company always give the same plan, and
 * nothing here touches the database. Every action is later carried out through the normal services and routes.
 */
export type Action =
  | { type: 'hire'; name: string; role: string; title?: string; templateId: string; provider: ProviderId; model: string; escalations: string[] }
  | { type: 'create_department'; name: string }
  | { type: 'assign_project_team'; projectId: string; projectName: string; departmentId: string; departmentName: string; employeeIds: string[] }
  | { type: 'create_task'; title: string; assigneeId: string; assigneeName: string }
  | { type: 'open_meeting'; meetingType: MeetingType; title: string; participantIds: string[] }
  | { type: 'stop_all' }
  | { type: 'stop' | 'pause' | 'resume'; employeeId: string; name: string }
  | { type: 'message'; employeeId: string; name: string; text: string };

export type ConfirmReason = 'destructive' | 'expensive' | 'permission' | 'hire';
export interface CommandPlan { actions: Action[]; summary: string; requiresConfirm: boolean; reason?: ConfirmReason }
export interface CommandError { error: string; suggestions?: string[] }
export interface CommandContext {
  employees: Employee[];
  departments: Department[];
  projects: { id: string; name: string; status: string }[];
  settings: { defaultProvider: ProviderId; defaultModel: string };
}

export const MAX_HIRE = 10;
/** Hiring this many at once, or starting agent work for this many people, needs the CEO's confirmation. */
export const EXPENSIVE_AT = { hires: 2, workers: 3 };

const DEFAULT_SUGGESTIONS = ['Hire three Python developers.', 'Create a research department.', 'Stop all running agents.'];
const SUGGESTIONS: Record<string, string[]> = {
  hire: ['Hire two QA testers.', 'Hire three Python developers.', 'Hire a researcher.'],
  create: ['Create a research department.', 'Create a design department.', 'Hire three Python developers.'],
  assign: ['Assign the website project to the engineering team.', 'Have the security engineer review the backend.', 'Organize an architecture meeting.'],
  have: ['Have the security engineer review the backend.', 'Assign the website project to the engineering team.', 'Organize an architecture meeting.'],
  organize: ['Organize an architecture meeting.', 'Organize a brainstorm meeting.', 'Have the security engineer review the backend.'],
  stop: ['Stop all running agents.', 'Stop Omar.', 'Pause Omar.'],
  message: ['Message Omar Please check the build.', 'Stop all running agents.', 'Hire two QA testers.'],
};

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
};

/** First match wins. The matched word decides which role template a hire starts from. */
const TEMPLATE_WORDS: [RegExp, string][] = [
  [/security/, 'security_engineer'], [/\bqa\b|tester|testing|quality/, 'qa_engineer'], [/python/, 'python_engineer'],
  [/front-?\s?end|\bui\b|react/, 'frontend_engineer'], [/back-?\s?end|\bapi\b/, 'backend_engineer'],
  [/devops|infrastructure|\bsre\b/, 'devops_engineer'], [/architect/, 'software_architect'],
  [/\bai\b|\bml\b|machine learning|\bllm\b/, 'ai_engineer'], [/research|scientist/, 'researcher'],
  [/project manager|\bpm\b|manager/, 'project_manager'], [/analyst/, 'business_analyst'],
  [/marketing|marketer|copywriter/, 'marketing_specialist'], [/chief of staff/, 'chief_of_staff'],
];

const MEETING_WORDS: [RegExp, MeetingType][] = [
  [/architecture/, 'architecture_review'], [/brainstorm/, 'brainstorm'], [/planning|\bplan\b/, 'project_planning'],
  [/debate/, 'technical_debate'], [/incident/, 'incident'], [/code review|\breview\b/, 'code_review'],
  [/stand-?\s?up|daily/, 'standup'], [/strateg|executive/, 'executive_strategy'], [/red[- ]team/, 'red_team'],
];

const fail = (error: string, suggestions?: string[]): CommandError => ({ error, ...(suggestions ? { suggestions } : {}) });
const isError = (x: unknown): x is CommandError => !!x && typeof x === 'object' && 'error' in x;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] ?? '');

const singular = (w: string) => (/ies$/i.test(w) ? w.replace(/ies$/i, 'y') : /(ss|us)$/i.test(w) ? w : w.replace(/s$/i, ''));
/** "python developers" -> "Python Developer"; known acronyms (QA, AI) stay upper case. */
const ACRONYMS = new Set(['qa', 'ai', 'ui', 'ux', 'ml', 'sre', 'pm', 'api', 'llm']);
const titleCase = (s: string) => s.split(/\s+/).filter(Boolean)
  .map((w) => (ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1).toLowerCase())).join(' ');

const pool = (c: CommandContext) => c.employees.filter((e) => e.status !== 'archived');
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** A name, a first name, or a job title ("security engineer"). Callers decide what 0 or 2+ matches mean. */
function findEmployees(query: string, c: CommandContext): Employee[] {
  const q = query.replace(/^the\s+/i, '').trim();
  const byName = matchEmployeesByName(pool(c), q);
  if (byName.length) return byName;
  const k = norm(q);
  return k ? pool(c).filter((e) => [e.title, e.role].some((t) => norm(t ?? '') === k || norm(t ?? '').includes(k))) : [];
}

function one(query: string, c: CommandContext): Employee | CommandError {
  const hits = findEmployees(query, c);
  if (hits.length === 1) return hits[0]!;
  if (!hits.length) return fail(`I could not find an employee called "${query}".`);
  return fail(`"${query}" could mean ${list(hits.map((e) => `${e.name} (${e.title || e.role})`))}. Use a full name.`);
}

/** "Mira as a designer" -> Mira + "a designer"; "a designer named Zed" -> Zed + "a designer". No name given: undefined. */
function splitName(rest: string): { name?: string; roleText: string } | CommandError {
  const bare = /^(?:named|called)\s+(.+)$/i.exec(rest);
  if (bare) return fail(`What role should ${bare[1]} have? Try: "Hire ${bare[1]} as a designer."`);
  const after = /^(.+?)\s+(?:named|called)\s+(.+)$/i.exec(rest);
  const as = /^(.+?)\s+as\s+(.+)$/i.exec(rest);
  // "as" only names a person when the text before it is not itself a count or an article ("hire a tester as ...")
  const nameFirst = as && !/^(?:an?|the|\d+)\b/i.test(as[1]!) && !(as[1]!.split(' ')[0]!.toLowerCase() in NUMBERS) ? as : null;
  const [name, roleText] = after ? [after[2]!, after[1]!] : nameFirst ? [nameFirst[1]!, nameFirst[2]!] : [undefined, rest];
  if (name === undefined) return { roleText };
  const clean = name.replace(/^["'\u2018\u201c]+|["'\u2019\u201d,;:]+$/g, '').trim().slice(0, 60);
  return { name: clean === clean.toLowerCase() ? titleCase(clean) : clean, roleText };
}

function hire(text: string, c: CommandContext): CommandPlan | CommandError {
  const split = splitName(text);
  if (isError(split)) return split;
  const rest = split.roleText;
  const m = /^(\d+|[a-z]+)\s+(.+)$/i.exec(rest);
  const word = m?.[1]!.toLowerCase();
  const n = word === undefined ? NaN : /^\d+$/.test(word) ? Number(word) : word === 'a' || word === 'an' ? 1 : NUMBERS[word];
  const counted = n !== undefined && !Number.isNaN(n); // "hire senior qa testers": the first word is not a count
  const count = counted ? n! : 1;
  const roleText = (counted ? m![2]! : rest).replace(/^(?:an?|the)\s+/i, '').trim();
  if (count < 1) return fail('Hire at least one person.');
  if (count > MAX_HIRE) return fail(`I can hire at most ${MAX_HIRE} people at once; ${count} is too many.`);
  if (split.name && count > 1) return fail(`A name belongs to one person. Name one person at a time, for example "Hire ${split.name} as a designer."`);
  if (split.name && pool(c).some((e) => e.name.toLowerCase() === split.name!.toLowerCase())) {
    return fail(`There is already an employee called ${split.name}. Choose another name.`);
  }
  if (!roleText) return fail('Say who to hire, for example "Hire two QA testers."');

  const words = roleText.split(/\s+/).map((w, i, all) => (i === all.length - 1 ? singular(w) : w));
  const base = titleCase(words.join(' ')).slice(0, 50);
  const lower = words.join(' ').toLowerCase();
  const templateId = TEMPLATE_WORDS.find(([re]) => re.test(lower))?.[1] ?? 'custom';
  const tpl = getTemplate(templateId)!;
  const reasons = escalations({ permissionProfile: tpl.permissionProfile, autonomy: tpl.autonomy, permissions: {} });
  const taken = new Set(c.employees.map((e) => e.name.toLowerCase()));
  const actions: Action[] = [];
  for (let i = 1; actions.length < count; i++) {
    const name = split.name ?? `${base} ${i}`;
    // a generated name steps past taken ones; a name the CEO typed was already checked above (the loop would never end otherwise)
    if (!split.name && taken.has(name.toLowerCase())) continue;
    actions.push({
      type: 'hire', name, role: base, ...(templateId === 'custom' ? { title: base } : {}), templateId,
      provider: c.settings.defaultProvider, model: c.settings.defaultModel, escalations: reasons,
    });
  }
  return finish(actions, `Hire ${plural(count, base)} from the ${tpl.title} template (provider ${c.settings.defaultProvider}).`);
}

/** Works out the confirmation a plan needs. Permission first, then destructive, then expensive. */
function finish(actions: Action[], summary: string): CommandPlan {
  const hires = actions.filter((a) => a.type === 'hire');
  const working = actions.filter((a) => a.type === 'create_task' || a.type === 'message').length;
  const reason: ConfirmReason | undefined =
    hires.some((a) => a.type === 'hire' && a.escalations.length) ? 'permission'
      : actions.some((a) => a.type === 'stop' || a.type === 'stop_all') ? 'destructive'
        : hires.length >= EXPENSIVE_AT.hires || working >= EXPENSIVE_AT.workers ? 'expensive'
          // every hire is shown as a plan first, a single standard one included
          : hires.length ? 'hire' : undefined;
  // a builder-level hire needs the permission confirmation; two or more is expensive; any other hire is only previewed
  return { actions, summary, requiresConfirm: !!reason, ...(reason ? { reason } : {}) };
}

function createDepartment(name: string, c: CommandContext): CommandPlan | CommandError {
  const label = titleCase(name.replace(/^(?:a|an|the)\s+/i, '').trim());
  if (!label) return fail('Name the department, for example "Create a research department."');
  if (c.departments.some((d) => d.name.toLowerCase() === label.toLowerCase())) return fail(`A department called "${label}" already exists.`);
  return finish([{ type: 'create_department', name: label }], `Create the ${label} department.`);
}

function assignProject(projectQ: string, teamQ: string, c: CommandContext): CommandPlan | CommandError {
  const pq = norm(projectQ);
  const active = c.projects.filter((p) => p.status === 'active');
  const project = active.find((p) => norm(p.name) === pq) ?? active.find((p) => norm(p.name).includes(pq));
  if (!project) return fail(`I could not find an active project called "${projectQ}". Projects: ${active.map((p) => p.name).join(', ') || 'none yet'}.`);
  const tq = norm(teamQ);
  const dep = c.departments.find((d) => norm(d.name) === tq) ?? c.departments.find((d) => norm(d.name).includes(tq));
  if (!dep) return fail(`I could not find a team or department called "${teamQ}". Departments: ${c.departments.map((d) => d.name).join(', ') || 'none yet'}.`);
  const members = pool(c).filter((e) => e.departmentId === dep.id);
  if (!members.length) return fail(`The ${dep.name} department has no employees yet.`);
  return finish(
    [{ type: 'assign_project_team', projectId: project.id, projectName: project.name, departmentId: dep.id, departmentName: dep.name, employeeIds: members.map((e) => e.id) }],
    `Add the ${plural(members.length, 'member')} of ${dep.name} (${list(members.map((e) => e.name))}) to the "${project.name}" project team. This does not assign any tasks.`,
  );
}

function review(who: string, verb: string, what: string, c: CommandContext): CommandPlan | CommandError {
  const e = one(who, c);
  if (isError(e)) return e;
  const title = `${titleCase(verb)} the ${what.replace(/^the\s+/i, '').trim()}`;
  return finish([{ type: 'create_task', title, assigneeId: e.id, assigneeName: e.name }], `Create the task "${title}" and assign it to ${e.name}.`);
}

function meeting(kind: string, withWho: string | undefined, c: CommandContext): CommandPlan | CommandError {
  const meetingType = MEETING_WORDS.find(([re]) => re.test(kind.toLowerCase()))?.[1];
  if (!meetingType) return fail(`I do not know that meeting type. Types: ${MEETING_TYPES.map((t) => MEETING_TYPE_LABELS[t]).join(', ')}.`);
  const participantIds: string[] = [];
  for (const part of (withWho ?? '').split(/\s*(?:,|\band\b)\s*/i).filter(Boolean)) {
    const e = one(part, c);
    if (isError(e)) return e;
    if (!participantIds.includes(e.id)) participantIds.push(e.id);
  }
  const title = `${MEETING_TYPE_LABELS[meetingType]} meeting`;
  const who = participantIds.length ? ` with ${list(participantIds.map((id) => c.employees.find((e) => e.id === id)!.name))}` : '';
  return finish([{ type: 'open_meeting', meetingType, title, participantIds }], `Open the new-meeting form for a ${title.toLowerCase()}${who}. Nothing starts until you choose the people and press Create.`);
}

function control(verb: 'stop' | 'pause' | 'resume', who: string, c: CommandContext): CommandPlan | CommandError {
  const e = one(who, c);
  if (isError(e)) return e;
  const text = { stop: `Stop ${e.name}'s running work and end their session.`, pause: `Pause ${e.name}: no new work is started for them.`, resume: `Resume ${e.name}.` }[verb];
  return finish([{ type: verb, employeeId: e.id, name: e.name }], text);
}

function message(rest: string, c: CommandContext): CommandPlan | CommandError {
  const tokens = rest.split(/\s+/);
  for (let k = Math.min(3, tokens.length); k >= 1; k--) {
    const hits = matchEmployeesByName(pool(c), tokens.slice(0, k).join(' ').replace(/[:,]+$/, ''));
    if (!hits.length) continue;
    if (hits.length > 1) return fail(`"${tokens.slice(0, k).join(' ')}" could mean ${list(hits.map((e) => e.name))}. Use a full name.`);
    const text = tokens.slice(k).join(' ').replace(/^[:,\-\s]+/, '').trim();
    const e = hits[0]!;
    if (!text) return fail(`What text should the message to ${e.name} contain? Try: message ${e.name} Please check the build.`);
    return finish([{ type: 'message', employeeId: e.id, name: e.name, text }], `Send ${e.name} a message: "${text}"`);
  }
  return fail(`I could not find who to message in "${rest}". Start with an employee's name.`);
}

export function parseCommand(text: string, c: CommandContext): CommandPlan | CommandError {
  const t = text.replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '').trim();
  if (!t) return fail('Type a command, for example "Hire two QA testers."', DEFAULT_SUGGESTIONS);
  let m: RegExpExecArray | null;
  let r: CommandPlan | CommandError | undefined;
  if ((m = /^(?:please\s+)?(?:hire|recruit|onboard)\s+(.+)$/i.exec(t))) r = hire(m[1]!, c);
  else if ((m = /^(?:please\s+)?(?:create|make|set up|start)\s+(?:an?\s+|the\s+)?(.+?)\s+department$/i.exec(t))) r = createDepartment(m[1]!, c);
  else if ((m = /^(?:please\s+)?assign\s+(?:the\s+)?(.+?)\s+project\s+to\s+(?:the\s+)?(.+?)\s+(?:team|department)$/i.exec(t))) r = assignProject(m[1]!, m[2]!, c);
  else if ((m = /^(?:please\s+)?(?:have|ask|get)\s+(?:the\s+)?(.+?)\s+(review|check|audit)\s+(.+)$/i.exec(t))) r = review(m[1]!, m[2]!, m[3]!, c);
  else if ((m = /^(?:please\s+)?(?:organi[sz]e|schedule|arrange|hold)\s+(?:an?|the)\s+(.+?)\s+meeting(?:\s+with\s+(.+))?$/i.exec(t))) r = meeting(m[1]!, m[2], c);
  else if (/^(?:please\s+)?stop\s+all(?:\s+(?:running\s+)?(?:agents|employees|work))?$/i.test(t)) {
    r = finish([{ type: 'stop_all' }], 'Stop every running agent and clear their queued work.');
  } else if ((m = /^(?:please\s+)?(stop|pause|resume)\s+(.+)$/i.exec(t))) r = control(m[1]!.toLowerCase() as 'stop', m[2]!, c);
  else if ((m = /^(?:please\s+)?(?:message|tell|dm)\s+(.+)$/i.exec(t))) r = message(m[1]!, c);
  if (r) return 'actions' in r && !r.actions.length ? fail('That command would not do anything. Try: "Hire two QA testers."', DEFAULT_SUGGESTIONS) : r;
  const verb = /^(?:please\s+)?(\w+)/i.exec(t)?.[1]?.toLowerCase().replace(/^organise$/, 'organize').replace(/^(pause|resume)$/, 'stop') ?? '';
  const suggestions = SUGGESTIONS[verb] ?? DEFAULT_SUGGESTIONS;
  return fail(`Not understood — try: ${suggestions.map((s) => `"${s}"`).join(', ')}`, suggestions);
}
