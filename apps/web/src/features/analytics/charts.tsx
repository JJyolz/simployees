import { useState } from 'react';
import { cn } from '../../lib/cn';

export interface Bar { label: string; value: number; tip: string }

/** Estimated usage is drawn hatched, so measured and estimated differ by texture as well as colour. */
export const HATCH = 'repeating-linear-gradient(135deg, var(--viz-estimated) 0 3px, rgb(217 130 43 / 0.35) 3px 6px)';

const ticks = (max: number) => [max, Math.round(max / 2), 0];

/**
 * A single-series column chart built from plain elements (no chart library: three small charts do not justify
 * the weight). One colour, a baseline, three recessive grid lines and a text read-out for the hovered or focused bar.
 */
export function ColumnChart({ bars, label, color, labelEvery = 1 }: { bars: Bar[]; label: string; color: string; labelEvery?: number }) {
  const [active, setActive] = useState<Bar | null>(null);
  const max = Math.max(1, ...bars.map((b) => b.value));
  return (
    <figure aria-label={label} className="flex flex-col gap-3">
      <div className="grid grid-cols-[32px_1fr] gap-2">
        <div aria-hidden className="flex h-40 flex-col justify-between text-right font-mono text-label text-muted">
          {ticks(max).map((t, i) => <span key={i}>{t}</span>)}
        </div>
        <div className="relative h-40 border-b border-line-strong">
          <div aria-hidden className="absolute inset-x-0 top-1/2 border-t border-line" />
          <div aria-hidden className="absolute inset-x-0 top-0 border-t border-line" />
          <ul className="absolute inset-0 flex items-end gap-[2px]">
            {bars.map((b) => (
              <li key={b.label} className="flex h-full min-w-0 flex-1 items-end">
                <button type="button" aria-label={b.tip} onMouseEnter={() => setActive(b)} onMouseLeave={() => setActive(null)} onFocus={() => setActive(b)} onBlur={() => setActive(null)}
                  className="group flex h-full w-full items-end focus-visible:outline-none">
                  <span className="block w-full rounded-t-[4px] group-hover:opacity-80 group-focus-visible:ring-2 group-focus-visible:ring-action"
                    style={{ height: `${(b.value / max) * 100}%`, minHeight: b.value ? 2 : 0, background: color }} />
                </button>
              </li>
            ))}
          </ul>
        </div>
        <span />
        <ol aria-hidden className="flex gap-[2px] text-label text-muted">
          {bars.map((b, i) => <li key={b.label} className="min-w-0 flex-1 truncate text-center">{i % labelEvery === 0 ? b.label : ''}</li>)}
        </ol>
      </div>
      <figcaption className="min-h-5 text-small text-ink-2" aria-live="off">{active ? active.tip : 'Hover or focus a bar for its value.'}</figcaption>
    </figure>
  );
}

export function Swatch({ kind }: { kind: 'measured' | 'estimated' }) {
  return (
    <span aria-hidden className={cn('inline-block size-3 rounded-[2px]')}
      style={{ background: kind === 'measured' ? 'var(--viz-measured)' : HATCH }} />
  );
}
