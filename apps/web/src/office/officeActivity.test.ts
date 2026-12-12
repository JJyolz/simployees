import { describe, expect, it } from 'vitest';
import type { SimployeesEvent } from '@simployees/shared';
import { speech } from './speech';
import { roomSpots, wingRoomH, WING_W } from './rooms';
import { toScreen } from './iso';

const event: SimployeesEvent = {
  id: 'msg', type: 'message.created', employeeId: 'emp_a', seq: 10,
  ts: new Date(1000).toISOString(), payload: { senderId: 'emp_a', preview: 'Ready\n for review' },
};

describe('office speech', () => {
  it('shows only fresh messages and attributes them to the speaker', () => {
    expect(speech(event, 2000)).toEqual({ id: 'emp_a', text: 'Ready for review', until: 7000 });
    expect(speech(event, 7000)).toBeUndefined();
    expect(speech({ ...event, payload: { ...event.payload, senderId: 'ceo' } }, 2000)).toBeUndefined();
    expect(speech({ ...event, type: 'turn.text' }, 2000)).toBeUndefined();
  });

  it('clips meeting previews without splitting a surrogate pair', () => {
    const turn = { ...event, type: 'meeting.turn' as const, payload: { speakerId: 'emp_a', preview: '🚀'.repeat(100) } };
    expect(speech(turn, 1100)?.text).toBe('🚀'.repeat(77) + '…');
  });
});

it('leaves space for idle and working neighbours, including partial rows', () => {
  for (let desks = 1; desks <= 14; desks++) {
    const seats = roomSpots({ type: 'wing', id: 'w', x: 0, y: 0, w: WING_W, h: wingRoomH(desks), label: 'Team', desks });
    for (let i = 0; i < desks; i++) for (let j = i + 1; j < desks; j++) {
      for (const a of [seats.idle[i]!, seats.desk[i]!]) for (const b of [seats.idle[j]!, seats.desk[j]!]) {
        const { sx, sy } = toScreen(a.x - b.x, a.y - b.y);
        expect(Math.abs(sx) >= 58 || Math.abs(sy) >= 95).toBe(true);
      }
    }
  }
});
