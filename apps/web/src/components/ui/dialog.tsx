import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

export function DialogContent({ title, description, children, className, size = 'md' }: {
  title: string; description?: ReactNode; children: ReactNode; className?: string; size?: 'md' | 'lg';
}) {
  return (
    <D.Portal>
      <D.Overlay className="dlg-overlay fixed inset-0 z-40 bg-[rgb(0_0_0/0.62)]" />
      <D.Content
        className={cn(
          'dlg-content fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2',
          size === 'md' ? 'w-[min(520px,calc(100vw-32px))]' : 'max-h-[calc(100vh-64px)] w-[min(820px,calc(100vw-32px))] overflow-y-auto',
          'rounded-lg border border-line-strong bg-surface p-6 shadow-[0_24px_64px_rgb(0_0_0/0.5)]',
          className,
        )}
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <D.Title className="text-h2">{title}</D.Title>
            {description ? <D.Description className="text-small text-muted">{description}</D.Description>
              : <D.Description className="sr-only">{title}</D.Description>}
          </div>
          <D.Close aria-label="Close" className="btn -mr-2 -mt-1 inline-flex size-8 items-center justify-center rounded-sm text-muted hover:bg-surface-2 hover:text-ink">
            <X className="size-4" aria-hidden />
          </D.Close>
        </div>
        {children}
      </D.Content>
    </D.Portal>
  );
}
