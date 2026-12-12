import { Routes, type Walker } from './routes';
import type { Studio } from './studio';
import { loadCharacters, type Character } from './characters';
import cycleUrl from './waterfront-cycle.png';
import waterfrontUrl from './waterfront.png';
import { loadFurniture } from './furniture';
import { speech } from './speech';
import { Application, Assets, Container, Graphics, Matrix, Rectangle, RenderLayer, Sprite, Text, Texture, type FederatedPointerEvent } from 'pixi.js';
import type { Activity, TaskStatus } from '@simployees/shared';
import { useEvents } from '../lib/store';
import { behaviorFor, WORKING, type Behavior } from './behavior';
import { centreOn, fitTo, ZOOM_MIN, zoomAt, type Camera, type Insets } from './camera';
import { fitScope, openingView, worldRect } from './framing';
import { EmployeeSprite } from './EmployeeSprite';
import { toScreen } from './iso';
import { meetingSeats, resolveSpot, spotPool, type FloorLayout } from './layout';
import { deptTint, readPalette, type Palette } from './palette';
import { lounge, ROOMS, WING_W, type Painter, type Spot } from './rooms';
import { infoKey, planSprites, type HeadShape, type SpriteInfo } from './spriteSync';

export interface ScenePerson { id: string; name: string; simulated: boolean; bodyColor?: number; shape?: HeadShape }
export interface SceneOptions {
  onSelect(id: string): void;
  /** How many people are working now (null while the live state is unknown); called only when it changes. */
  onWorkingChange?(n: number | null): void;
}

const NO_TASKS: readonly TaskStatus[] = [];
const LABEL_ZOOM = 1.3;
const CAM_S = 0.45;
const WALL_TEXT = new Matrix(0.894, 0.447, 0, 1, 0, 0);
/** Screen angle of the grid's x axis (2:1 iso). */
const EDGE_ANGLE = Math.atan2(1, 2);

/**
 * The isometric HQ. React mounts it and feeds it data; it reads live activity straight from the
 * events store and updates sprites imperatively, so activity changes never re-render React here.
 */
export class OfficeScene {
  private app: Application | null = null;
  private destroyed = false;
  private host: HTMLElement | null = null;
  private pal!: Palette;
  private reduced = false;
  private characters: Character[] = [];
  private chairs = new Map<string, Sprite>();
  private chairArt!: { front: Texture; back: Texture };
  private skies!: { daylight: Texture; sunset: Texture; night: Texture };
  private indicators: Graphics[] = [];
  private studio: Studio = {};
  private routes!: Routes;
  private halos: Sprite[] = [];
  private glow!: Texture;
  private furnish!: Awaited<ReturnType<typeof loadFurniture>>;
  private bubble = new Container();
  private speaker: ReturnType<typeof speech>;
  private world = new Container();
  private floor = new Container();
  private objects = new Container();
  private labels = new Container();
  private nameplates = new RenderLayer();
  private sprites = new Map<string, EmployeeSprite>();
  /** infoKey per sprite, to redraw a sprite whose name, SIM flag or department tint changed. */
  private spriteKeys = new Map<string, string>();
  /** Wheel and button zoom floor: ZOOM_MIN, or lower when that is what the whole building needs. */
  private minZoom = ZOOM_MIN;
  private spriteZoom = 0;
  private list: EmployeeSprite[] = [];
  private walkers: Walker[] = [];
  private wallTexts = new Map<string, Text>();
  private layout: FloorLayout | null = null;
  private layoutKey = '';
  private people: ScenePerson[] = [];
  private baseline: Record<string, Activity> = {};
  private groups: string[][] = [];
  private tasks: Record<string, readonly TaskStatus[]> = {};
  private kpi = { approvals: 0, tasks: 0 };
  private cam: Camera = { x: 0, y: 0, zoom: 1 };
  private camFrom: Camera = { x: 0, y: 0, zoom: 1 };
  private camTo: Camera = { x: 0, y: 0, zoom: 1 };
  private camT = 1;
  private labelsOn = false;
  private t = 0;
  private drag: { x: number; y: number; cx: number; cy: number } | null = null;
  private dragMoved = false;
  private hovered: string | null = null;
  private focused: string | null = null;
  private tracking = false;
  /** The user moved the camera; until then the view keeps fitting the building as the canvas resizes. */
  private userMoved = false;
  private cleanup: (() => void)[] = [];
  /** Edge labels kept within their room's front edge at every zoom. */
  private fitted: EdgeLabel[] = [];
  private pendingShort: string | null = null;
  private pendingEdge = 0;

  constructor(private opts: SceneOptions) {}

