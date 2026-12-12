import type { SimployeesEvent } from '@simployees/shared';

/** Only new speech by an employee. Never attribute a CEO request to its recipient. */
export function speech(e: SimployeesEvent, now: number) {
  const { senderId, speakerId, preview } = e.payload;
  const id = e.type === 'message.created' ? senderId : e.type === 'meeting.turn' ? speakerId : null;
  if (!e.employeeId || id !== e.employeeId || typeof preview !== 'string') return;
  const age = now - Date.parse(e.ts);
  if (!(age >= 0 && age < 6000)) return;
  const text = preview.replace(/\s+/g, ' ').trim();
  if (!text) return;
  const chars = Array.from(text);
  return { id: e.employeeId, text: chars.length > 78 ? chars.slice(0, 77).join('') + '…' : text, until: now + 6000 - age };
}
