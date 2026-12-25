/**
 * Holes in the ground. Every blast leaves a crater (a bowl with a raised rim of
 * thrown-out earth) and every round that hits the ground a small dent; they add
 * up, so a stretch that keeps being shot sinks. A pure data structure: the game
 * owns one, physics reads `delta`, and the renderer hands the craters touching a
 * patch of ground to a worker that meshes that patch finely (see DeformTiles).
 */

/** Numbers per crater when packed for a worker: x, z, radius, depth, scorch. */
export const CRATER_STRIDE = 5;
/** Side of a deformation tile, m. Craters are meshed per tile at fine resolution. */
export const TILE = 32;
/** Rim height as a share of depth, and how far out the thrown earth reaches (× radius). */
const RIM = 0.22;
const REACH = 1.7;
/** Grid cell for lookups, m. */
const CELL = 16;
/** Deepest the ground can be dug at one point, m. */
const MAX_DIG = 18;
/** How ragged a crater's outline is, as a share of its radius. */
const RAGGED = 0.13;

export interface Crater {
  x: number;
  z: number;
  r: number;
  depth: number;
  /** 0–1: how blackened the ground is (blasts scorch, bullets only stir it). */
  scorch: number;
  /** When it was dug (the field's clock, s). */
  born?: number;
}

/** Height change at distance `d` from a crater's centre (negative is lower). */
export function craterProfile(c: Crater, d: number): number {
  const u = d / c.r;
  if (u >= REACH) return 0;
  const rim = c.depth * RIM;
  if (u < 1) {
    const b = 1 - u * u;
    return -c.depth * b * b * (1 + 0.6 * u * u) + rim * u * u * u * u;
  }
  const t = (u - 1) / (REACH - 1);
  return rim * (1 - t * t * (3 - 2 * t));
}

/**
 * How far out a point really is once the outline's lobes are counted: a crater is never a
 * perfect circle. The lobes follow from its size alone, so every player digs the same hole.
 */
function ragged(r: number, depth: number, dx: number, dz: number, d: number): number {
  if (r < 1 || d < 1e-3) return d;
  const a = Math.atan2(dz, dx), p = r * 37.1 + depth * 91.7;
  return d / (1 + RAGGED * (0.55 * Math.sin(3 * a + p) + 0.3 * Math.sin(5 * a - p * 1.7) + 0.15 * Math.sin(11 * a + p * 2.3)));
}

/** Sum of the craters in a packed list at a point: height change and scorch. */
export function packedDelta(list: Float32Array, x: number, z: number, out: { dy: number; scorch: number }): void {
  let dy = 0, sc = 0;
  for (let i = 0; i < list.length; i += CRATER_STRIDE) {
    const dx = x - list[i], dz = z - list[i + 1], r = list[i + 2];
    const dd = dx * dx + dz * dz;
    const reach = r * REACH * 1.25;
    if (dd >= reach * reach) continue;
    const d = ragged(r, list[i + 3], dx, dz, Math.sqrt(dd));
    dy += craterProfile({ x: 0, z: 0, r, depth: list[i + 3], scorch: 0 }, d);
    const s = list[i + 4] * (1 - Math.min(1, d / (r * REACH * 1.25)));
    sc = Math.max(sc, s);
  }
  out.dy = Math.max(-MAX_DIG, dy);
  out.scorch = sc;
}

const tileKey = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);

export class CraterField {
  readonly craters: Crater[] = [];
  private grid = new Map<number, Crater[]>();
  /** Tiles whose craters changed since the renderer last asked. */
  private dirty = new Set<number>();
  /** Bumped on every change, for anything caching heights. */
  version = 0;
  /** Most craters kept; the oldest go first (their tiles are rebuilt without them). */
  limit = 6000;

  /** Seconds on the field's clock (advanced by `tick`), for crater ages. */
  clock = 0;

  /** Dig a crater. Returns it. */
  add(x: number, z: number, r: number, depth: number, scorch: number): Crater {
    const c: Crater = { x, z, r, depth, scorch, born: this.clock };
    this.craters.push(c);
    this.index(c, true);
    if (this.craters.length > this.limit) this.index(this.craters.shift()!, false);
    this.version++;
    return c;
  }

  /**
   * A blast's crater. One landing in a hole already there digs on from its floor, and
   * breaks the sides back as it goes, so the pit widens as it deepens.
   */
  blast(x: number, z: number, r: number, depth: number, scorch: number): Crater {
    const hole = Math.max(0, (this.deep?.(x, z) ?? 0) - this.delta(x, z));
    return this.add(x, z, r * (1 + Math.min(1.1, (0.32 * hole) / depth)), depth * (1 + Math.min(0.35, 0.1 * hole)), scorch);
  }

