import { create } from 'zustand';
import { CircleAlert, CircleCheck } from 'lucide-react';

interface Toast { id: number; tone: 'ok' | 'error'; title: string; detail?: string }
interface ToastState { toasts: Toast[]; push: (t: Omit<Toast, 'id'>) => void; dismiss: (id: number) => void }

let next = 1;
export const useToasts = create<ToastState>((set) => ({
  toasts: [],
  push: (t) => {
    const id = next++;
    set((s) => ({ toasts: [...s.toasts.slice(-2), { ...t, id }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })), 5000);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
}));

export const toast = (t: Omit<Toast, 'id'>) => useToasts.getState().push(t);

export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed bottom-4 left-1/2 z-50 flex w-[min(360px,calc(100vw-2rem))] -translate-x-1/2 flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} className="toast pointer-events-auto flex gap-3 rounded-md border border-line-strong bg-surface p-4 shadow-[0_16px_40px_rgb(0_0_0/0.45)]">
          {t.tone === 'ok'
            ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-[var(--act-completed)]" aria-hidden />
            : <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />}
          <div className="flex flex-col gap-0.5">
            <p className="text-small font-medium text-ink">{t.title}</p>
            {t.detail ? <p className="text-small text-ink-2">{t.detail}</p> : null}
          </div>
        </div>
      ))}
    </div>
  );
}
