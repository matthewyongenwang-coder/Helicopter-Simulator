import { NAV } from '../data/squads';
import { NAV_TILE_SIZE, navFloor, navSolid, type NavTile } from '../world/navTile';

/** Fetch one tile: straight away (tests) or later, from a worker (the game). */
export type NavRequest = (tx: number, tz: number, done: (tile: NavTile) => void) => void;

/** One search. Once `state` is no longer 'busy', `points` holds x, z of each cell on the way. */
export interface PathJob {
  state: 'busy' | 'done' | 'failed';
  points: number[];
  /** The target could not be reached: the way leads as near to it as there is. */
  partial: boolean;
  cancelled: boolean;
}

const N = NAV.tileCells, NN = N * N, C = NAV.cell;
const SQ2 = Math.SQRT2;
/** Neighbours: the four sides, then the corners. */
const DX = [1, -1, 0, 0, 1, 1, -1, -1], DZ = [0, 0, 1, -1, 1, -1, 1, -1];
/** The search leans toward the target this much: a little less tidy, far fewer cells looked at. */
const LEAN = 1.2;
/** Open ground smaller than this many cells is a closed yard, no use as a target. */
const YARD = 260;

const cellOf = (v: number) => Math.floor(v / C);
const mid = (i: number) => (i + 0.5) * C;
const tileKey = (tx: number, tz: number) => (tx + 33554432) * 67108864 + (tz + 33554432);
const cellKey = tileKey;

interface Held {
  tile: NavTile | null;
  used: number;
}

/**
 * Finds the way for squads on foot: an A* search over a 4 m grid that is fetched
 * tile by tile as the search reaches it. Searches run one at a time and a few
 * hundred cells a frame, so even a walk across the city costs no frame time worth
 * noticing.
 */
export class SquadNav {
  private tiles = new Map<number, Held>();
  private clock = 0;
  private last: NavTile | null = null;
  private queue: Search[] = [];

  constructor(private request: NavRequest) {}

  /** The tile holding a point, or null while it is on its way (asking for it sets that going). */
  tileAt(x: number, z: number): NavTile | null {
    return this.tile(Math.floor(x / NAV_TILE_SIZE), Math.floor(z / NAV_TILE_SIZE));
  }

  tile(tx: number, tz: number): NavTile | null {
    const l = this.last;
    if (l && l.tx === tx && l.tz === tz) return l;
    const key = tileKey(tx, tz);
    let h = this.tiles.get(key);
    if (!h) {
      const held: Held = (h = { tile: null, used: this.clock });
      this.evict();
      this.tiles.set(key, held);
      this.request(tx, tz, (t) => (held.tile = t));
    }
    h.used = this.clock;
    if (h.tile) this.last = h.tile;
    return h.tile;
  }

  private evict(): void {
    if (this.tiles.size < NAV.maxTiles) return;
    let old = NaN, at = Infinity;
    for (const [k, h] of this.tiles) {
      if (h.tile && h.used < at) {
        at = h.used;
        old = k;
      }
    }
    // Everything in use this very frame stays: a long search may hold more than the limit for a while.
    if (at < this.clock) this.tiles.delete(old);
  }

  /** 1 open, 0 closed, −1 not known yet. */
  open(ix: number, iz: number): number {
    const tx = Math.floor(ix / N), tz = Math.floor(iz / N);
    const t = this.tile(tx, tz);
    return t ? t.open[(iz - tz * N) * N + (ix - tx * N)] : -1;
  }

  height(ix: number, iz: number): number {
    const tx = Math.floor(ix / N), tz = Math.floor(iz / N);
    const t = this.tile(tx, tz);
    return t ? t.y[(iz - tz * N) * N + (ix - tx * N)] : 0;
  }

  /**
   * Can someone step from a cell to its neighbour `d`? 1 yes, 0 no, −1 not known yet.
   * Corners need one of the two sides open too, so nobody slips diagonally through a wall.
   */
  step(ix: number, iz: number, d: number): number {
    const jx = ix + DX[d], jz = iz + DZ[d];
    const o = this.open(jx, jz);
    if (o !== 1) return o;
    if (d >= 4) {
      const a = this.open(jx, iz), b = this.open(ix, jz);
      if (a < 0 || b < 0) return -1;
      if (!a && !b) return 0;
    }
    const rise = Math.abs(this.height(jx, jz) - this.height(ix, iz));
    return rise <= NAV.maxSlope * C * (d >= 4 ? SQ2 : 1) ? 1 : 0;
  }

  /** Something solid within `r` of a soldier here (nothing, while the tile is not known). */
  solid(x: number, z: number, y: number, r: number): boolean {
    const t = this.tileAt(x, z);
    return !!t && navSolid(t, x, z, y, r);
  }

  /** The height to stand at, given the ground's: a bridge or pad counts. */
  floor(x: number, z: number, ground: number): number {
    const t = this.tileAt(x, z);
    return t ? navFloor(t, x, z, ground) : ground;
  }