  async mount(host: HTMLElement): Promise<void> {
    this.host = host;
    // The accessible employee list can be used while the canvas assets are still loading.
    let pending: ReturnType<typeof speech>;
    this.cleanup.push(useEvents.subscribe((s, prev) => {
      if (s.stale) { this.speaker = undefined; pending = undefined; }
      const latest = s.events.at(-1);
      if (s.connected && latest && s.events !== prev.events) {
        const line = speech(latest, Date.now());
        if (line && !this.app) pending = line;
        else if (line && this.sprites.has(line.id)) this.say(line);
      }
      if (s.activityByEmployee !== prev.activityByEmployee || s.stale !== prev.stale) this.refresh();
    }));
    try {
      await Promise.all([
        document.fonts.load('500 12px "Host Grotesk Variable"'),
        document.fonts.load('600 8px "JetBrains Mono Variable"'),
      ]);
    } catch { /* system fonts are fine */ }
    const [furnish, cast, sunset, cycle] = await Promise.all([
      loadFurniture(), loadCharacters(), Assets.load<Texture>(waterfrontUrl), Assets.load<Texture>(cycleUrl),
    ]);
    this.characters = cast.characters;
    this.chairArt = cast;
    this.furnish = furnish;
    const panorama = (y: number) => new Texture({
      source: cycle.source, frame: new Rectangle(0, y + 1, cycle.width, cycle.height / 2 - 2),
    });
    this.skies = { sunset, daylight: panorama(0), night: panorama(cycle.height / 2) };
    if (this.destroyed) return;
    const app = new Application();
    await app.init({
      resizeTo: host, antialias: false, backgroundAlpha: 0, autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      accessibilityOptions: { activateOnTab: false },
    });
    if (this.destroyed) { app.destroy({ removeView: true }, { children: true }); return; }
    this.app = app;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    const light = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    light.addColorStop(0, '#fffbe3');
    light.addColorStop(0.32, '#ffba5960');
    light.addColorStop(1, '#ffac4100');
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, 128, 128);
    this.glow = Texture.from(canvas);
    this.pal = readPalette();
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.reduced = mq.matches;
    app.canvas.setAttribute('aria-hidden', 'true');
    app.canvas.style.display = 'block';
    host.appendChild(app.canvas);

    this.objects.sortableChildren = true;
    this.world.addChild(this.floor, this.objects, this.labels, this.nameplates);
    app.stage.addChild(this.world, this.bubble);
    this.bubble.eventMode = 'none';
    this.bindPointer(app);
    // Keep render work bounded while local models are using the GPU.
    app.ticker.maxFPS = 30;
    app.ticker.add(this.tick);

