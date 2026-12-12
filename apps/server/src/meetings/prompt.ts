import { MEETING_TYPE_LABELS, type MeetingType } from '@simployees/shared';
import type { AppContext } from '../context';
import type { Activation } from '../orchestrator/sessions';
import { senderLabel } from '../messaging/delivery';
import { getEmployee } from '../org/repo';
import { quoteUntrusted } from '../security/untrusted';
import { getMeeting, listTurns, type Meeting, type MeetingTurn } from './repo';
import { isSummaryActivation } from './summary';

export const TRANSCRIPT_TAIL_CHARS = 6000;
const SUMMARY_TRANSCRIPT_CHARS = 12000;
export const CONSENSUS_TOKEN = '[CONSENSUS]';

/** How each kind of meeting asks people to contribute. */
export const FACILITATION: Record<MeetingType, string> = {
  brainstorm: 'Offer new ideas and build on what others said. Go for range; do not shoot ideas down yet.',
  architecture_review: 'Review the design: name its risks, trade-offs and alternatives, and say what you would change.',
  project_planning: 'Break the work into concrete steps with an owner and an order; flag dependencies and risks.',
  technical_debate: 'Argue for one option and challenge the previous speaker with concrete reasons.',
  incident: 'Stick to facts: what happened, the impact, the likely root cause and the next diagnostic or fix step.',
  code_review: 'Point out correctness problems, unclear code and missing tests; be specific about what to change.',
  standup: 'Say what you did, what you will do next and what blocks you. Be brief.',
  executive_strategy: 'Weigh business impact, cost and risk; recommend a direction and say what success looks like.',
  red_team: 'Attack the plan: find failure modes, abuse cases and weak assumptions, and propose mitigations.',
};

const who = (ctx: AppContext, id: string) => (id === 'ceo' ? 'CEO' : id === 'system' ? 'System' : getEmployee(ctx.db, id)?.name ?? id);

/**
 * The newest part of the transcript that fits in `max` characters, cut at a turn. Each turn is a header line Simployees
 * writes (the CEO's says "CEO (verified by Simployees)") and the spoken text quoted with "> ", so a participant cannot write
 * a line that looks like the CEO speaking (SEC-2). A single turn longer than `max` keeps its header and its last lines.
 */
export function transcriptTail(ctx: AppContext, turns: MeetingTurn[], max = TRANSCRIPT_TAIL_CHARS): string {
  const head = (t: MeetingTurn) => `[Round ${t.round}] ${senderLabel(ctx, t.speakerId)}:`;
  const lines = turns.map((t) => `${head(t)}\n${quoteUntrusted(t.text)}`);
  const kept: string[] = [];
  let size = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (size + line.length + 1 > max) {
      if (!kept.length) {
        // the newest turn alone is too long: cut its raw text, THEN quote it, so every kept line starts with "> "
        // (quoting is always the last step; cutting quoted text could leave an unquoted fragment)
        const t = turns[i]!;
        const lead = `${head(t)} (start of this turn cut)`;
        const room = Math.max(0, Math.floor((max - lead.length) / 2)); // quoting can at most double the length
        kept.unshift(`${lead}\n${quoteUntrusted(t.text.slice(t.text.length - room))}`);
      }
      break;
    }
    kept.unshift(line);
    size += line.length + 1;
  }
  if (!kept.length) return '(nothing has been said yet)';
  return (kept.length < lines.length ? '(earlier discussion omitted)\n' : '') + kept.join('\n');
}

function speakerInput(ctx: AppContext, m: Meeting, act: Activation): string {
  const self = getEmployee(ctx.db, act.employeeId);
  const round = Math.min(m.currentRound, m.maxRounds);
  return [
    `--- Meeting: "${m.title}" (${MEETING_TYPE_LABELS[m.type]}) — Round ${round} of ${m.maxRounds} ---`,
    `You are ${self?.name ?? 'a participant'}, taking part in this meeting. The chair is ${who(ctx, m.chairId)}.`,
    `Participants: ${m.participants.map((p) => who(ctx, p)).join(', ')}.`,
    `Objective: ${m.objective}`,
    `How to contribute: ${FACILITATION[m.type]}`,
    'Transcript so far (oldest first):',
    transcriptTail(ctx, listTurns(ctx.db, m.id)),
    '--- Your turn ---',
    'Reply with your contribution as plain text; keep it under 200 words; do not call tools unless needed.',
    round >= 2 ? `If you agree the group has reached a conclusion, end your reply with ${CONSENSUS_TOKEN}.` : '',
  ].filter(Boolean).join('\n');
}

function summaryInput(ctx: AppContext, m: Meeting): string {
  const names = m.participants.map((p) => who(ctx, p));
  return [
    `--- Meeting summary: "${m.title}" (${MEETING_TYPE_LABELS[m.type]}) ---`,
    `You chaired this meeting. Objective: ${m.objective}`,
    `It ended because: ${m.endReason ?? 'it finished'}.`,
    m.endReason?.includes('decision') ? 'The CEO asked for a final decision: state clearly what was decided.' : '',
    `Participants: ${names.join(', ')}.`,
    'Transcript (oldest first):',
    transcriptTail(ctx, listTurns(ctx.db, m.id), SUMMARY_TRANSCRIPT_CHARS),
    '--- Write the minutes ---',
    'Reply with one JSON object only, with exactly these keys:',
    '{"summary": string, "decisions": string[], "disagreements": string[], "actionItems": [{"title": string, "ownerName": string}]}',
    `- ownerName must be one of: ${names.join(', ')}.`,
    '- Record only decisions, open disagreements and action items the transcript supports. Use [] when there are none.',
  ].filter(Boolean).join('\n');
}

/** The input of a meeting activation, built when the turn starts so it carries the transcript as it is then. */
export function meetingTurnInput(ctx: AppContext, act: Activation): string {
  const m = act.refId ? getMeeting(ctx.db, act.refId) : undefined;
  if (!m) return act.input;
  const input = isSummaryActivation(act) ? summaryInput(ctx, m) : speakerInput(ctx, m, act);
  ctx.db.raw.prepare('UPDATE activations SET input = ? WHERE id = ?').run(input, act.id);
  return input;
}
