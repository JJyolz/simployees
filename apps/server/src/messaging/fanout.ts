import type { Employee } from '@simployees/shared';
import { ApiError, invalid, keyReused } from '../api/errors';
import type { AppContext } from '../context';
import { listDepartments, listEmployees } from '../org/repo';
import { getSettings } from '../settings';
import { matchEmployeesByName, parseMentions } from './mentions';
import { findByIdempotencyKey, findChannel, insertChannel, type Attachment, type Message } from './repo';
import type { MessagingService } from './service';

export const DEPARTMENT_FANOUT_CAP = 10;

export interface CeoPost {
  body: string; type: Message['type']; priority?: Message['priority']; channelId?: string; threadId?: string; to?: string[];
  projectId?: string; taskId?: string; attachments?: Attachment[]; idempotencyKey?: string;
}
export interface CeoPostResult { messages: Message[]; threadId: string; channelId: string; warnings: string[] }

/**
 * A CEO message that names people: `@mentions` in the body plus an optional explicit `to` list. One message per
 * person, all in one thread (a new one unless `threadId` is given). A department mention goes to its manager,
 * else to its members (at most DEPARTMENT_FANOUT_CAP, with a warning). Returns undefined when nobody was
 * named and a channel was given (the caller then posts to the channel); throws 400 with the unresolved
 * names when nobody was named and there is nowhere else to post.
 */
export function postFromCeo(ctx: AppContext, messaging: MessagingService, input: CeoPost): CeoPostResult | undefined {
  const employees = listEmployees(ctx.db);
  const departments = listDepartments(ctx.db);
  const mentions = parseMentions(input.body, { employees, departments });
  const warnings = mentions.unresolved.map((t) => {
    const c = mentions.candidates[t];
    if (!c) return `No employee or department matches @${t}.`;
    const ids = mentions.candidateIds[t] ?? [];
    const who = c.map((n, i) => `${n} (${ids[i]})`).join(' or ');
    // two people with one name cannot be told apart by an @mention at all
    return new Set(c.map((n) => n.toLowerCase())).size < c.length
      ? `@${t} could mean ${who}; they have the same name, so rename one, or send to one by its id.`
      : `@${t} could mean ${who}; use the full name.`;
  });

  const recipients = new Map<string, Employee>();
  const byId = new Map(employees.map((e) => [e.id, e]));
  for (const id of mentions.employeeIds) recipients.set(id, byId.get(id)!);
  for (const id of mentions.departmentIds) {
    const dep = departments.find((d) => d.id === id)!;
    const manager = dep.managerId ? byId.get(dep.managerId) : undefined;
    if (manager) { recipients.set(manager.id, manager); continue; }
    const members = employees.filter((e) => e.departmentId === dep.id);
    if (!members.length) warnings.push(`${dep.name} has nobody to message.`);
    if (members.length > DEPARTMENT_FANOUT_CAP) {
      warnings.push(`${dep.name} has ${members.length} members and no manager; the message went to the first ${DEPARTMENT_FANOUT_CAP}.`);
    }
    for (const m of members.slice(0, DEPARTMENT_FANOUT_CAP)) recipients.set(m.id, m);
  }
  for (const t of input.to ?? []) {
    const e = byId.get(t) ?? ((): Employee | undefined => {
      const hits = matchEmployeesByName(employees, t, true);
      if (hits.length > 1) throw invalid(`"${t}" could mean ${hits.map((h) => `${h.name} (${h.id})`).join(' or ')}; use the full name or the id`);
      return hits[0];
    })();
    if (!e) throw invalid(`no employee called "${t}"`);
    recipients.set(e.id, e);
  }

  if (!recipients.size) {
    if (input.channelId) return undefined;
    throw invalid(warnings.length ? `Nobody to send to. ${warnings.join(' ')}` : 'Name who it is for with @Name, or choose a channel');
  }
  const cap = getSettings(ctx.db).maxFanoutRecipients;
  if (recipients.size > cap) {
    throw new ApiError(400, 'limit',
      `This message names ${recipients.size} people and one message may name at most ${cap}. Nothing was sent. `
      + 'Name fewer people, or post it to a channel so everyone in it gets it.');
  }

  const ids = [...recipients.keys()];
  const keyOf = (id: string) => (input.idempotencyKey ? `${input.idempotencyKey}:${id}` : undefined);
  // A retry returns what was already stored; any recipient still missing (an earlier attempt was cut short)
  // is added to the same thread.
  const prior = new Map<string, Message>();
  if (input.idempotencyKey) {
    for (const id of ids) {
      const m = findByIdempotencyKey(ctx.db, 'ceo', keyOf(id)!);
      if (m) prior.set(id, m);
    }
  }
  if ([...prior.values()].some((m) => m.body !== input.body)) throw keyReused();
  const missing = ids.filter((id) => !prior.has(id));
  let threadId = input.threadId ?? [...prior.values()][0]?.threadId;
  let channelId = input.channelId;

  // One transaction: the thread and every message exist together or not at all. Events and activations
  // follow the commit, so a refused recipient (not in the thread or channel, read-only channel) leaves nothing behind.
  const sent = messaging.sendAtomic(() => {
    if (!threadId) {
      channelId ??= ids.length === 1 ? messaging.dmChannel('ceo', ids[0]!).id : groupChannel(ctx, [...recipients.values()]).id;
      threadId = messaging.createThread({ channelId, subject: input.body, projectId: input.projectId, taskId: input.taskId }).id;
    }
    return missing.map((recipientId) => ({
      senderId: 'ceo', recipientId, threadId: threadId!, type: input.type, priority: input.priority, body: input.body,
      projectId: input.projectId, taskId: input.taskId, attachments: input.attachments, idempotencyKey: keyOf(recipientId),
    }));
  });
  const byRecipient = new Map([...prior, ...sent.map((m) => [m.recipientId!, m] as const)]);
  const messages = ids.map((id) => byRecipient.get(id)!);
  return { messages, threadId: threadId!, channelId: messages[0]!.channelId, warnings };
}

/** The group channel of the CEO and these people, created on demand and reused for the same set. */
function groupChannel(ctx: AppContext, people: Employee[]) {
  const ids = people.map((p) => p.id).sort();
  const name = `group:${['ceo', ...ids].join(':')}`;
  const existing = findChannel(ctx.db, 'group', null, name);
  if (existing) return existing;
  return insertChannel(ctx.db, name, 'group', null, ['ceo', ...ids]);
}