  /**
   * A round into the ground: deepen a dent already there or start one. Dents are
   * shallow, so it takes a long burst on one spot to dig a pit.
   */
  dent(x: number, z: number, r = 0.32, depth = 0.035): void {
    for (const c of this.near(x, z)) {
      if (c.r < 0.6 && Math.hypot(c.x - x, c.z - z) < c.r * 0.6) {
        c.depth = Math.min(0.6, c.depth + depth * 0.7);
        c.r = Math.min(0.55, c.r + 0.01);
        this.touch(c);
        this.version++;
        return;
      }
    }
    this.add(x, z, r, depth, 0.15);
  }

  /** Ground moved by something far bigger than a crater here (a nuclear burst): added to everything else. */
  deep: ((x: number, z: number) => number) | null = null;

  /** Height change at a point (negative is lower). */
  delta(x: number, z: number): number {
    const big = this.deep ? this.deep(x, z) : 0;
    const list = this.grid.get(tileKey(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!list) return big;
    let dy = 0;
    for (const c of list) {
      const d = ragged(c.r, c.depth, x - c.x, z - c.z, Math.hypot(x - c.x, z - c.z));
      if (d < c.r * REACH) dy += craterProfile(c, d);
    }
    return big + Math.max(-MAX_DIG, dy);
  }

  /** Craters whose reach covers the cell around a point. */
  near(x: number, z: number): Crater[] {
    return this.grid.get(tileKey(Math.floor(x / CELL), Math.floor(z / CELL))) ?? [];
  }

  /** Craters reaching into the square [x0, x0+size] × [z0, z0+size], packed for a worker. */
  packed(x0: number, z0: number, size: number): Float32Array {
    const seen = new Set<Crater>();
    for (let j = Math.floor((z0 - 1) / CELL); j <= Math.floor((z0 + size + 1) / CELL); j++) {
      for (let i = Math.floor((x0 - 1) / CELL); i <= Math.floor((x0 + size + 1) / CELL); i++) {
        for (const c of this.grid.get(tileKey(i, j)) ?? []) seen.add(c);
      }
    }
    const out = new Float32Array(seen.size * CRATER_STRIDE);
    let k = 0;
    for (const c of seen) {
      // Relative to the tile corner, so the worker's float32s stay precise far from the origin.
      out[k++] = c.x - x0; out[k++] = c.z - z0; out[k++] = c.r; out[k++] = c.depth; out[k++] = c.scorch;
    }
    return out;
  }

  /** Tiles (as [i, j] in TILE units) changed since the last call. */
  takeDirty(): [number, number][] {
    const out: [number, number][] = [];
    for (const k of this.dirty) out.push([Math.floor(k / 65536) - 32768, (k % 65536) - 32768]);
    this.dirty.clear();
    return out;
  }

  /** Every tile with ground dug in it. */
  tiles(): [number, number][] {
    const set = new Set<number>();
    for (const c of this.craters) this.forTiles(c, (k) => set.add(k));
    return [...set].map((k) => [Math.floor(k / 65536) - 32768, (k % 65536) - 32768]);
  }

  /** Fill in every crater `drop` picks (the ground there is as it was). Returns how many went. */
  removeWhere(drop: (c: Crater) => boolean): number {
    let n = 0;
    for (let i = this.craters.length - 1; i >= 0; i--) {
      const c = this.craters[i];
      if (!drop(c)) continue;
      this.craters.splice(i, 1);
      this.index(c, false);
      n++;
    }
    if (n) this.version++;
    return n;
  }

  clear(): void {
    for (const c of this.craters) this.forTiles(c, (k) => this.dirty.add(k));
    this.craters.length = 0;
    this.grid.clear();
    this.version++;
  }

  private touch(c: Crater): void {
    this.forTiles(c, (k) => this.dirty.add(k));
  }

  private forTiles(c: Crater, fn: (k: number) => void): void {
    const R = c.r * REACH * 1.25;
    for (let j = Math.floor((c.z - R) / TILE); j <= Math.floor((c.z + R) / TILE); j++) {
      for (let i = Math.floor((c.x - R) / TILE); i <= Math.floor((c.x + R) / TILE); i++) fn(tileKey(i, j));
    }
  }

  private index(c: Crater, add: boolean): void {
    const R = c.r * REACH * (1 + RAGGED);
    for (let j = Math.floor((c.z - R) / CELL); j <= Math.floor((c.z + R) / CELL); j++) {
      for (let i = Math.floor((c.x - R) / CELL); i <= Math.floor((c.x + R) / CELL); i++) {
        const k = tileKey(i, j);
        let list = this.grid.get(k);
        if (add) {
          if (!list) this.grid.set(k, (list = []));
          list.push(c);
        } else if (list) {
          const at = list.indexOf(c);
          if (at >= 0) list.splice(at, 1);
          if (!list.length) this.grid.delete(k);
        }
      }
    }
    this.touch(c);
  }
}