  /** A squad can walk straight from one point to another. */
  clear(ax: number, az: number, bx: number, bz: number): boolean {
    const d = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(d));
    let y = NaN;
    for (let k = 0; k <= n; k++) {
      const x = ax + ((bx - ax) * k) / n, z = az + ((bz - az) * k) / n;
      const ix = cellOf(x), iz = cellOf(z);
      if (this.open(ix, iz) !== 1) return false;
      const h = this.height(ix, iz);
      if (k && Math.abs(h - y) > NAV.maxSlope * C * SQ2) return false;
      y = h;
      if (this.solid(x, z, h, 1)) return false;
    }
    return true;
  }

  /** One soldier can walk a few metres straight from here to there: closer to walls than a whole squad goes. */
  clearStep(ax: number, az: number, bx: number, bz: number, y: number): boolean {
    const d = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(d / 0.5));
    for (let k = 0; k <= n; k++) {
      const x = ax + ((bx - ax) * k) / n, z = az + ((bz - az) * k) / n;
      const h = this.height(cellOf(x), cellOf(z));
      // Water, or a drop off the side of a bridge.
      if (h < NAV.waterLine || Math.abs(h - y) > NAV.maxSlope * C || this.solid(x, z, y, 0.5)) return false;
    }
    return true;
  }

  /** Start looking for a way. The result fills in over the next frames, as `update` is called. */
  find(ax: number, az: number, bx: number, bz: number): PathJob {
    const s = new Search(this, ax, az, bx, bz);
    // Fetch the ground along the straight line at once: most of it will be needed.
    const n = Math.ceil(Math.hypot(bx - ax, bz - az) / (NAV_TILE_SIZE * 0.7));
    for (let k = 0; k <= Math.min(n, 60); k++) this.tileAt(ax + ((bx - ax) * k) / Math.max(1, n), az + ((bz - az) * k) / Math.max(1, n));
    this.queue.push(s);
    return s.job;
  }

  /** Searches still to finish. */
  get pending(): number {
    return this.queue.length;
  }

  /** Once a frame. */
  update(): void {
    this.clock++;
    let budget: number = NAV.stepsPerFrame;
    while (budget > 0 && this.queue.length) {
      const s = this.queue[0];
      if (!s.job.cancelled) budget -= s.run(budget);
      if (s.job.cancelled || s.job.state !== 'busy') this.queue.shift();
      else break;
    }
    // One waiting for ground to arrive lets the next have a turn.
    if (this.queue.length > 1 && budget > 0) this.queue.push(this.queue.shift()!);
  }
}

/** What one search knows about a tile: cost so far, and which neighbour it came from. */
interface Seen {
  tx: number;
  tz: number;
  g: Float32Array;
  from: Int8Array;
  done: Uint8Array;
}

class Search {
  readonly job: PathJob = { state: 'busy', points: [], partial: false, cancelled: false };
  private slots: Seen[] = [];
  private bySlot = new Map<number, number>();
  /** Binary heap: cost estimates, and the nodes they belong to (slot × cells + cell). */
  private hf: number[] = [];
  private hn: number[] = [];
  private stage: 'target' | 'start' | 'search' = 'target';
  private gx = 0;
  private gz = 0;
  private steps = 0;
  private near = -1;
  private nearH = Infinity;

  constructor(private nav: SquadNav, private ax: number, private az: number, private bx: number, private bz: number) {}

  /** Work through up to `budget` cells; returns how many were looked at. */
  run(budget: number): number {
    if (this.stage === 'target') {
      const g = this.settle(this.bx, this.bz, true);
      if (g === undefined) return 1;
      if (!g) return this.fail();
      [this.gx, this.gz] = g;
      this.stage = 'start';
    }
    if (this.stage === 'start') {
      const s = this.settle(this.ax, this.az, false);
      if (s === undefined) return 1;
      if (!s) return this.fail();
      const id = this.node(s[0], s[1]);
      this.slots[Math.floor(id / NN)].g[id % NN] = 0;
      this.push(this.guess(s[0], s[1]), id);
      this.stage = 'search';
    }
    let used = 0;
    while (used < budget) {
      if (!this.hn.length || this.steps >= NAV.maxSteps) {
        // Nowhere left to look: go as near as possible.
        this.job.partial = true;
        if (this.near < 0) return this.fail();
        this.finish(this.near);
        return used + 1;
      }
      const id = this.hn[0], slot = this.slots[Math.floor(id / NN)], k = id % NN;
      if (slot.done[k]) {
        this.pop();
        continue;
      }
      const ix = slot.tx * N + (k % N), iz = slot.tz * N + Math.floor(k / N);
      // Ground on every side must be known before moving on; the cell stays first in line until it is.
      if (!this.known(ix, iz)) return Math.max(1, used);
      this.pop();
      slot.done[k] = 1;
      used++;
      this.steps++;
      if (ix === this.gx && iz === this.gz) {
        this.finish(id);
        return used;
      }
      const h = this.guess(ix, iz);
      if (h < this.nearH) {
        this.nearH = h;
        this.near = id;
      }
      const g = slot.g[k], y = this.nav.height(ix, iz);
      for (let d = 0; d < 8; d++) {
        if (this.nav.step(ix, iz, d) !== 1) continue;
        const jx = ix + DX[d], jz = iz + DZ[d];
        const m = this.node(jx, jz), t = this.slots[Math.floor(m / NN)], q = m % NN;
        if (t.done[q]) continue;
        const run = d >= 4 ? SQ2 : 1;
        // Climbing is slower than walking on the level.
        const cost = g + run + (Math.abs(this.nav.height(jx, jz) - y) / C) * 1.5;
        if (cost >= t.g[q]) continue;
        t.g[q] = cost;
        t.from[q] = d;
        this.push(cost + this.guess(jx, jz) * LEAN, m);
      }
    }
    return used;
  }

