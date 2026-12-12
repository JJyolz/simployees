import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';

/** A side sheet on the right edge: same Radix dialog, so focus is trapped and Escape closes it. */
export function SheetContent({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <D.Portal>
      <D.Overlay className="dlg-overlay fixed inset-0 z-40 bg-[rgb(0_0_0/0.5)]" />
      <D.Content className="sheet-content fixed inset-y-0 right-0 z-40 flex w-[min(760px,100vw)] flex-col border-l border-line-strong bg-surface shadow-[-24px_0_64px_rgb(0_0_0/0.45)]">
        <div className="flex items-start justify-between gap-4 border-b border-line px-6 pb-4 pt-5">
          <div className="flex min-w-0 flex-col gap-1">
            <D.Title className="truncate text-h2">{title}</D.Title>
            {description ? <D.Description className="truncate text-small text-muted">{description}</D.Description>
              : <D.Description className="sr-only">{title}</D.Description>}
          </div>
          <D.Close aria-label="Close" className="btn -mr-2 -mt-1 inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-surface-2 hover:text-ink">
            <X className="size-4" aria-hidden />
          </D.Close>
        </div>
        {children}
      </D.Content>
    </D.Portal>
  );
}
