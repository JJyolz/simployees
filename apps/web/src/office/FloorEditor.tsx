import { useRef, useState } from 'react';
import { Button } from '../components/ui/button';
import { frames } from './frames';
import atlas from './furniture.png';
import { firstSpace, fits, furnishings, widths, type Extension, type Item } from './studio';

function Thumbnail({ kind, flip }: { kind: Item['key']; flip?: boolean }) {
  const [x, y, w, h] = frames[kind];
  return <svg className="size-full" aria-hidden viewBox={`0 0 ${w} ${h}`} style={{ transform: flip ? 'scaleX(-1)' : undefined }}>
    <svg width={w} height={h} overflow="hidden">
      <image x={-x} y={-y} href={atlas} width="1254" height="1254" />
    </svg>
  </svg>;
}

export function FloorEditor({ items, update }: { items: Extension; update: (items: Extension) => void }) {
  const [index, select] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const drag = useRef<{ x: number; y: number; pointer: number } | undefined>(undefined);
  const current = items[index];
  const move = (i: number, x: number, y: number) => {
    const item = { ...items[i]!, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
    const invalid = !fits(items, item, i);
    setBlocked(invalid);
    if (!invalid) update(items.map((p, j) => j === i ? item : p));
  };
  return <div className="space-y-3">
    <div className="grid grid-cols-3 gap-1 sm:grid-cols-6">
      {Object.entries(furnishings).map(([key, name]) => {
        const kind = key as Item['key'];
        const free = firstSpace(items, kind);
        return <button key={key} aria-label={'Add ' + name} disabled={!free}
          className="flex flex-col items-center gap-1 rounded-sm border border-line p-1 text-small hover:border-action disabled:opacity-40"
          onClick={() => { if (free) { select(items.length); update([...items, free]); setBlocked(false); } }}>
          <span className="size-10"><Thumbnail kind={kind} /></span>+ {name}
        </button>;
      })}
    </div>
    <p className="text-small text-ink-2">Drag furniture or use the arrow keys. The top edge faces the desks.</p>
    <div className="relative aspect-[5/2] rounded-md border border-line-strong bg-[#282637]" style={{
      backgroundImage: 'linear-gradient(#ffffff16 1px,transparent 1px),linear-gradient(90deg,#ffffff16 1px,transparent 1px)',
      backgroundSize: '10% 25%',
    }}>
      {items.map((item, i) => (
        <button key={i} aria-label={furnishings[item.key] + ' ' + (i + 1)} aria-pressed={i === index}
          className="absolute touch-none select-none rounded-md border border-transparent bg-black/15 p-1 hover:cursor-grab active:cursor-grabbing aria-pressed:border-action"
          style={{ left: item.x * 10 + '%', top: item.y * 25 + '%', width: widths[item.key] / 5 + '%', height: '35%', transform: 'translate(-50%, -50%)' }}
          onFocus={() => select(i)}
          onPointerDown={e => {
            select(i);
            e.currentTarget.setPointerCapture(e.pointerId);
            const r = e.currentTarget.parentElement!.getBoundingClientRect();
            drag.current = { x: e.clientX - item.x * r.width / 10, y: e.clientY - item.y * r.height / 4, pointer: e.pointerId };
          }}
          onPointerMove={e => {
            const start = drag.current;
            if (!start || start.pointer !== e.pointerId) return;
            const r = e.currentTarget.parentElement!.getBoundingClientRect();
            move(i, (e.clientX - start.x) * 10 / r.width, (e.clientY - start.y) * 4 / r.height);
          }}
          onLostPointerCapture={() => { drag.current = undefined; setBlocked(false); }}
          onKeyDown={e => {
            const d = { ArrowUp: [0,-1], ArrowDown: [0,1], ArrowLeft: [-1,0], ArrowRight: [1,0] }[e.key];
            if (!d) return;
            e.preventDefault();
            move(i, item.x + d[0]! / 4, item.y + d[1]! / 4);
          }}>
          <Thumbnail kind={item.key} flip={item.flip} />
        </button>
      ))}
    </div>
    <div className="flex items-center gap-2">
      <span role="status" className="mr-auto text-small">{blocked ? 'Leave space around each piece.' : current ? furnishings[current.key] : 'Choose furniture above.'}</span>
      <Button size="sm" disabled={!current} onClick={() => update(items.map((p, i) => i === index ? { ...p, flip: !p.flip } : p))}>Flip</Button>
      <Button size="sm" disabled={!current} onClick={() => { update(items.filter((_, i) => i !== index)); select(0); setBlocked(false); }}>Remove</Button>
    </div>
  </div>;
}
