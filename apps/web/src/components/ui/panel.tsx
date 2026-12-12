import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** The one card recipe: surface, one hairline, md radius. Never a panel inside a panel. */
export function Panel({ title, actions, children, className }: { title?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-md border border-line bg-surface', className)}>
      {title ? (
        <header className="flex items-center justify-between gap-4 border-b border-line px-5 py-4">
          <h2 className="text-h3">{title}</h2>
          {actions}
        </header>
      ) : null}
      <div className="p-5">{children}</div>
    </section>
  );
}
