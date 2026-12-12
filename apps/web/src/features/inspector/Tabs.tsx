import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface TabDef { id: string; label: string }

/** An accessible tablist (arrow keys, Home/End); only the active panel is mounted so each tab loads its data on demand. */
export function Tabs({ tabs, active, onChange, children, label = 'Employee sections' }: {
  tabs: TabDef[]; active: string; onChange: (id: string) => void; children: ReactNode; label?: string;
}) {
  const base = useId();
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const onKey = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === active);
    const next = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    const id = tabs[next]!.id;
    onChange(id);
    refs.current[id]?.focus();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="tablist" aria-label={label} onKeyDown={onKey} className="flex shrink-0 flex-wrap gap-x-0.5 border-b border-line px-4">
        {tabs.map((t) => (
          <button key={t.id} ref={(el) => { refs.current[t.id] = el; }} role="tab" type="button" id={`${base}-t-${t.id}`}
            aria-selected={active === t.id} aria-controls={`${base}-p-${t.id}`} tabIndex={active === t.id ? 0 : -1} onClick={() => onChange(t.id)}
            className={cn('btn relative shrink-0 rounded-t-sm px-2 py-3 text-small font-medium', active === t.id ? 'text-ink' : 'text-muted hover:text-ink-2')}>
            {t.label}
            {active === t.id ? <span aria-hidden className="absolute inset-x-2 bottom-0 h-0.5 bg-action" /> : null}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${base}-p-${active}`} aria-labelledby={`${base}-t-${active}`} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {children}
      </div>
    </div>
  );
}
