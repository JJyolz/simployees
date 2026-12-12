import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export function EmptyState({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-4 rounded-md border border-dashed border-line-strong px-8 py-12">
      <span className="flex size-10 items-center justify-center rounded-md border border-line bg-surface text-ink-2">
        <Icon className="size-5" aria-hidden />
      </span>
      <div className="flex max-w-[56ch] flex-col gap-2">
        <h2 className="text-h3">{title}</h2>
        {children ? <div className="text-read leading-relaxed text-ink-2">{children}</div> : null}
      </div>
      {action}
    </div>
  );
}
