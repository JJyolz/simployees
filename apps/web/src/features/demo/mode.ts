import { create } from 'zustand';
import { api } from '../../lib/api';

export type Mode = 'live' | 'demo';

/** Which company the server has open. Set from /api/bootstrap by the shell; read anywhere without a query. */
export const useMode = create<{ mode: Mode; setMode: (m: Mode) => void }>((set) => ({
  mode: 'live',
  setMode: (mode) => set({ mode }),
}));

/** Switches the server to the other company, then reloads so nothing from the old one stays on screen. */
export async function switchMode(mode: Mode): Promise<void> {
  await api('POST', '/api/mode', { mode });
  window.location.assign('/hq');
}
