import { useMeetings } from '../features/meetings/useMeetings';
import { OfficeStudio } from './OfficeStudio';
import { readStudio, studioKey, type Studio } from './studio';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useQueries } from '@tanstack/react-query';
import { Maximize2, Minus, Plus, Users } from 'lucide-react';
import type { Activity, TaskStatus } from '@simployees/shared';
import type { Insets } from './camera';
import { api } from '../lib/api';
import { cn } from '../lib/cn';
import { keys, useBootstrap, useEmployees, usePendingApprovals, useTasks } from '../lib/queries';
import { useEvents } from '../lib/store';
import type { SessionView } from '../lib/types';
import { SIMULATED_PROVIDERS } from '../components/SimulatedBadge';
import { Button } from '../components/ui/button';
import { Select } from '../components/ui/field';
import { useInspector } from '../features/inspector/InspectorProvider';
import { buildLayout } from './layout';
import { waitingForYou } from './waiting';
import { effectiveView, useNarrow } from './narrow';
import { OfficeA11yList } from './OfficeA11yList';
import { OfficeScene } from './OfficeScene';
import { avatarLook } from './spriteSync';

type View = 'expanded' | 'compact';
const DONE: readonly TaskStatus[] = ['completed', 'cancelled', 'failed'];
/** Overlays over the canvas per view: the title block on top, the map toolbar at the bottom. */
/** Toolbar: 52 px tall, 24 px (expanded) or 12 px (compact) above the canvas bottom, plus 16 px clear. */
const INSETS: Record<View, Insets> = { expanded: { top: 56, bottom: 76 }, compact: { top: 0, bottom: 80 } };
/** The spoken summary changes at most this often. */
const SUMMARY_MS = 10_000;

/** `text`, but changed at most once per `ms`; the first value is not announced. */
function useThrottled(text: string, ms: number): string {
  const [shown, setShown] = useState(text);
  const last = useRef(0);
  useEffect(() => {
    if (text === shown) return;
    const wait = Math.max(0, last.current + ms - Date.now());
    const t = setTimeout(() => { last.current = Date.now(); setShown(text); }, wait);
    return () => clearTimeout(t);
  }, [text, shown, ms]);
  return shown;
}

/**
 * Headquarters: the live isometric office. Clicking (or Enter on) an employee calls `onSelectEmployee`;
 * without one it opens the agent inspector.
 */
