import { create } from 'zustand';
import type { Activity, SimployeesEvent, SessionStatus } from '@simployees/shared';

export const EVENT_BUFFER = 2000;

export interface EventsState {
  /** Newest last; at most EVENT_BUFFER. */
  events: SimployeesEvent[];
  activityByEmployee: Record<string, Activity>;
  sessionStatusByEmployee: Record<string, SessionStatus>;
  /** Highest seq seen; the socket resumes from here after a drop. */
  lastSeq: number | null;
  connected: boolean;
  /** The socket dropped after it had been connected: live state is unknown until it reconnects. */
  stale: boolean;
  apply: (e: SimployeesEvent) => void;
  setConnected: (connected: boolean, seq?: number) => void;
}

export const useEvents = create<EventsState>((set) => ({
  events: [],
  activityByEmployee: {},
  sessionStatusByEmployee: {},
  lastSeq: null,
  connected: false,
  stale: false,
  apply: (e) => set((s) => {
    if (s.lastSeq !== null && e.seq <= s.lastSeq) return s; // replayed twice after a reconnect
    const events = s.events.length >= EVENT_BUFFER ? [...s.events.slice(s.events.length - EVENT_BUFFER + 1), e] : [...s.events, e];
    const next: Partial<EventsState> = { events, lastSeq: e.seq };
    const id = e.employeeId;
    if (id && e.type === 'activity.changed' && typeof e.payload.activity === 'string') {
      next.activityByEmployee = { ...s.activityByEmployee, [id]: e.payload.activity as Activity };
    }
    if (id && (e.type === 'session.status' || e.type === 'session.ended') && typeof e.payload.status === 'string') {
      next.sessionStatusByEmployee = { ...s.sessionStatusByEmployee, [id]: e.payload.status as SessionStatus };
    }
    if (id && e.type === 'session.started') {
      next.sessionStatusByEmployee = { ...s.sessionStatusByEmployee, [id]: 'idle' };
    }
    return next;
  }),
  setConnected: (connected, seq) => set((s) => connected
    ? { connected, stale: false, lastSeq: s.lastSeq === null && seq !== undefined ? seq : s.lastSeq }
    // Events may be missed while away, so drop what we knew; the page refetches on reconnect.
    : { connected, stale: s.connected || s.stale, activityByEmployee: {}, sessionStatusByEmployee: {} }),
}));
