import type { SimployeesEvent } from '@simployees/shared';
import { getToken } from './api';
import { useEvents } from './store';

const MIN_DELAY = 500;
const MAX_DELAY = 10_000;

/**
 * Opens /ws and feeds every event into the store. After a drop it reconnects with backoff and
 * asks for everything after the last seq it saw. `onReconnect` runs on every hello, the first one
 * included: the page loads its lists while the socket is still opening, and an event sent in that gap
 * is never replayed (there is no seq to resume from yet), so the lists are read again once connected.
 * Returns a function that closes for good.
 */
export function connectEvents(onEvent?: (e: SimployeesEvent) => void, onReconnect?: () => void): () => void {
  let socket: WebSocket | null = null;
  let delay = MIN_DELAY;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const open = () => {
    const { lastSeq } = useEvents.getState();
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const q = new URLSearchParams({ token: getToken() });
    if (lastSeq !== null) q.set('since', String(lastSeq));
    socket = new WebSocket(`${proto}//${location.host}/ws?${q}`);
    socket.onmessage = (m) => {
      let data: SimployeesEvent | { type: 'hello'; seq: number };
      try {
        data = JSON.parse(String(m.data));
      } catch {
        console.warn('Simployees: ignored a malformed event frame');
        return;
      }
      if ((data as { type: string }).type === 'mode.changed') {
        // the server opened the other company (live or demo): start clean, nothing from the old one may stay on screen
        closed = true;
        window.location.reload();
        return;
      }
      if (data.type === 'hello') {
        delay = MIN_DELAY;
        useEvents.getState().setConnected(true, (data as { seq: number }).seq);
        onReconnect?.();
        return;
      }
      useEvents.getState().apply(data as SimployeesEvent);
      onEvent?.(data as SimployeesEvent);
    };
    socket.onclose = () => {
      useEvents.getState().setConnected(false);
      if (closed) return;
      timer = setTimeout(open, delay);
      delay = Math.min(delay * 2, MAX_DELAY);
    };
  };

  open();
  return () => {
    closed = true;
    clearTimeout(timer);
    // Closing a socket that is still connecting logs a browser warning; close it once it opens.
    if (socket?.readyState === 0) socket.onopen = () => socket?.close();
    else socket?.close();
  };
}
