import { Walker, type Routes } from './routes';
import { Container, Graphics, Rectangle, Sprite, Text } from 'pixi.js';
import { WORKING, type Behavior } from './behavior';
import { toScreen } from './iso';
import { mix, type Palette } from './palette';
import type { Character } from './characters';
import type { Spot } from './rooms';
import type { SpriteInfo } from './spriteSync';

const LIVE_S = 2.4; // --m-live
/** Figures are drawn a little larger than true scale so people read at the opening zoom. */
const SCALE = 1.85;
/** Status light radius and badge radius as drawn, and the smallest they may look on screen (px). */
const LIGHT_R = 3.5, LIGHT_MIN_PX = 4;
const BADGE_R = 7.5, BADGE_MIN_PX = 7;
/** Below this zoom the SIM text is hidden; the amber ring stays. */
const SIM_TEXT_ZOOM = 1;
const MARK_Y = -60;

/**
 * One employee in the scene. Drawn once; `tick` only moves and fades existing parts (no allocation).
 * Everything it shows comes from `show(behavior, spot)`, which the scene calls with real activity.
 */
export class EmployeeSprite {
  readonly view = new Container();
  readonly id: string;
  /** What it is doing now; the scene compares before calling `show`. */
  behavior: Behavior | null = null;
  spotKind: string | null = null;
  spot: Spot = { x: 0, y: 0 };

  private body = new Sprite();
  private marker = new Graphics();
  private light = new Graphics();
  private ring = new Graphics();
  private badge = new Container();
  private badgeG = new Graphics();
  private dots: Graphics[] = [];
  private focusRing = new Graphics();
  /** The desk monitor in front of them, lit in the colour of what they are doing. */
  private screen = new Graphics();
  readonly tag = new Container();
  private tagName: Text;
  private tagBg = new Graphics();
  private simRing = new Graphics();
  private simText: Text;
  /** Counter-scale of the status light and badge, so real state stays legible when zoomed out. */
  private lightK = 1;
  private badgeK = 1;
  private zoom = 1;
  private phase: number;
  readonly walker: Walker;
  get location() { return this.walker.location; }

  setCharacter(character: Character) {
    this.character = character;
    this.pose();
  }

  /** Status light and badge drop with the figure when it sits. */
  private lift = 0;
  private working = false;
  private seated = false;
  private emphasis = 0; // 0 none, 1 hover, 2 focus/selected
  private labelsOn = false;