    const onVis = () => (document.hidden ? app.ticker.stop() : app.ticker.start());
    document.addEventListener('visibilitychange', onVis);
    const onResize = () => {
      if (!this.layout) return;
      if (!this.userMoved) this.fit('opening', false);
      else this.minZoom = Math.min(ZOOM_MIN, this.fitCam('all').zoom);
    };
    app.renderer.on('resize', onResize);
    // Pixi's resizeTo only watches the window; the host also changes size when the view mode changes.
    const ro = new ResizeObserver(() => app.resize());
    ro.observe(host);
    this.cleanup.push(() => ro.disconnect());
    this.cleanup.push(() => document.removeEventListener('visibilitychange', onVis), () => app.renderer.off('resize', onResize));
    if (this.layout) this.rebuild();
    if (this.focused) this.focus(this.focused);
    if (pending && pending.until > Date.now() && this.sprites.has(pending.id)) this.say(pending);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const f of this.cleanup) f();
    this.cleanup = [];
    if (this.app) {
      this.app.ticker.remove(this.tick);
      this.app.destroy({ removeView: true }, { children: true });
      this.glow.destroy(true);
      this.app = null;
    }
    this.sprites.clear();
    this.list = [];
  }

  // ---- data from React ----

  setData(layout: FloorLayout, people: ScenePerson[], wingColors: Record<string, string | null>, studio: Studio = {}): void {
    this.studio = studio;
    const key = JSON.stringify([layout.rooms, layout.next, wingColors, people, studio]);
    this.people = people;
    this.layout = layout;
    this.wingColors = wingColors;
    if (key === this.layoutKey) return;
    this.layoutKey = key;
    if (this.app) this.rebuild();
  }
  private wingColors: Record<string, string | null> = {};

  setBaseline(b: Record<string, Activity>): void { this.baseline = b; this.refresh(); }
  setMeetings(groups: string[][]): void { this.groups = groups; this.refresh(); }
  setTasks(t: Record<string, readonly TaskStatus[]>): void { this.tasks = t; this.refresh(); }
  /** Overlays over the canvas (title on top, toolbar at the bottom); fitting keeps the building clear of them. */
  setInsets(i: Insets): void { this.insets = i; }
  private insets: Insets = { top: 0, bottom: 0 };
  setKpis(k: { approvals: number; tasks: number }): void { this.kpi = k; this.writeKpis(); }

  // ---- camera and focus, called from React controls ----

  zoomBy(factor: number): void {
    if (!this.app) return;
    const c = { ...this.camTo };
    zoomAt(c, factor, this.app.screen.width / 2, this.app.screen.height / 2, this.minZoom);
    this.moveCam(c, true);
  }
  panBy(dx: number, dy: number): void { this.moveCam({ ...this.camTo, x: this.camTo.x + dx, y: this.camTo.y + dy }, true); }
  /**
   * Frame the building: 'core' (shared floor and the first row of wings, the opening view) or 'all'
   * (as much as the lowest zoom shows).
   */
  fit(scope: 'opening' | 'core' | 'all' = 'all', animate = true): void {
    if (!this.app || !this.layout) return;
    const all = this.fitCam('all');
    this.minZoom = Math.min(ZOOM_MIN, all.zoom);
    const cam = scope === 'all' ? all : scope === 'core' ? this.fitCam('core')
      : openingView(this.layout, this.app.screen.width, this.app.screen.height, this.insets).cam;
    this.moveCam(cam, animate, false);
    this.userMoved = false;
  }
  private fitCam(scope: 'core' | 'all'): Camera {
    return fitScope(this.layout!, scope, this.app!.screen.width, this.app!.screen.height, this.insets);
  }
  /** Test hook: wing labels as drawn (canvas CSS px), for checking nothing is cut or covered. */
  wingLabelBounds(): { text: string; visible: boolean; x: number; y: number; w: number; h: number }[] {
    return this.fitted.filter((e) => e.wing).map((e) => {
      const b = e.t.getBounds();
      return { text: e.t.text, visible: e.t.visible, x: b.x, y: b.y, w: b.width, h: b.height };
    });
  }
  /** Test hook: the speech bubble on show, if any. */
  speechBubble(): { id: string; text: string; visible: boolean } | null {
    return this.speaker ? { id: this.speaker.id, text: this.speaker.text, visible: this.bubble.visible } : null;
  }
  /** Test hook: the camera's resting zoom. */
  get zoom(): number { return this.camTo.zoom; }
  /** Frame the furnished room, excluding adjoining labs. */
  jumpTo(id: string): void {
    if (!this.app || !this.layout) return;
    const r = this.layout.rooms.find((x) => x.id === id);
    if (!r) return;
    this.moveCam(fitTo(worldRect(r.x, r.y, r.w, r.h), this.app.screen.width, this.app.screen.height, 12, 2, this.insets, this.minZoom), true);
  }
  focus(id: string | null): void {
    if (this.focused && this.focused !== id) this.sprites.get(this.focused)?.setEmphasis(this.hovered === this.focused ? 1 : 0);
    this.focused = id;
    this.tracking = false;
    const s = id ? this.sprites.get(id) : null;
    if (!s || !this.app) return;
    s.setEmphasis(2);
    const p = { sx: s.view.x, sy: s.view.y };
    const zoom = Math.max(this.camTo.zoom, 1.35);
    this.moveCam(centreOn(p.sx, p.sy - 40, zoom, this.app.screen.width, this.app.screen.height), true);
    this.tracking = true;
  }

  // ---- internals ----

  private moveCam(c: Camera, animate: boolean, byUser = true): void {
    this.tracking = false;
    this.camTo = c;
    this.userMoved ||= byUser;
    if (!animate || this.reduced) { this.cam = { ...c }; this.camT = 1; this.applyCam(); return; }
    this.camFrom = { ...this.cam };
    this.camT = 0;
  }

  private applyCam(): void {
    this.world.position.set(this.cam.x, this.cam.y);
    this.world.scale.set(this.cam.zoom);
    const z = this.cam.zoom;
    const k = 1 / z;
    const labels = this.labels.children;
    for (let i = 0; i < labels.length; i++) labels[i]!.scale.set(k);
    for (let i = 0; i < this.fitted.length; i++) fitEdgeLabel(this.fitted[i]!, z);
    if (z !== this.spriteZoom) { this.spriteZoom = z; for (let i = 0; i < this.list.length; i++) this.list[i]!.setZoom(z); }
    const on = z >= LABEL_ZOOM;
    if (on !== this.labelsOn) { this.labelsOn = on; for (let i = 0; i < this.list.length; i++) this.list[i]!.setLabels(on); }
  }

  private bindPointer(app: Application): void {
    app.stage.eventMode = 'static';
    app.stage.hitArea = app.screen;
    app.stage.cursor = 'grab';
    app.stage.on('pointerdown', (e: FederatedPointerEvent) => {
      this.drag = { x: e.global.x, y: e.global.y, cx: this.cam.x, cy: this.cam.y };
      this.dragMoved = false;
    });
    app.stage.on('globalpointermove', (e: FederatedPointerEvent) => {
      if (!this.drag) return;
      const dx = e.global.x - this.drag.x, dy = e.global.y - this.drag.y;
      if (!this.dragMoved && Math.hypot(dx, dy) < 4) return;
      this.dragMoved = true;
      app.stage.cursor = 'grabbing';
      this.moveCam({ zoom: this.cam.zoom, x: this.drag.cx + dx, y: this.drag.cy + dy }, false);
    });
    const end = () => { this.drag = null; app.stage.cursor = 'grab'; };
    app.stage.on('pointerup', end);
    app.stage.on('pointerupoutside', end);
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = app.canvas.getBoundingClientRect();
      const c = { ...this.cam };
      zoomAt(c, Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top, this.minZoom);
      this.moveCam(c, false);
    };
    app.canvas.addEventListener('wheel', wheel, { passive: false });
    this.cleanup.push(() => app.canvas.removeEventListener('wheel', wheel));
  }

  private rebuild(): void {
    const app = this.app, l = this.layout;
    if (!app || !l) return;
    const pal = this.pal;
    this.nameplates.detachAll();
    for (const c of this.floor.removeChildren()) c.destroy({ children: true });
    for (const c of this.labels.removeChildren()) c.destroy();
    for (const c of this.objects.removeChildren()) if (!this.list.some((s) => s.view === c)) c.destroy({ children: true });
    this.wallTexts.clear();
    this.chairs.clear();
    this.routes = new Routes(l.bounds.w + 2, l.bounds.h + 2);
    this.halos = [];
    this.indicators = [];
    const night = this.studio.lighting === 'night';
    const day = this.studio.lighting === 'daylight';
    const skyline = night ? this.skies.night : day ? this.skies.daylight : this.skies.sunset;
    this.floor.tint = night ? 0x979ad6 : day ? 0xf0faff : 0xffffff;

    const floorG = new Graphics();
    this.floor.addChild(floorG);
    const labels = new Container();
    const painter: Painter = {
      floor: floorG,
      chair: ({ x, y, farSide }) => {
        const seat = new Sprite(farSide ? this.chairArt.front : this.chairArt.back);
        const at = toScreen(x, y);
        seat.anchor.set(0.5, 0.96);
        seat.scale.set(farSide ? 0.4 : -0.4, 0.4);
        seat.position.set(at.sx, at.sy);
        seat.zIndex = x + y - 0.1;
        this.objects.addChild(seat);
        this.chairs.set(`${x},${y}`, seat);
      },
      block: (x, y, w, h) => this.routes.block(x, y, w, h),
      window: (x, y, length, alongX) => {
        const at = toScreen(x, y, 116);
        const pane = new Sprite(skyline);
        const width = length * 32;
        const dx = width / skyline.width;
        pane.setFromMatrix(new Matrix(dx, alongX ? dx / 2 : -dx / 2, 0, 102 / skyline.height,
          at.sx - (alongX ? 0 : width), at.sy + (alongX ? 0 : width / 2)));
        if (!night) {
          for (let tile = 0; tile + 1 < length; tile += 2) {
            const begin = toScreen(x + (alongX ? tile : 0), y + (alongX ? 0 : tile));
            const dx = alongX ? 53 : -53;
            const reach = day ? 62 : 96;
            floorG.poly([begin.sx, begin.sy, begin.sx + dx, begin.sy + 26,
              begin.sx + dx * 0.35, begin.sy + reach + 26, begin.sx - dx * 0.65, begin.sy + reach])
              .fill({ color: day ? 0xfff9ce : 0xffb65f, alpha: day ? 0.15 : 0.09 });
          }
        }
        this.floor.addChild(pane);
        const frame = new Graphics();
        for (let d = 0; d <= Math.ceil(length / 2); d++) {
          const offset = Math.min(d * 2, length);
          const a = toScreen(x + (alongX ? offset : 0), y + (alongX ? 0 : offset), 116);
          frame.moveTo(a.sx, a.sy).lineTo(a.sx, a.sy + 102);
        }
        frame.stroke({ color: 0x33263b, width: 4 });
        this.floor.addChild(frame);
      },
      prop: (key, x, y, width, flip) => {
        const at = toScreen(x, y);
        floorG.ellipse(at.sx, at.sy, width * 0.46, width * 0.16).fill({ color: 0x32172e, alpha: 0.25 });
        this.routes.furniture(x, y, width);
        const item = this.furnish(this.objects, key, x, y, width, flip);
        if (night && key !== 'lamp') item.tint = 0xc0c6ff;
        if (key === 'rack') {
          const led = new Graphics();
          for (let i = 0; i < 3; i++) led.circle(0, i * width * 0.15, 1.6).fill(0x85ffcf);
          led.position.set(at.sx + (flip ? -1 : 1) * width * 0.27, at.sy - width * 1.23);
          led.zIndex = x + y + 0.01;
          this.objects.addChild(led);
          this.indicators.push(led);
        }
        if (key === 'lamp') {
          const halo = new Sprite(this.glow);
          halo.anchor.set(0.5);
          halo.position.set(at.sx, at.sy - width * 1.67);
          halo.scale.set(night ? 1.55 : 1);
          halo.alpha = day ? 0.15 : night ? 0.65 : 0.35;
          halo.blendMode = 'add';
          halo.zIndex = x + y + 0.01;
          this.objects.addChild(halo);
          this.halos.push(halo);
        }
      },
      piece: (depth) => { const g = new Graphics(); g.zIndex = depth; this.objects.addChild(g); return g; },
      label: (text, gx, gy, kind) => {
        // Upright map labels that keep their screen size at any zoom (counter-scaled in applyCam).
        const t = new Text({ text, resolution: 3, style: {
          fontFamily: 'Host Grotesk Variable, system-ui, sans-serif', fontSize: kind === 'wing' ? 13 : 12, fontWeight: '600',
          fill: 0xffffff, letterSpacing: kind === 'wing' ? -0.2 : 0,
          dropShadow: { color: pal.sunken, alpha: 0.9, blur: 4, distance: 0, angle: 0 },
        } });
        // Runs along the room's front-left edge, inside the clear strip there, sitting on the edge.
        t.anchor.set(0, 1);
        t.rotation = EDGE_ANGLE;
        const p = toScreen(gx, gy);
        t.position.set(p.sx, p.sy);
        const plate = new Graphics();
        plate.position.copyFrom(t.position);
        plate.rotation = t.rotation;
        this.labels.addChild(plate);
        this.labels.addChild(t);
        this.fitted.push(edgeLabel(t, plate, text, this.pendingShort, this.pendingEdge, kind === 'wing'));
      },
      wallText: (key, text, gx, gy, z, size, color) => {
        const t = new Text({ text, resolution: 3, style: { fontFamily: size > 24 ? 'JetBrains Mono Variable, monospace' : 'Host Grotesk Variable, system-ui, sans-serif', fontSize: size, fontWeight: '500', fill: color } });
        const p = toScreen(gx, gy, z);
        t.setFromMatrix(WALL_TEXT);
        t.position.set(p.sx, p.sy); // the text hangs down the wall from height z
        labels.addChild(t);
        this.wallTexts.set(key, t);
      },
    };

    this.drawSlab(floorG, l, pal);
    for (let x = 0; x < l.bounds.w; x += WING_W + 1) {
      const column = l.wings.filter(w => w.x === x);
      let y = l.wings[0]?.y ?? l.bounds.h;
      for (const wing of column) {
        if (wing.y - y >= 8) lounge(painter, pal, x, y + 0.5);
        y = wing.y + wing.h;
      }
      if (l.bounds.h - y >= 7) lounge(painter, pal, x, y + 0.5);
      if (l.bounds.h - y >= 15) {
        for (let i = 0; i < 5; i++) painter.prop('plant', x + 2 + i * 2, y + 10, 83);
        painter.wallText('brand', 'Simployees', x + 2.2, y + 12, 38, 40, 0x763f36);
      }
    }
    const tintOf = new Map(l.wings.map((w) => [w.id, deptTint(pal, this.wingColors[w.id] ?? w.color, w.index)]));
    this.fitted = [];
    for (const r of l.rooms) {
      this.pendingShort = r.type === 'ceo_office' ? 'CEO' : null;
      this.pendingEdge = r.w - 0.8;
      const wingId = r.departmentId !== undefined ? `wing:${r.departmentId ?? 'unassigned'}` : null;
      const tint = (wingId ? tintOf.get(wingId) : undefined) ?? pal.action;
      ROOMS[r.type].draw(r, painter, pal, tint);
      const name = r.label || ROOMS[r.type].label;
      if (r.type !== 'wing') painter.label(name, r.x + 0.5, r.y + r.h - 0.2, 'room');
    }
    for (const w of l.wings) {
      const people = Object.values(l.seats).filter((s) => s.wingId === w.id).length;
      this.pendingShort = w.label;
      this.pendingEdge = w.w - 0.8;
      painter.label(`${w.label} · ${people} ${people === 1 ? 'person' : 'people'}`, w.x + 0.5, w.y + wingHeader(l, w.id) - 0.25, 'wing');
    }
    this.floor.addChild(labels);
    this.syncSprites();
    this.writeKpis();
    if (!this.userMoved) this.fit('opening', false);
    else this.minZoom = Math.min(ZOOM_MIN, this.fitCam('all').zoom);
    this.applyCam(); // size the new labels for the current zoom
  }

  private drawSlab(g: Graphics, l: FloorLayout, pal: Palette): void {
    const w = l.bounds.w + 2;
    const h = l.bounds.h + 2;
    const P = (x: number, y: number, z = 0) => toScreen(x - 1, y - 1, z);
    const a = P(0, 0), b = P(w, 0), c = P(w, h), d = P(0, h);
    // soft ground shadow, then the slab's two visible edges, then its top
    for (let i = 0; i < 5; i++) {
      const k = 1 + i * 0.02;
      const cx = (a.sx + c.sx) / 2, cy = (a.sy + c.sy) / 2 + 30;
      g.ellipse(cx, cy, ((b.sx - d.sx) / 2) * k, ((c.sy - a.sy) / 2) * k).fill({ color: 0x000000, alpha: 0.06 });
    }
    const D = 22;
    g.poly([d.sx, d.sy, c.sx, c.sy, c.sx, c.sy + D, d.sx, d.sy + D]).fill(0xa36346);
    g.poly([c.sx, c.sy, b.sx, b.sy, b.sx, b.sy + D, c.sx, c.sy + D]).fill(0x784035);
    g.poly([a.sx, a.sy, b.sx, b.sy, c.sx, c.sy, d.sx, d.sy]).fill(0xecaf79);
    for (let j = 0; j < h; j++) {
      const start = P(0, j), end = P(w, j);
      g.moveTo(start.sx, start.sy).lineTo(end.sx, end.sy).stroke({ color: 0xb06747, width: 1.6, alpha: 0.5 });
      for (let i = 1 + (j * 3) % 5; i < w; i += 5) {
        const u = P(i, j), v = P(i, Math.min(h, j + 1));
        g.moveTo(u.sx, u.sy).lineTo(v.sx, v.sy).stroke({ color: 0xb06747, width: 1.2, alpha: 0.4 });
      }
    }
    g.moveTo(d.sx, d.sy).lineTo(c.sx, c.sy).lineTo(b.sx, b.sy).stroke({ color: pal.ink, alpha: 0.1, width: 1 });
    g.moveTo(d.sx, d.sy + D).lineTo(c.sx, c.sy + D).lineTo(b.sx, b.sy + D).stroke({ color: pal.action, alpha: 0.18, width: 1 });
  }

  private syncSprites(): void {
    const l = this.layout!;
    const infos: SpriteInfo[] = [];
    for (const p of this.people) {
      const seat = l.seats[p.id];
      if (!seat) continue;
      const wing = l.wings.find((w) => w.id === seat.wingId)!;
      infos.push({ id: p.id, name: p.name, simulated: p.simulated, bodyColor: p.bodyColor, shape: p.shape, tint: deptTint(this.pal, this.wingColors[wing.id] ?? wing.color, wing.index) });
    }
    const characterFor = (id: string) => {
      const look = this.studio.members?.[id]?.character ?? l.seats[id]!.index % this.characters.length;
      return this.characters[look] ?? this.characters[0]!;
    };
    const plan = planSprites(this.spriteKeys, infos);
    for (const id of plan.remove) { this.sprites.get(id)?.destroy(); this.sprites.delete(id); this.spriteKeys.delete(id); }
    for (const info of plan.update) { this.sprites.get(info.id)!.setInfo(info); this.spriteKeys.set(info.id, infoKey(info)); }
    for (const info of plan.add) {
      const id = info.id;
      const s = new EmployeeSprite(info, this.pal, this.reduced, characterFor(id));
      s.view.on('pointertap', () => {
        if (this.dragMoved) return;
        this.opts.onSelect(id);
      });
      s.view.on('pointerover', () => { this.hovered = id; if (this.focused !== id) s.setEmphasis(1); });
      s.view.on('pointerout', () => { this.hovered = null; if (this.focused !== id) s.setEmphasis(0); });
      s.place(l.seats[id]!.idle);
      s.setLabels(this.labelsOn);
      s.setZoom(this.cam.zoom);
      this.sprites.set(id, s);
      this.spriteKeys.set(id, infoKey(info));
    }
    for (const s of this.sprites.values()) {
      s.setCharacter(characterFor(s.id));
      this.objects.addChild(s.view);
      this.nameplates.attach(s.tag);
    }
    this.list = [...this.sprites.values()];
    this.walkers = this.list.map(s => s.walker);
    for (const s of this.list) s.behavior = null; // seats may have moved: re-apply
    this.refresh(true);
    if (this.focused) this.sprites.get(this.focused)?.setEmphasis(2);
  }

  /** Re-derive every sprite's behaviour from the real state. Event-driven, not per frame. */
  private refresh(first = false): void {
    const l = this.layout;
    if (!this.app || !l) return;
    if (!this.list.length) {
      if (this.working !== 0) { this.working = 0; this.opts.onWorkingChange?.(0); }
      this.writeKpis();
      return;
    }
    const { activityByEmployee: live, stale } = useEvents.getState();
    const reserved = !stale && this.groups.length ? meetingSeats(l, this.groups) : new Map<string, Spot>();
    const next: { s: EmployeeSprite; b: Behavior }[] = [];
    for (const s of this.list) {
      const activity = live[s.id] ?? this.baseline[s.id] ?? 'idle';
      const b = behaviorFor(activity, { taskStatuses: this.tasks[s.id] ?? NO_TASKS, stale });
      if (reserved.has(s.id) && (activity === 'idle' || activity === 'completed' || WORKING.has(activity))) {
        b.spot = 'meeting';
        b.anim = activity === 'meeting' || activity === 'communicating' ? 'talk' : 'read';
      }
      if (b.spot === 'meeting' && !reserved.has(s.id) && this.groups.some(group => group.includes(s.id))) {
        b.spot = 'desk'; // overflow participants attend from their workstation
      }
      next.push({ s, b });
    }
    // Shared seats (meeting, research, QA): keep a seat while its holder stays, hand out the rest first-free.
    const taken = new Set<string>();
    const key = (p: Spot) => `${p.x},${p.y}`;
    const pooled = (b: Behavior) => b.spot === 'meeting' || b.spot === 'research' || b.spot === 'qa';
    for (const seat of reserved.values()) taken.add(key(seat));
    for (const { s, b } of next) if (b.spot !== 'meeting' && pooled(b) && s.spotKind === b.spot && s.behavior) taken.add(key(s.spot));
    for (const { s, b } of next) {
      const same = s.behavior && s.behavior.spot === b.spot && s.behavior.anim === b.anim && s.behavior.badge === b.badge && s.behavior.light === b.light;
      if (same && !first && b.spot !== 'meeting') continue;
      let spot: Spot;
      if (b.spot === 'meeting' && reserved.has(s.id)) spot = reserved.get(s.id)!;
      else if (b.spot !== 'meeting' && pooled(b) && s.spotKind === b.spot && s.behavior) spot = s.spot;
      else if (pooled(b)) {
        const pool = spotPool(l, s.id, b.spot) ?? [];
        const free = pool.findIndex((p) => !taken.has(key(p)));
        // every shared seat taken: work from the own desk rather than stack two people on one seat
        spot = free >= 0 ? resolveSpot(l, s.id, b.spot, free) : resolveSpot(l, s.id, 'desk');
        if (free >= 0) taken.add(key(spot));
      } else spot = resolveSpot(l, s.id, b.spot);
      const moved = s.spot.x !== spot.x || s.spot.y !== spot.y;
      if (same && !first && !moved) continue;
      if (first) s.place(spot);
      const route = moved && !first && !this.reduced
        ? this.routes.path(s.location, spot, this.list.filter(p => p !== s).map(p => p.spot))
        : [];
      s.show(b, spot === l.seats[s.id]?.desk ? 'desk' : b.spot, spot, route);
      if (this.tracking && this.focused === s.id && first) this.focus(s.id);
    }
    for (const chair of this.chairs.values()) chair.visible = true;
    for (const s of this.list) {
      const chair = this.chairs.get(key(s.spot));
      if (chair && !s.walker.moving) chair.visible = false;
    }
    const working = stale ? null : next.filter((n) => WORKING.has(n.b.light)).length;
    if (working !== this.working) { this.working = working; this.opts.onWorkingChange?.(working); }
    this.writeKpis();
  }
  private working: number | null | undefined = undefined;

  private writeKpis(): void {
    const set = (k: string, v: string) => { const t = this.wallTexts.get(k); if (t && t.text !== v) t.text = v; };
    set('kpi.working', this.working === null ? '—' : `${this.working ?? 0}/${this.list.length}`);
    set('kpi.approvals', String(this.kpi.approvals));
    set('kpi.tasks', String(this.kpi.tasks));
  }

  private say(line: NonNullable<ReturnType<typeof speech>>) {
    this.speaker = line;
    for (const child of this.bubble.removeChildren()) child.destroy();
    const text = new Text({ text: line.text, resolution: 2, style: {
      fontFamily: 'Host Grotesk Variable, system-ui, sans-serif', fontSize: 13, fontWeight: '600',
      wordWrap: true, wordWrapWidth: 200, breakWords: true, fill: 0x231d32,
    } });
    const w = text.width + 24, h = text.height + 16;
    const bg = new Graphics().roundRect(-w / 2, -h, w, h, 10).fill(0xfffcf3)
      .poly([-6, -1, 6, -1, 0, 7]).fill(0xfffcf3);
    text.position.set(-text.width / 2, -h + 8);
    this.bubble.addChild(bg, text);
  }

  private tick = (ticker: { deltaMS: number }): void => {
    const dt = Math.min(0.1, ticker.deltaMS / 1000);
    this.t += dt;
    if (this.speaker && Date.now() >= this.speaker.until) this.speaker = undefined;
    const speaker = this.speaker && this.sprites.get(this.speaker.id);
    this.bubble.visible = !!speaker;
    if (speaker) {
      const x = speaker.view.x * this.cam.zoom + this.cam.x;
      const clearance = speaker.spot.farSide && !speaker.walker.moving ? 148 : 108;
      const y = (speaker.view.y - clearance) * this.cam.zoom + this.cam.y - 18;
      const half = this.bubble.width / 2;
      this.bubble.visible = x > half && x < this.app!.screen.width - half && y > this.bubble.height && y < this.app!.screen.height;
      this.bubble.position.set(x, y);
    }
    if (this.camT < 1) {
      this.camT = Math.min(1, this.camT + dt / CAM_S);
      const e = 1 - (1 - this.camT) ** 3;
      this.cam.x = this.camFrom.x + (this.camTo.x - this.camFrom.x) * e;
      this.cam.y = this.camFrom.y + (this.camTo.y - this.camFrom.y) * e;
      this.cam.zoom = this.camFrom.zoom + (this.camTo.zoom - this.camFrom.zoom) * e;
      this.applyCam();
    }
    for (const s of this.list) {
      const moving = s.walker.moving;
      s.tick(this.t, dt, this.walkers, this.routes);
      if (moving && !s.walker.moving) {
        const chair = this.chairs.get(`${s.spot.x},${s.spot.y}`);
        if (chair) chair.visible = false;
      }
    }
    if (!this.reduced) {
      for (let i = 0; i < this.indicators.length; i++) {
        this.indicators[i]!.alpha = Math.sin(this.t * (3 + i % 4) + i) > 0.6 ? 0.9 : 0.18;
      }
      for (let i = 0; i < this.halos.length; i++) {
        const base = this.studio.lighting === 'night' ? 0.65 : this.studio.lighting === 'daylight' ? 0.15 : 0.35;
        this.halos[i]!.alpha = base + 0.04 * Math.sin(this.t * 1.4 + i);
      }
    }
    const followed = this.tracking && this.focused && this.sprites.get(this.focused);
    if (followed && this.camT === 1 && this.app) {
      const next = centreOn(followed.view.x, followed.view.y - 40, this.cam.zoom, this.app.screen.width, this.app.screen.height);
      if (next.x !== this.cam.x || next.y !== this.cam.y) {
        this.cam = next;
        this.camTo = { ...next };
        this.world.position.set(next.x, next.y);
      }
    }
  };
}

