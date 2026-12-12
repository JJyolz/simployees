import cycle from './waterfront-cycle.png';
import sunset from './waterfront.png';
import { useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { SlidersHorizontal } from 'lucide-react';
import type { Employee } from '@simployees/shared';
import { SheetContent } from '../components/ui/sheet';
import { Button } from '../components/ui/button';
import { Field, Select } from '../components/ui/field';
import { FloorEditor } from './FloorEditor';
import { desks, starter, lighting, type Studio, type Extension } from './studio';
import type { FloorLayout } from './layout';
import first from './team-a.png';
import second from './team-b.png';

interface Props {
  value: Studio;
  people: Employee[];
  layout: FloorLayout;
  storageKey: string;
  preview: (value?: Studio, room?: string) => void;
  apply: (value: Studio) => void;
}

const names = ['Blue hoodie', 'Green sweater', 'Rust sweater', 'Yellow jacket', 'Cream hijab', 'Pink sweater', 'Purple sweater', 'Navy suit'];

export function OfficeStudio({ value, people, layout, storageKey, preview, apply }: Props) {
  const [open, setOpen] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const previewRoom = useRef<string | undefined>(undefined);
  const [draft, setDraft] = useState(value);
  const [person, setPerson] = useState('');
  const [wing, setWing] = useState('');
  const [error, setError] = useState(false);
  const id = layout.seats[person] ? person : people[0]?.id ?? '';
  const room = layout.wings.find(w => w.id === wing) ?? layout.wings[0];
  const member = draft.members?.[id] ?? {};
  const selected = member.character ?? (layout.seats[id]?.index ?? 0) % names.length;
  const extension = room && draft.wings?.[room.id];
  const change = (patch: typeof member) => {
    previewRoom.current = layout.seats[id]?.wingId;
    setDraft({ ...draft, members: { ...draft.members, [id]: { ...member, ...patch } } });
  };
  const expand = (next?: Extension) => {
    if (!room) return;
    previewRoom.current = room.id;
    setDraft({ ...draft, wings: { ...draft.wings, [room.id]: next } });
  };
  const save = () => {
    try { localStorage.setItem(storageKey, JSON.stringify(draft)); }
    catch { setError(true); return; }
    preview();
    setPreviewing(false);
    apply(draft);
    setOpen(false);
  };
  return (
    <Dialog.Root open={open} onOpenChange={v => {
      setOpen(v);
      if (!previewing) { setDraft(value); previewRoom.current = undefined; }
      if (!v) { preview(); setPreviewing(false); }
      setError(false);
    }}>
      {previewing && <span role="status" className="px-1 text-small text-action">Unsaved preview</span>}
      <Dialog.Trigger asChild>
        <Button size="sm" aria-label={previewing ? 'Edit preview' : 'HQ Studio'} title="Customize people, desks and furniture">
          <SlidersHorizontal className="size-4" />{previewing ? 'Edit' : <span className="max-[899px]:hidden">HQ Studio</span>}</Button>
      </Dialog.Trigger>
      {previewing && <>
        <Button size="sm" onClick={() => { preview(); setPreviewing(false); }}>Discard</Button>
        <Button size="sm" variant="primary" onClick={save}>Save changes</Button>
        {error && !open && <p role="alert" className="text-small text-danger">Browser storage unavailable.</p>}
      </>}
      <SheetContent title="HQ Studio" description="Saved locally for this company.">
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-6">
          <fieldset className="flex min-w-0 gap-2">
            <legend className="mb-3 text-h3">Lighting</legend>
            {Object.entries(lighting).map(([key, label]) => (
              <button key={key} aria-pressed={(draft.lighting ?? 'sunset') === key}
                className="flex min-w-0 flex-1 flex-col items-center gap-2 rounded-md border border-line p-2 text-small hover:bg-surface-2 aria-pressed:border-action"
                onClick={() => setDraft({ ...draft, lighting: key as Studio['lighting'] })}>
                <span className="aspect-[3/1] w-full rounded-sm" style={{
                  backgroundImage: 'url(' + (key === 'sunset' ? sunset : cycle) + ')',
                  backgroundSize: '100% auto', backgroundPosition: key === 'night' ? 'bottom' : 'top',
                }} />
                {label}
              </button>
            ))}
          </fieldset>
          {id && <section className="space-y-4 border-t border-line pt-5">
            <h3 className="text-h3">People and workstations</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Employee" id="studio-person"><Select id="studio-person" value={id} onChange={e => setPerson(e.target.value)}>
                {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select></Field>
              <Field label="Desk" id="studio-desk"><Select id="studio-desk" value={member.desk ?? 'auto'} onChange={e => change({ desk: e.target.value as keyof typeof desks })}>
                {Object.entries(desks).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
              </Select></Field>
            </div>
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
              {names.map((name, i) => (
                <button key={name} aria-label={name} title={name} aria-pressed={selected === i} onClick={() => change({ character: i })}
                  className="flex justify-center overflow-hidden rounded-md border border-line bg-bg-sunken py-2 hover:bg-surface-2 aria-pressed:border-action aria-pressed:bg-surface-2">
                  <span className="h-[86px] w-[80px] shrink-0" style={{ backgroundImage: 'url(' + (i % 2 ? second : first) + ')',
                    backgroundSize: '384px 256px', backgroundPosition: '-' + (8 + Math.floor(i / 2) * 96) + 'px 0' }} />
                </button>
              ))}
            </div>
          </section>}
          {room && <section className="space-y-4 border-t border-line pt-5">
            <h3 className="text-h3">Furniture and floor space</h3>
            <Field label="Department" id="studio-wing"><Select id="studio-wing" value={room.id} onChange={e => setWing(e.target.value)}>
              {layout.wings.map(w => <option key={w.id} value={w.id}>{w.label}</option>)}
            </Select></Field>
            <label className="flex items-center gap-2 text-small"><input className="accent-[var(--action)]" type="checkbox" checked={!!extension}
              onChange={e => expand(e.target.checked ? starter : undefined)} /> Add four rows of floor space</label>
            {extension && <FloorEditor key={room.id} items={extension} update={expand} />}
          </section>}
          {error && <p role="alert" className="text-danger">Browser storage is unavailable. Enable it to save changes.</p>}
        </div>
        <footer className="flex flex-wrap justify-between gap-2 border-t border-line p-4">
          <Button size="sm" variant="quiet" onClick={() => setDraft({})}>Reset all</Button>
          <Button size="sm" className="ml-auto" onClick={() => {
            preview(draft, previewRoom.current);
            setPreviewing(true);
            setOpen(false);
          }}>Preview in HQ</Button>
          <Button size="sm" variant="primary" onClick={save}>Save changes</Button>
        </footer>
      </SheetContent>
    </Dialog.Root>
  );
}
