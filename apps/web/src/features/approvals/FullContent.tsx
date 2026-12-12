import { useId, useState } from 'react';
import type { ApprovalView } from '../../lib/types';

/** SEC-1: what the agent actually asked to do, in full. The inbox text is cut at 6000 characters; this is not. */
export function FullContent({ a }: { a: ApprovalView }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (a.kind === 'merge' || a.detail.args === undefined) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className="self-start rounded-sm text-label font-medium text-ink-2 underline underline-offset-4 hover:text-ink">
        {open ? 'Hide full content' : 'View full content'}
      </button>
      {open ? (
        <>
          <pre id={id} className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-line bg-bg-sunken p-2 font-mono text-label text-ink-2">
            {JSON.stringify(a.detail.args, null, 2)}
          </pre>
          {a.detail.masked ? (
            <p className="text-label text-muted">This content was partly masked: secrets were hidden ({a.detail.masked.originalLength} characters before masking).</p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