  private known(ix: number, iz: number): boolean {
    const a = Math.floor((ix - 1) / N), b = Math.floor((ix + 1) / N), c = Math.floor((iz - 1) / N), d = Math.floor((iz + 1) / N);
    let all = true;
    for (let tz = c; tz <= d; tz++) for (let tx = a; tx <= b; tx++) if (!this.nav.tile(tx, tz)) all = false;
    return all;
  }

  /** The nearest cell to a point that can be stood on: null if there is none, undefined while the ground is on its way. */
  private settle(x: number, z: number, target: boolean): [number, number] | null | undefined {
    const cx = cellOf(x), cz = cellOf(z), R = Math.ceil(NAV.snap / C);
    const yards = new Set<number>();
    for (let r = 0; r <= R; r++) {
      let best: [number, number] | null = null, bd = Infinity;
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx += Math.abs(dz) === r ? 1 : Math.max(1, 2 * r)) {
          const o = this.nav.open(cx + dx, cz + dz);
          if (o < 0) return undefined;
          const d = dx * dx + dz * dz;
          if (!o || d >= bd || yards.has(cellKey(cx + dx, cz + dz))) continue;
          if (target) {
            const shut = this.yard(cx + dx, cz + dz);
            if (shut === undefined) return undefined;
            if (shut) {
              for (const k of shut) yards.add(k);
              continue;
            }
          }
          bd = d;
          best = [cx + dx, cz + dz];
        }
      }
      if (best) return best;
    }
    return null;
  }

  /** The cells of the closed yard this one is in, or null when it is out in the open. */
  private yard(ix: number, iz: number): Set<number> | null | undefined {
    const seen = new Set<number>([cellKey(ix, iz)]), todo = [ix, iz];
    while (todo.length) {
      const z = todo.pop()!, x = todo.pop()!;
      for (let d = 0; d < 8; d++) {
        const s = this.nav.step(x, z, d);
        if (s < 0) return undefined;
        const key = cellKey(x + DX[d], z + DZ[d]);
        if (!s || seen.has(key)) continue;
        seen.add(key);
        if (seen.size > YARD) return null;
        todo.push(x + DX[d], z + DZ[d]);
      }
    }
    return seen;
  }

  /** Cells still to walk, at least. */
  private guess(ix: number, iz: number): number {
    const dx = Math.abs(ix - this.gx), dz = Math.abs(iz - this.gz);
    return dx > dz ? dx + (SQ2 - 1) * dz : dz + (SQ2 - 1) * dx;
  }

  private node(ix: number, iz: number): number {
    const tx = Math.floor(ix / N), tz = Math.floor(iz / N), key = tileKey(tx, tz);
    let s = this.bySlot.get(key);
    if (s === undefined) {
      s = this.slots.length;
      this.slots.push({ tx, tz, g: new Float32Array(NN).fill(Infinity), from: new Int8Array(NN).fill(-1), done: new Uint8Array(NN) });
      this.bySlot.set(key, s);
    }
    return s * NN + (iz - tz * N) * N + (ix - tx * N);
  }

  private fail(): number {
    this.job.state = 'failed';
    return 1;
  }

  private finish(id: number): void {
    const out: number[] = [];
    let slot = this.slots[Math.floor(id / NN)], k = id % NN;
    let ix = slot.tx * N + (k % N), iz = slot.tz * N + Math.floor(k / N);
    for (;;) {
      out.push(mid(iz), mid(ix));
      const d = slot.from[k];
      if (d < 0) break;
      ix -= DX[d];
      iz -= DZ[d];
      const m = this.node(ix, iz);
      slot = this.slots[Math.floor(m / NN)];
      k = m % NN;
    }
    this.job.points = out.reverse();
    this.job.state = 'done';
  }

  private push(f: number, id: number): void {
    const F = this.hf, I = this.hn;
    let i = F.length;
    F.push(f);
    I.push(id);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (F[p] <= f) break;
      F[i] = F[p];
      I[i] = I[p];
      i = p;
    }
    F[i] = f;
    I[i] = id;
  }

  private pop(): void {
    const F = this.hf, I = this.hn;
    const f = F.pop()!, id = I.pop()!, n = F.length;
    if (!n) return;
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) break;
      if (c + 1 < n && F[c + 1] < F[c]) c++;
      if (F[c] >= f) break;
      F[i] = F[c];
      I[i] = I[c];
      i = c;
    }
    F[i] = f;
    I[i] = id;
  }
}