  constructor(info: SpriteInfo, private pal: Palette, private reduced: boolean, private character: Character) {
    this.id = info.id;
    this.walker = new Walker(info.id);
    let h = 0;
    for (const ch of info.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    this.phase = (h % 1000) / 1000 * Math.PI * 2;

    const shadow = new Graphics().ellipse(0, 0, 11, 5.5).fill({ color: 0x000000, alpha: 0.45 });
    this.focusRing.ellipse(0, 0, 17, 8.5).stroke({ color: pal.action, width: 2, alpha: 1 });
    this.focusRing.visible = false;
    this.view.addChild(shadow, this.focusRing);
    const k = 1 / SCALE;
    for (let i = 1; i <= 5; i++) this.screen.ellipse(53 * k, -87 * k, i * 11 * k, i * 6 * k).fill({ color: 0xffffff, alpha: 0.11 });
    this.screen.visible = false;
    this.view.addChild(this.screen);
    this.simRing.ellipse(0, 0, 14, 7).stroke({ color: pal.simulated, width: 1.25, alpha: 0.7 });
    this.simText = new Text({ text: 'SIM', resolution: 3, style: { fontFamily: 'JetBrains Mono Variable, monospace', fontSize: 8, fontWeight: '600', fill: pal.simulated } });
    this.simText.anchor.set(0, 0.5);
    this.simText.position.set(13, 5);
    this.view.addChild(this.simRing, this.simText);

    this.body.anchor.set(0.5, 0.985);
    this.body.texture = character.standing;
    this.body.scale.set(0.16);
    this.view.addChild(this.marker);
    this.view.addChild(this.body);

    this.ring.circle(0, 0, LIGHT_R).fill({ color: 0xffffff });
    this.view.addChild(this.ring, this.light);

    this.badge.addChild(this.badgeG);
    for (let i = 0; i < 3; i++) { const d = new Graphics().circle(0, 0, 1.6).fill(pal.ink); d.position.set(-4 + i * 4, 0); d.visible = false; this.dots.push(d); this.badge.addChild(d); }
    this.view.addChild(this.badge);

    this.tagName = new Text({ text: '', resolution: 3, style: { fontFamily: 'Host Grotesk Variable, system-ui, sans-serif', fontSize: 12, fontWeight: '500', fill: pal.ink } });
    this.tagName.anchor.set(0.5, 0);
    this.tag.addChild(this.tagBg, this.tagName);
    this.tag.position.set(0, 10);
    this.tag.visible = false;
    this.view.addChild(this.tag);

    this.view.eventMode = 'static';
    this.view.cursor = 'pointer';
    this.view.hitArea = new Rectangle(-19, -58, 38, 64);
    this.view.accessible = false;
    this.view.scale.set(SCALE);
    this.setInfo(info);
    this.placeMarks();
  }

  /** Preserve the Studio avatar as a personal colour and shape marker. */
  setInfo(info: SpriteInfo) {
    const pal = this.pal;
    this.marker.clear();
    if (info.shape || info.bodyColor !== undefined) {
      const g = this.marker;
      if (info.shape === 'square') g.rect(-4, -4, 8, 8);
      else if (info.shape === 'hexagon') g.poly([-5, 0, -2.5, -4, 2.5, -4, 5, 0, 2.5, 4, -2.5, 4]);
      else g.circle(0, 0, 4);
      g.fill(info.bodyColor ?? info.tint).stroke({ color: pal.sunken, width: 1 });
      g.position.set(-13, 2);
    }
    this.tagName.text = info.name.length > 22 ? info.name.slice(0, 21) + '…' : info.name;
    const w = this.tagName.width, height = this.tagName.height;
    this.tagBg.clear().roundRect(-w / 2 - 6, -2, w + 12, height + 4, 4).fill({ color: pal.sunken, alpha: 0.88 })
      .roundRect(-w / 2 - 6, -2, w + 12, height + 4, 4).stroke({ color: pal.ink, alpha: 0.12, width: 1 });
    this.simRing.visible = info.simulated;
    this.simText.visible = info.simulated && this.zoom >= SIM_TEXT_ZOOM;
    this.simulated = info.simulated;
  }
  private simulated = false;

  /** The camera zoom changed: keep the status light, badge and SIM text legible. */
  setZoom(zoom: number) {
    this.zoom = zoom;
    this.tag.scale.set(Math.min(1, 1.1 / (SCALE * zoom)));
    this.simText.scale.set(Math.min(1, 1.4 / (SCALE * zoom)));
    this.lightK = Math.max(1, LIGHT_MIN_PX / (LIGHT_R * SCALE * zoom));
    this.badgeK = Math.max(1, BADGE_MIN_PX / (BADGE_R * SCALE * zoom));
    this.light.scale.set(this.lightK);
    this.ring.scale.set(this.lightK);
    this.badge.scale.set(this.badgeK);
    this.simText.visible = this.simulated && zoom >= SIM_TEXT_ZOOM;
    this.placeMarks();
  }

  /** Status light above the head, badge beside it; both drop with a seated figure and grow when counter-scaled. */
  private placeMarks() {
    const y = MARK_Y + this.lift - LIGHT_R * (this.lightK - 1);
    this.light.y = this.ring.y = y;
    this.light.x = this.ring.x = 0;
    this.badge.x = LIGHT_R * this.lightK + BADGE_R * this.badgeK + 1;
    this.badge.y = y;
    // A table occludes a label below someone seated on the far side.
    this.tag.y = this.seated && this.spot.farSide ? y - 9 * this.badgeK - 20 * this.tag.scale.y : 10;
  }

  /** Place without walking (first appearance, or reduced motion). */
  place(s: Spot) {
    this.spot = s;
    this.walker.place(s);
    this.position();
  }

  /** Apply a real behaviour; walks to the new spot only when the spot changed. */
  show(b: Behavior, kind: string, s: Spot, route: Spot[]) {
    const moved = s.x !== this.spot.x || s.y !== this.spot.y;
    this.behavior = b;
    this.spotKind = kind;
    if (moved) {
      this.spot = s;
      if (this.reduced || !route.length) this.place(s);
      else this.walker.start(route);
    }
    this.working = WORKING.has(b.light);
    const away = b.spot === 'away';
    this.view.alpha = away ? 0.4 : 1;
    this.light.clear().circle(0, 0, LIGHT_R).fill(this.pal.light[b.light]).circle(0, 0, LIGHT_R).stroke({ color: this.pal.sunken, width: 1.5, alpha: 0.9 });
    this.light.visible = b.light !== 'idle';
    this.ring.tint = this.pal.light[b.light];
    this.ring.visible = this.working && !this.reduced;
    this.drawBadge(b.badge);
    this.screen.tint = this.pal.light[b.light];
    this.pose();
  }

  setEmphasis(level: 0 | 1 | 2) {
    this.emphasis = level;
    this.refreshTag();
    this.focusRing.visible = level === 2;
    this.position(); // emphasised figures draw above the furniture in front of them
  }
  setLabels(on: boolean) { this.labelsOn = on; this.refreshTag(); }
  private refreshTag() { this.tag.visible = this.emphasis > 0 || this.labelsOn; }

  /** Per frame: t in seconds, dt in seconds. Moves existing parts only. */
  tick(t: number, dt: number, peers: Walker[], floor: Routes) {
    if (this.walker.moving) {
      if (!this.walker.advance(dt, peers, floor)) return;
      this.position();
      if (!this.walker.moving) this.pose();
      else {
        const phase = Math.floor(this.walker.travelled * 2) % 4;
        const direction = this.walker.direction;
        this.body.x = 0;
        this.body.texture = this.character.walking[phase]!;
        this.body.scale.set(direction * 0.24, 0.24);
        this.body.rotation = 0;
        this.screen.visible = false;
        this.body.y = 0;
        this.lift = 0;
        this.placeMarks();
      }
      return;
    }
    if (this.reduced) return;
    const p = t + this.phase;
    const anim = this.behavior?.anim ?? 'none';
    if (this.seated) {
      const frame = anim === 'type' ? (p % 2.4 < 1.8 ? Math.floor(p * 5) % 2 : 0)
        : anim === 'talk' ? (p % 2.8 < 1.25 ? 3 : 0)
        : anim === 'read' || anim === 'wait' ? (p % 5 < 3 ? 2 : 0) : 0;
      this.body.texture = this.spot.farSide
        ? this.character.facing[frame === 3 ? 1 : frame === 2 ? 2 : 0]!
        : this.character.seated[frame]!;
    } else {
      this.body.y = anim === 'talk' ? -Math.abs(Math.sin(p * 5)) : 0;
    }
    this.badge.y = this.light.y + (anim === 'wait' ? Math.sin(p * 4) * 2 * this.badgeK : 0);
    const pulse = anim === 'alert' || anim === 'warn' ? 1 + Math.max(0, Math.sin(p * 5)) * 0.14 : 1;
    this.badge.scale.set(pulse * this.badgeK);
    if (this.dots[0]!.visible) for (let i = 0; i < 3; i++) this.dots[i]!.alpha = 0.35 + 0.65 * Math.max(0, Math.sin(p * 5 - i * 0.9));
    if (this.screen.visible && (anim === 'type' || anim === 'read')) this.screen.alpha = 0.42 + Math.sin(p * (anim === 'type' ? 7 : 2)) * 0.08;
    if (this.ring.visible) {
      const k = ((t + this.phase) % LIVE_S) / LIVE_S;
      const s = 1 + Math.min(1, k / 0.7) * 1.6;
      this.ring.scale.set(s * this.lightK);
      this.ring.alpha = 0.55 * (1 - Math.min(1, k / 0.7));
    }
  }

  private position() {
    const s = toScreen(this.walker.gx, this.walker.gy);
    this.view.position.set(s.sx, s.sy);
    this.view.zIndex = this.walker.gx + this.walker.gy + (this.emphasis > 0 ? 1000 : 0);
  }

  private pose() {
    const sit = !this.walker.moving && (this.spotKind === 'desk' || this.spotKind === 'meeting' || this.spotKind === 'research');
    this.screen.visible = sit && this.spotKind === 'desk' && this.working;
    this.screen.alpha = 0.5;
    this.body.x = sit && this.spotKind === 'desk' ? 6 : 0;
    this.seated = sit;
    this.body.texture = !sit ? this.character.standing : this.spot.farSide ? this.character.facing[0]! : this.character.seated[0]!;
    const facesLeft = sit && this.spot.farSide;
    const scale = facesLeft ? 0.208 : sit ? 0.218 : 0.16;
    this.body.scale.set(facesLeft ? -scale : scale, scale);
    this.body.rotation = 0;
    this.body.y = sit && this.spotKind === 'desk' ? -4 : 0;
    this.lift = sit ? 3 : 0;
    this.placeMarks();
  }

  private drawBadge(badge: string | undefined) {
    const g = this.badgeG.clear();
    for (const d of this.dots) d.visible = false;
    this.badge.visible = !!badge;
    if (!badge) return;
    const p = this.pal;
    if (badge === '…') {
      g.roundRect(-8, -6, 16, 12, 5).fill(mix(p.surface2, p.ink, 0.1)).poly([-3, 5, 1, 5, -4, 9]).fill(mix(p.surface2, p.ink, 0.1));
      for (const d of this.dots) d.visible = true;
      return;
    }
    const col = badge === '!' ? p.light.awaiting_approval : badge === '⚠' ? p.light.blocked : badge === '⏳' ? p.light.rate_limited
      : badge === '✓' ? p.light.completed : badge === '✕' ? p.light.failed : p.light.unknown;
    const ink = p.sunken;
    if (badge === '⚠') {
      g.poly([0, -8, 8.5, 6.5, -8.5, 6.5]).fill(col);
      g.roundRect(-1, -3.5, 2, 5.5, 1).fill(ink).circle(0, 4, 1.1).fill(ink);
      return;
    }
    g.circle(0, 0, 7.5).fill(col).circle(0, 0, 7.5).stroke({ color: ink, width: 1.5, alpha: 0.9 });
    if (badge === '!') g.roundRect(-1, -4.5, 2, 6, 1).fill(ink).circle(0, 3.6, 1.1).fill(ink);
    else if (badge === '✓') g.moveTo(-3.5, 0).lineTo(-1, 2.8).lineTo(3.8, -2.8).stroke({ color: ink, width: 1.8, cap: 'round', join: 'round' });
    else if (badge === '✕') g.moveTo(-3, -3).lineTo(3, 3).moveTo(3, -3).lineTo(-3, 3).stroke({ color: ink, width: 1.8, cap: 'round' });
    else if (badge === '⏳') g.poly([-3, -4.5, 3, -4.5, 0, 0, 3, 4.5, -3, 4.5, 0, 0]).stroke({ color: ink, width: 1.4, join: 'round' });
    else { // '?'
      g.arc(0, -1.6, 2.6, Math.PI * 1.05, Math.PI * 2.35).stroke({ color: ink, width: 1.6, cap: 'round' });
      g.circle(0, 4, 1.1).fill(ink);
    }
  }

  destroy() { this.view.destroy({ children: true }); }
}
