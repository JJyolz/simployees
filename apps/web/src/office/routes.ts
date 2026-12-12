import type { Spot } from './rooms';

// Half-tile lanes leave room to pass through the one-tile corridors.
export class Routes {
  private width: number;
  private height: number;
  private blocked: Uint8Array;

  constructor(w: number, h: number) {
    this.width = Math.ceil(w * 2);
    this.height = Math.ceil(h * 2);
    this.blocked = new Uint8Array(this.width * this.height);
  }

  block(x: number, y: number, w: number, h: number) {
    for (let j = Math.max(0, Math.ceil(y * 2)); j <= Math.min(this.height - 1, (y + h) * 2); j++)
      for (let i = Math.max(0, Math.ceil(x * 2)); i <= Math.min(this.width - 1, (x + w) * 2); i++)
        this.blocked[j * this.width + i] = 1;
  }

  furniture(x: number, y: number, width: number) {
    const half = width / 100;
    this.block(x - half, y - 0.7, half * 2, 1.4);
  }

  // Back out of a single-file passage to the nearest free side lane.
  turnout(from: Spot, other: Spot, people: Spot[]): Spot[] {
    const dx = from.x - other.x, dy = from.y - other.y;
    const ax = Math.abs(dx) > Math.abs(dy) ? Math.sign(dx) : 0;
    const ay = ax ? 0 : Math.sign(dy);
    const free = (p: Spot) => {
      const x = Math.round(p.x * 2), y = Math.round(p.y * 2);
      return x > 0 && y > 0 && x < this.width && y < this.height &&
        !this.blocked[y * this.width + x] && people.every(q => Math.hypot(q.x - p.x, q.y - p.y) >= 0.78);
    };
    for (let i = 0; i < Math.max(this.width, this.height); i++) {
      const p = { x: from.x + ax * i / 2, y: from.y + ay * i / 2 };
      if (!free(p)) break;
      for (const sign of [-1, 1]) {
        const offset = (d: number) => ({ x: p.x + ay * d * sign, y: p.y + ax * d * sign });
        if (free(offset(0.5)) && free(offset(1))) return i ? [p, offset(1)] : [offset(1)];
      }
    }
    return [];
  }

  path(from: Spot, to: Spot, people: Spot[] = [], strict = false): Spot[] {
    const w = this.width;
    const cell = (p: Spot) => Math.round(p.y * 2) * w + Math.round(p.x * 2);
    const start = cell(from), end = cell(to);
    if (start < 0 || start >= this.blocked.length || end < 0 || end >= this.blocked.length) return [];
    if (start === end) return [to];
    const prev = new Int32Array(this.blocked.length).fill(-1);
    for (const person of people) {
      const cx = Math.round(person.x * 2), cy = Math.round(person.y * 2);
      for (let x = cx - 2; x <= cx + 2; x++) for (let y = cy - 2; y <= cy + 2; y++) {
        const i = y * w + x;
        if (x > 0 && x < w && i !== end && Math.hypot(x / 2 - person.x, y / 2 - person.y) < 0.86) prev[i] = -2;
      }
    }
    const queue = [start];
    prev[start] = start;
    for (let i = 0; i < queue.length && prev[end] === -1; i++) {
      const at = queue[i]!;
      for (const n of [at - w, at + w, at - 1, at + 1]) {
        if (n % w < 1 || n < w || prev[n] !== -1 || (this.blocked[n] && n !== end)) continue;
        prev[n] = at;
        queue.push(n);
      }
    }
    if (prev[end] === -1) return people.length && !strict ? this.path(from, to) : [];
    // Keep short entry and exit segments when an exact seat lies between grid points.
    const offGrid = (p: Spot) => !Number.isInteger(p.x * 2) || !Number.isInteger(p.y * 2);
    const turns = [to];
    for (let n = end; prev[n] !== start; n = prev[n]!) {
      const p = prev[n]!;
      if ((prev[p] === start && offGrid(from)) || (n === end && offGrid(to)) || n - p !== p - prev[p]!) turns.push({ x: (p % w) / 2, y: Math.floor(p / w) / 2 });
    }
    return turns.reverse();
  }
}

export class Walker {
  constructor(readonly id: string) {}
  direction = 1;
  gx = 0; gy = 0;
  private route: Spot[] = [];
  travelled = 0;
  private waiting = 0;
  private resume?: Spot;
  private pause = 0;
  get location() { return { x: this.gx, y: this.gy }; }
  get moving() { return this.route.length > 0; }

  place(p: Spot) {
    this.gx = p.x;
    this.gy = p.y;
    this.start([]);
  }

  start(route: Spot[]) {
    this.resume = undefined;
    this.pause = 0;
    this.route = route;
    this.waiting = 0;
  }

  advance(dt: number, peers: Walker[], floor: Routes) {
    if (!this.moving) return false;
    if (this.pause > 0) { this.pause -= dt; return false; }
    const target = this.route[0]!;
    const dx = target.x - this.gx, dy = target.y - this.gy;
    const distance = Math.hypot(dx, dy);
    const step = Math.min(distance, dt * 5);
    const k = distance ? step / distance : 1;
    const x = this.gx + dx * k, y = this.gy + dy * k;
    // A crossing clears quickly. In a head-on encounter one walker replans first.
    const conflict = peers.find(other => {
      if (other === this) return false;
      const gap = Math.hypot(x - other.gx, y - other.gy);
      return gap < 0.78 && gap < Math.hypot(this.gx - other.gx, this.gy - other.gy);
    });
    if (conflict) {
      this.waiting += dt;
      if (this.waiting >= (conflict.moving && this.id < conflict.id ? 0.55 : 0.15)) {
        const others = peers.filter(p => p !== this).map(p => p.location);
        const detour = floor.path(this.location, this.route[this.route.length - 1]!, others, true);
        if (detour.length) this.route = detour;
        else if (!this.resume && conflict.moving && this.id > conflict.id) {
          const exit = floor.turnout(this.location, conflict.location, others);
          if (exit.length) {
            this.resume = this.route[this.route.length - 1]!;
            this.route = exit;
          }
        }
        this.waiting = 0;
      }
      return false;
    }
    this.waiting = 0;
    this.travelled += step;
    this.gx = x;
    this.gy = y;
    if (step === distance) this.route.shift();
    if (!this.moving && this.resume) {
      this.route = floor.path(this.location, this.resume);
      this.resume = undefined;
      this.pause = 0.55;
    }
    this.direction = dx < dy ? -1 : 1;
    return true;
  }
}