export function Office({ onSelectEmployee }: { onSelectEmployee?: (id: string) => void }) {
  const boot = useBootstrap();
  const employees = useEmployees();
  const tasks = useTasks();
  const meetings = useMeetings();
  const approvals = usePendingApprovals();
  const stale = useEvents((s) => s.stale);
  const [chosen, setView] = useState<View>('expanded');
  const view = effectiveView(chosen, useNarrow());
  const inspector = useInspector();
  const [focusedId, setFocusedId] = useState<string | null>(null);
  /** Working count from the scene, so this page does not re-render on every activity event. */
  const [working, setWorking] = useState<number | null>(0);
  /** After Escape, Tab and Shift+Tab leave the map instead of cycling people. */
  const escaped = useRef(false);
  /** The person opened with Enter; focus returns to them when the dialog gives focus back to the map. */
  const restore = useRef<string | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<OfficeScene | null>(null);
  // Radix gives focus back to a dialog trigger, and the map has none: hand it back to the person opened from the keyboard.
  const returnFocus = () => { if (restore.current) requestAnimationFrame(() => hostRef.current?.focus()); };
  const select = (id: string) => {
    sceneRef.current?.focus(id);
    if (onSelectEmployee) onSelectEmployee(id);
    else inspector.open(id, { onClose: returnFocus });
  };
  const selectRef = useRef(select);
  selectRef.current = select;

  const departments = boot.data?.departments;
  const staff = useMemo(() => (employees.data ?? []).filter((e) => e.status !== 'archived'), [employees.data]);
  const storageKey = studioKey(boot.data);
  const [saved, setSaved] = useState<{ key: string; value: Studio }>();
  const [preview, setPreview] = useState<{ key: string; value: Studio; room?: string }>();
  const activePreview = preview?.key === storageKey ? preview : undefined;
  const persisted = useMemo(() => saved?.key === storageKey ? saved.value : readStudio(storageKey), [storageKey, saved]);
  const studio = activePreview?.value ?? persisted;
  const layout = useMemo(() => buildLayout(departments ?? [], staff, studio), [departments, staff, studio]);
  // Reading order for Tab and the list: wing by wing, desk by desk.
  const people = useMemo(() => {
    const wing = new Map(layout.wings.map((w, i) => [w.id, i]));
    const seatOf = (id: string) => layout.seats[id]!;
    return staff.filter((e) => layout.seats[e.id]).sort((a, b) => {
      const sa = seatOf(a.id), sb = seatOf(b.id);
      return wing.get(sa.wingId)! - wing.get(sb.wingId)! || sa.desk.y - sb.desk.y || sa.desk.x - sb.desk.x;
    });
  }, [staff, layout]);

  const tasksByEmployee = useMemo(() => {
    const m: Record<string, TaskStatus[]> = {};
    for (const t of tasks.data ?? []) if (t.assigneeId && !DONE.includes(t.status)) (m[t.assigneeId] ??= []).push(t.status);
    return m;
  }, [tasks.data]);
  const openTasks = (tasks.data ?? []).filter((t) => !DONE.includes(t.status)).length;
  const pending = waitingForYou(approvals.data, tasks.data);

  // Last known activity per employee from their latest session row; live events override it in the scene.
  const sessions = useQueries({
    queries: people.map((p) => ({ queryKey: keys.sessions(p.id), queryFn: () => api<SessionView[]>('GET', `/api/employees/${p.id}/sessions`) })),
  });
  const baselineKey = JSON.stringify(people.map((p, i) => [p.id, sessions[i]?.data?.[0]?.activity ?? null]));
  const blockedTasks = Object.values(tasksByEmployee).filter((t) => t.includes('blocked')).length;
  const spoken = useThrottled(`${pending} ${pending === 1 ? 'approval' : 'approvals'} waiting for you, ${blockedTasks} ${blockedTasks === 1 ? 'person' : 'people'} with a blocked task`, SUMMARY_MS);

  useEffect(() => {
    const host = hostRef.current!;
    const scene = new OfficeScene({ onSelect: (id) => selectRef.current(id), onWorkingChange: setWorking });
    sceneRef.current = scene;
    scene.setInsets(INSETS.expanded);
    void scene.mount(host);
    // Read-only test hooks: the e2e specs check wing labels clear of the overlays, and the speech bubble.
    const w = window as { __simployeesHq?: unknown };
    w.__simployeesHq = { wingLabels: () => scene.wingLabelBounds(), zoom: () => scene.zoom, speech: () => scene.speechBubble() };
    return () => { scene.destroy(); sceneRef.current = null; delete w.__simployeesHq; };
  }, []);

  useEffect(() => {
    const colors = Object.fromEntries(layout.wings.map((w) => [w.id, w.color]));
    sceneRef.current?.setData(layout, people.map((p) => ({ id: p.id, name: p.name, simulated: SIMULATED_PROVIDERS.includes(p.provider), ...avatarLook(p.avatar) })), colors, studio);
  }, [layout, people, studio]);
  useEffect(() => {
    if (activePreview?.room) sceneRef.current?.jumpTo(activePreview.room);
  }, [activePreview]);
  useEffect(() => {
    const b: Record<string, Activity> = {};
    for (const [id, a] of JSON.parse(baselineKey) as [string, Activity | null][]) if (a) b[id] = a;
    sceneRef.current?.setBaseline(b);
  }, [baselineKey]);
  useEffect(() => {
    sceneRef.current?.setMeetings((meetings.data ?? []).filter(m => m.status === 'running').map(m => m.participants));
  }, [meetings.data]);
  useEffect(() => { sceneRef.current?.setTasks(tasksByEmployee); }, [tasksByEmployee]);
  useEffect(() => { sceneRef.current?.setKpis({ approvals: pending, tasks: openTasks }); }, [pending, openTasks]);
  useEffect(() => {
    sceneRef.current?.setInsets(INSETS[view]);
    sceneRef.current?.fit('opening');
  }, [view]);

  const focus = (id: string | null) => { setFocusedId(id); sceneRef.current?.focus(id); if (id) escaped.current = false; };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const s = sceneRef.current;
    if (!s) return;
    const i = focusedId ? people.findIndex((p) => p.id === focusedId) : -1;
    if (e.key === 'Tab' && people.length) {
      // Tab enters the people from the map; Shift+Tab with nobody in focus, the ends, and Tab after Escape leave the map.
      if (escaped.current || (e.shiftKey && i === -1)) { focus(null); return; }
      const j = e.shiftKey ? i - 1 : i + 1;
      if (j < 0 || j >= people.length) { focus(null); return; }
      e.preventDefault();
      focus(people[j]!.id);
    } else if (e.key === 'Enter' && focusedId) { e.preventDefault(); restore.current = focusedId; select(focusedId); }
    else if (e.key === 'Escape') { if (focusedId) e.preventDefault(); focus(null); escaped.current = true; }
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); s.zoomBy(1.2); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); s.zoomBy(1 / 1.2); }
    else if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      const d = 80;
      s.panBy(e.key === 'ArrowLeft' ? d : e.key === 'ArrowRight' ? -d : 0, e.key === 'ArrowUp' ? d : e.key === 'ArrowDown' ? -d : 0);
    }
  };

  const focused = people.find((p) => p.id === focusedId);
  const expanded = view === 'expanded';
  const summary = `${people.length} ${people.length === 1 ? 'person' : 'people'} · ${working === null ? 'live state unknown' : `${working} working now`} · ${pending} waiting for you`;

  return (
    <div className="relative h-full min-h-[360px] max-[899px]:min-h-[470px] overflow-hidden">
      <div
        ref={hostRef}
        style={{ background: 'radial-gradient(ellipse at 50% 48%, #343047, #171929 62%, #10111a)' }}
        tabIndex={0}
        role="application"
        aria-roledescription="office map"
        aria-label="Headquarters map"
        aria-describedby="hq-keys"
        onKeyDown={onKey}
        onBlur={() => { focus(null); escaped.current = false; }}
        onFocus={() => { const id = restore.current; restore.current = null; if (id && people.some((p) => p.id === id)) focus(id); }}
        className={cn('absolute overflow-hidden outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--action)]',
          expanded ? 'inset-0' : 'bottom-8 left-8 right-[396px] top-[136px] rounded-md border border-line bg-bg-sunken max-[899px]:left-3 max-[899px]:right-3')}
      />
      <p id="hq-keys" className="sr-only">
        Drag to pan, scroll to zoom. Tab moves between employees, Enter opens the one in focus, arrow keys pan, plus and minus zoom.
      </p>
      <p aria-live="polite" data-testid="hq-focused" className="sr-only">{focused ? `${focused.name}, ${focused.departmentName ?? 'Unassigned'}` : ''}</p>
      <p aria-live="polite" className="sr-only">{spoken}</p>

      <header className="pointer-events-none absolute left-6 top-4 flex max-w-[94%] flex-col gap-1 rounded-lg bg-[#111322]/85 px-3 py-2 max-[899px]:left-3 max-[899px]:right-3 max-[899px]:top-3">
        <h1 className="text-h3">Headquarters</h1>
        <p className="text-small text-ink-2">{summary}</p>
      </header>

      <div role="toolbar" aria-label="Map controls" className={cn('absolute flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-2 rounded-md border border-line bg-[rgb(15_15_15/0.86)] p-1.5 backdrop-blur-sm',
        expanded ? 'bottom-4 left-6 max-[899px]:bottom-3 max-[899px]:left-3' : 'bottom-11 left-11 max-[899px]:bottom-5 max-[899px]:left-5')}>
        {boot.data && <OfficeStudio key={storageKey} storageKey={storageKey} people={people} layout={layout} value={persisted}
          preview={(value, room) => setPreview(value ? { key: storageKey, value, room } : undefined)}
          apply={value => setSaved({ key: storageKey, value })} />}
        <label htmlFor="hq-jump" className="sr-only">Go to</label>
        <Select id="hq-jump" className="h-8 w-[200px] text-small max-[899px]:w-[140px]" value=""
          onChange={(e) => {
            const v = e.target.value;
            if (people.some(p => p.id === v)) { focus(v); return; }
            focus(null);
            if (v === 'all') sceneRef.current?.fit();
            else if (v) sceneRef.current?.jumpTo(v);
          }}>
          <option value="">Go to…</option>
          <option value="all">Whole building</option>
          <optgroup label="Employees">
            {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </optgroup>
          <optgroup label="Departments">
            {layout.wings.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
          </optgroup>
          <optgroup label="Shared spaces">
            <option value="ceo_office">Executive suite</option>
            <option value="reception">Reception</option>
            <option value="meeting_room:1">Meeting room 1</option>
            <option value="meeting_room:2">Meeting room 2</option>
            <option value="exec_meeting">Executive meeting room</option>
            <option value="conference_hall">Conference hall</option>
            <option value="knowledge_center">Knowledge center</option>
            <option value="server_room">Server room</option>
          </optgroup>
        </Select>
        <div role="group" aria-label="View" className="flex rounded-sm max-[899px]:hidden border border-line-strong">
          {(['expanded', 'compact'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}
              className={cn('h-8 px-3 text-small font-medium first:rounded-l-sm last:rounded-r-sm', view === v ? 'bg-surface-2 text-ink' : 'text-ink-2 hover:text-ink')}>
              {v === 'expanded' ? 'Expanded' : 'Compact'}
            </button>
          ))}
        </div>
        <Button size="sm" variant="quiet" aria-label="Zoom out" onClick={() => sceneRef.current?.zoomBy(1 / 1.25)}><Minus className="size-4" aria-hidden /></Button>
        <Button size="sm" variant="quiet" aria-label="Zoom in" onClick={() => sceneRef.current?.zoomBy(1.25)}><Plus className="size-4" aria-hidden /></Button>
        <Button size="sm" variant="quiet" aria-label="Show the whole building" onClick={() => { focus(null); sceneRef.current?.fit(); }}><Maximize2 className="size-4" aria-hidden /></Button>
      </div>

      {stale ? (
        <p role="status" className="absolute left-1/2 top-24 -translate-x-1/2 rounded-sm border border-line-strong bg-surface px-3 py-1.5 text-small text-ink-2">
          Reconnecting. Live state is unknown until the connection is back.
        </p>
      ) : null}

      {!employees.isLoading && people.length === 0 ? (
        <div className={cn('absolute flex max-w-[420px] items-start gap-3 rounded-md border border-line bg-surface p-4', expanded ? 'bottom-24 left-8' : 'bottom-28 left-11')}>
          <Users className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
          <p className="text-small text-ink-2">
            No one works here yet. Use <strong className="font-medium text-ink">Hire Agent</strong> at the top; each hire gets a desk in their department’s wing.
          </p>
        </div>
      ) : null}

      {expanded ? (
        <>
          <OfficeA11yList people={people} tasksByEmployee={tasksByEmployee} visible={false} focusedId={focusedId} onOpen={select} />
        </>
      ) : (
        <aside aria-label="People" className="absolute bottom-8 right-8 top-[136px] flex w-[364px] flex-col rounded-md border border-line bg-surface max-[899px]:hidden">
          <h2 className="border-b border-line px-4 py-3 text-h3">People</h2>
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            <OfficeA11yList people={people} tasksByEmployee={tasksByEmployee} visible focusedId={focusedId} onOpen={select} />
          </div>
        </aside>
      )}
    </div>
  );
}
