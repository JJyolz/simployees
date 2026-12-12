import { MeetingSummarySchema, type MeetingSummary } from '@simployees/shared';
import type { JSONSchema } from '../runtime/types';

/** Activation reasons of the two kinds of meeting turn. */
export const TURN_REASON = 'meeting_turn';
export const SUMMARY_REASON = 'meeting_summary';

export const isSummaryActivation = (a: { refType: string | null; reason: string }) =>
  a.refType === 'meeting' && a.reason === SUMMARY_REASON;

/** The same shape as MeetingSummarySchema, as JSON Schema for the provider's structured output (Ollama `format`). */
export const MEETING_SUMMARY_JSON_SCHEMA: JSONSchema = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    decisions: { type: 'array', items: { type: 'string' } },
    disagreements: { type: 'array', items: { type: 'string' } },
    actionItems: {
      type: 'array',
      items: {
        type: 'object',
        properties: { title: { type: 'string' }, ownerName: { type: 'string' } },
        required: ['title', 'ownerName'],
      },
    },
  },
  required: ['summary', 'decisions', 'disagreements', 'actionItems'],
};

/** A stored action item remembers the task it became, so it is converted at most once. */
export type StoredActionItem = MeetingSummary['actionItems'][number] & { taskId?: string };
export type StoredSummary = Omit<MeetingSummary, 'actionItems'> & { actionItems: StoredActionItem[] };

/** Small models sometimes write "[]" or blanks as list entries when there is nothing to list. */
const clean = (xs: string[]) => xs.map((x) => x.trim()).filter((x) => x && x !== '[]' && x !== '-');

/**
 * Reads the chair's reply. Tolerates a ```json fence or text around one JSON object; anything that is not a valid
 * MeetingSummary keeps the raw text as the summary with empty lists, flagged as a parse failure.
 */
export function parseSummary(text: string): { summary: StoredSummary; parseFailed: boolean } {
  const raw = text.trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = MeetingSummarySchema.safeParse(JSON.parse(raw.slice(start, end + 1)));
      if (parsed.success) {
        const d = parsed.data;
        return {
          summary: { summary: d.summary, decisions: clean(d.decisions), disagreements: clean(d.disagreements), actionItems: d.actionItems },
          parseFailed: false,
        };
      }
    } catch {
      // not JSON: fall through to the raw text
    }
  }
  return { summary: { summary: raw, decisions: [], disagreements: [], actionItems: [] }, parseFailed: true };
}
