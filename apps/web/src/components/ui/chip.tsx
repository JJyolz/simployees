import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** neutral/good/bad for outcomes; live/waiting/working borrow the activity colours for things in progress. */
export type ChipTone = 'neutral' | 'good' | 'bad' | 'live' | 'waiting' | 'working';

export function Chip({ children, className, tone = 'neutral' }: { children: ReactNode; className?: string; tone?: ChipTone }) {
  return (
    <span className={cn(
      'inline-flex h-6 items-center gap-1.5 rounded-sm border px-2 text-label font-medium',
      tone === 'neutral' && 'border-line-strong text-ink-2',
      tone === 'good' && 'border-[rgb(155_231_161/0.35)] bg-[rgb(155_231_161/0.08)] text-[var(--act-completed)]',
      tone === 'bad' && 'border-[rgb(242_109_109/0.35)] bg-danger-soft text-danger',
      tone === 'live' && 'border-[var(--act-meeting)] text-[var(--act-meeting)]',
      tone === 'waiting' && 'border-[var(--act-awaiting-approval)] text-[var(--act-awaiting-approval)]',
      tone === 'working' && 'border-[var(--act-thinking)] text-[var(--act-thinking)]',
      className,
    )}>{children}</span>
  );
}
