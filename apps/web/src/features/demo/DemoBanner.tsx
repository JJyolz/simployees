import { FlaskConical } from 'lucide-react';
import { useMode } from './mode';

export const DEMO_BANNER_TEXT = 'DEMO COMPANY — simulated activity, no AI is running';

/** Shown on every page while the demo company is open. Nothing on screen is real agent work. */
export function DemoBanner() {
  const mode = useMode((s) => s.mode);
  if (mode !== 'demo') return null;
  return (
    <div role="status" aria-label="Demo company"
      className="flex shrink-0 items-center gap-2.5 border-b border-[var(--simulated)] bg-[rgb(232_176_74/0.14)] px-6 py-2 text-small font-medium text-[var(--simulated)]">
      <FlaskConical aria-hidden className="size-4 shrink-0" />
      <span>{DEMO_BANNER_TEXT}</span>
      <div className="ml-auto flex shrink-0 gap-4 text-label text-ink-2">
        <a className="underline underline-offset-4 max-[999px]:hidden" href="/projects">See work</a>
        <a className="underline underline-offset-4 max-[1199px]:hidden" href="/deliverables">Review results</a>
        <a className="underline underline-offset-4" href="/settings">Return to live setup</a>
      </div>
    </div>
  );
}
