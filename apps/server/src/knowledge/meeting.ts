import type { AppContext } from '../context';
import type { Meeting } from '../meetings/repo';
import { createKnowledge } from './repo';

/** A finished meeting's summary becomes company knowledge everyone can search. Saved once per meeting. */
export function saveMeetingSummary(ctx: AppContext, m: Meeting): void {
  const s = m.summary;
  if (!s) return;
  const ref = `meeting:${m.id}`;
  if (ctx.db.raw.prepare("SELECT 1 FROM knowledge WHERE source_ref = ? AND kind = 'meeting_summary'").get(ref)) return;
  const list = (head: string, xs: string[]) => (xs.length ? `\n\n${head}:\n${xs.map((x) => `- ${x}`).join('\n')}` : '');
  const body = s.summary + list('Decisions', s.decisions) + list('Disagreements', s.disagreements)
    + list('Action items', s.actionItems.map((a) => `${a.title} (${a.ownerName})`));
  createKnowledge(ctx.db, { scope: 'company', kind: 'meeting_summary', title: `Meeting: ${m.title}`, body, sourceRef: ref, createdBy: m.chairId });
}