/** Height of a wing's main room (its labels sit at the room's front edge). */
function wingHeader(l: FloorLayout, wingId: string): number {
  return l.rooms.find((r) => r.id === wingId)?.h ?? 0;
}

/** World pixels along one tile of the grid's x axis (the room's front-left edge). */
const TILE_EDGE = Math.hypot(32, 16);

interface EdgeLabel { t: Text; plate: Graphics; full: string; short: string | null; fullW: number; shortW: number; max: number; wing: boolean }

/** Measure a label's full and short forms at screen size; `edgeTiles` is the room edge it must stay on. */
function edgeLabel(t: Text, plate: Graphics, full: string, short: string | null, edgeTiles: number, wing: boolean): EdgeLabel {
  const fullW = t.width;
  let shortW = fullW;
  if (short) { t.text = short; shortW = t.width; t.text = full; }
  return { t, plate, full, short, fullW, shortW, max: edgeTiles * TILE_EDGE, wing };
}

/**
 * Labels keep a constant screen size, but never run past their room's edge into the next room:
 * zoomed out they drop to the short form (the department name), then shrink to fit; room names then hide.
 */
function fitEdgeLabel(e: EdgeLabel, zoom: number): void {
  const fits = (w: number) => w / zoom <= e.max;
  const useShort = !fits(e.fullW) && e.short !== null;
  const text = useShort ? e.short! : e.full;
  if (e.t.text !== text) e.t.text = text;
  const w = useShort ? e.shortW : e.fullW;
  const scale = Math.min(1 / zoom, e.max / w);
  // a room name shrunk below three quarters of its size is no longer readable: hide it until the user
  // zooms in, and below zoom 0.32 hide every room name. Labels with a short form (department names, the CEO
  // office) always stay: they are how people find their way.
  e.t.visible = e.short !== null || (zoom >= 0.32 && scale * zoom >= 0.75);
  e.t.scale.set(scale);
  e.plate.visible = e.t.visible;
  e.plate.scale.set(scale);
  if (e.plate.label !== text) {
    e.plate.label = text;
    e.plate.clear().roundRect(-6, -e.t.height / scale - 3, w + 12, e.t.height / scale + 6, 5)
      .fill({ color: 0x171827, alpha: e.wing ? 0.96 : 0.83 });
  }
}
