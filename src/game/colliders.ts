import type { SphereContact } from '../sim/types';
import { COLLIDER_STRIDE, ColliderKind } from '../world/structures';

const BUCKET = 64;
const bucketKey = (i: number, j: number) => (i + 33554432) * 67108864 + (j + 33554432);

interface CellData {
  key: string;
  x0: number;
  z0: number;
  data: Float32Array;
  keys: number[];
}

interface Entry {
  cell: CellData;
  /** Offset of the box in the cell's data. */
  o: number;
  /** This box is hollow just now: its inside stands in for it. */
  open?: boolean;
  /** Part of the inside of this box. */
  of?: Entry;
}

/** Where a segment first enters a box. */
export interface SolidHit {
  /** Fraction along the segment. */
  t: number;
  x: number;
  y: number;
  z: number;
  /** Outward normal of the face it entered through. */
  nx: number;
  ny: number;
  nz: number;
  kind: number;
  /** The box: its structure cell, offset in the cell's data, and the box itself (world centre, half sizes, yaw). */
  cell: string;
  o: number;
  cx: number;
  cy: number;
  cz: number;
  hx: number;
  hy: number;
  hz: number;
  cos: number;
  sin: number;
  /** Hit something inside a hollow building, or its wall from within. */
  inner: boolean;
}

export function newSolidHit(): SolidHit {
  return { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, kind: 0, cell: '', o: 0, cx: 0, cy: 0, cz: 0, hx: 0, hy: 0, hz: 0, cos: 1, sin: 0, inner: false };
}

/**
 * Oriented boxes for everything solid that is not terrain: buildings, bridge
 * decks, helipads, masts. Boxes arrive per structure cell as the world streams
 * in and are indexed in a grid so the flight model's queries stay cheap.
 */
export class ColliderSet {
  private cells = new Map<string, CellData>();
  private buckets = new Map<number, Entry[]>();
  /** Someone on foot is asking: they walk into hollow buildings, which stop vehicles like any other. */
  walkIn = false;
  private inside = new Map<string, CellData>();
  /** Kind of the box that produced the last topAt() result. */
  lastKind = 0;
  count = 0;

  add(key: string, x0: number, z0: number, data: Float32Array): void {
    this.remove(key);
    const cell: CellData = { key, x0, z0, data, keys: [] };
    this.cells.set(key, cell);
    this.index(cell);
    this.count += data.length / COLLIDER_STRIDE;
  }

  private index(cell: CellData, of?: Entry): void {
    const { x0, z0, data } = cell;
    for (let o = 0; o < data.length; o += COLLIDER_STRIDE) {
      const cx = x0 + data[o], cz = z0 + data[o + 2];
      // Radius of the box footprint, whatever its rotation.
      const r = Math.hypot(data[o + 3], data[o + 5]);
      const i0 = Math.floor((cx - r) / BUCKET), i1 = Math.floor((cx + r) / BUCKET);
      const j0 = Math.floor((cz - r) / BUCKET), j1 = Math.floor((cz + r) / BUCKET);
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const k = bucketKey(i, j);
          const list = this.buckets.get(k);
          if (list) list.push({ cell, o, of });
          else this.buckets.set(k, [{ cell, o, of }]);
          cell.keys.push(k);
        }
      }
    }
  }

  /**
   * Hollow out a box: rounds and people on foot meet the boxes in `data` (as in a cell) instead of
   * it, while vehicles and blasts still find the whole building. False if its cell is not loaded.
   */
  hollow(key: string, o: number, data: Float32Array): boolean {
    const cell = this.cells.get(key);
    if (!cell) return false;
    this.fill(key, o);
    const part: CellData = { key, x0: cell.x0, z0: cell.z0, data, keys: [] };
    this.inside.set(`${key}~${o}`, part);
    this.mark(cell, o, true);
    this.index(part, { cell, o });
    return true;
  }

  /** The box is solid again. */
  fill(key: string, o: number): void {
    const id = `${key}~${o}`, part = this.inside.get(id), cell = this.cells.get(key);
    if (!part) return;
    this.inside.delete(id);
    this.unindex(part);
    if (cell) this.mark(cell, o, false);
  }

  private mark(cell: CellData, o: number, open: boolean): void {
    for (const k of new Set(cell.keys)) for (const e of this.buckets.get(k) ?? []) if (e.cell === cell && e.o === o) e.open = open;
  }

  remove(key: string): void {
    const cell = this.cells.get(key);
    if (!cell) return;
    for (const id of [...this.inside.keys()]) if (id.startsWith(`${key}~`)) this.fill(key, Number(id.slice(key.length + 1)));
    this.cells.delete(key);
    this.count -= cell.data.length / COLLIDER_STRIDE;
    this.unindex(cell);
  }

  private unindex(cell: CellData): void {
    for (const k of new Set(cell.keys)) {
      const list = this.buckets.get(k);
      if (!list) continue;
      const kept = list.filter((e) => e.cell !== cell);
      if (kept.length) this.buckets.set(k, kept);
      else this.buckets.delete(k);
    }
  }

  clear(): void {
    this.cells.clear();
    this.inside.clear();
    this.buckets.clear();
    this.count = 0;
  }

  /** Highest box top at (x, z) that is not above `yMax`. −Infinity if there is none. */
  topAt(x: number, z: number, yMax: number): number {
    const list = this.buckets.get(bucketKey(Math.floor(x / BUCKET), Math.floor(z / BUCKET)));
    let best = -Infinity;
    if (!list) return best;
    for (let n = 0; n < list.length; n++) {
      const e = list[n], d = e.cell.data, o = e.o;
      if (this.walkIn ? e.open : e.of) continue;
      const dx = x - (e.cell.x0 + d[o]), dz = z - (e.cell.z0 + d[o + 2]);
      const cos = d[o + 6], sin = d[o + 7];
      // Trees are never something to stand on.
      if (d[o + 8] >= ColliderKind.Trunk) continue;
      if (Math.abs(dx * cos + dz * sin) > d[o + 3] || Math.abs(-dx * sin + dz * cos) > d[o + 5]) continue;
      const top = d[o + 1] + d[o + 4];
      if (top <= yMax && top > best) {
        best = top;
        this.lastKind = d[o + 8];
      }
    }
    return best;
  }

  /** The box data of a structure cell (to change a box in place, e.g. a building brought down). */
  cellData(key: string): Float32Array | null {
    return this.cells.get(key)?.data ?? null;
  }

  /** Every loaded cell: its boxes and its corner. */
  each(fn: (key: string, cell: { data: Float32Array; x0: number; z0: number }) => void): void {
    for (const c of this.cells.values()) fn(c.key, c);
  }

  /** A loaded cell's boxes and its corner, or null while it is not loaded. */
  loadedCell(key: string): { data: Float32Array; x0: number; z0: number } | null {
    return this.cells.get(key) ?? null;
  }

  /**
   * First box the segment a → b enters (boxes it starts inside are ignored).
   * Fills `out` and returns true on a hit.
   */
  segment(ax: number, ay: number, az: number, bx: number, by: number, bz: number, out: SolidHit): boolean {
    const i0 = Math.floor(Math.min(ax, bx) / BUCKET), i1 = Math.floor(Math.max(ax, bx) / BUCKET);
    const j0 = Math.floor(Math.min(az, bz) / BUCKET), j1 = Math.floor(Math.max(az, bz) / BUCKET);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > 64) return false;
    let best = Infinity;
    const sx = bx - ax, sy = by - ay, sz = bz - az;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const list = this.buckets.get(bucketKey(i, j));
        if (!list) continue;
        for (let n = 0; n < list.length; n++) {
          const e = list[n], d = e.cell.data, o = e.o;
          if (e.open) continue;
          const cx = e.cell.x0 + d[o], cy = d[o + 1], cz = e.cell.z0 + d[o + 2];
          const hx = d[o + 3], hy = d[o + 4], hz = d[o + 5], cos = d[o + 6], sin = d[o + 7];
          if (hy <= 0.01) continue;
          // Into box axes.
          const px = ax - cx, pz = az - cz;
          const lx = px * cos + pz * sin, lz = -px * sin + pz * cos, ly = ay - cy;
          const dx = sx * cos + sz * sin, dz = -sx * sin + sz * cos, dy = sy;
          let tmin = 0, tmax = 1, axis = -1, sign = 0;
          const slab = (p: number, dd: number, h: number, ax_: number): boolean => {
            if (Math.abs(dd) < 1e-9) return Math.abs(p) <= h;
            let t0 = (-h - p) / dd, t1 = (h - p) / dd, sg = -1;
            if (t0 > t1) {
              const tt = t0; t0 = t1; t1 = tt; sg = 1;
            }
            if (t0 > tmin) {
              tmin = t0; axis = ax_; sign = sg;
            }
            if (t1 < tmax) tmax = t1;
            return tmin <= tmax;
          };
          if (!slab(lx, dx, hx, 0) || !slab(ly, dy, hy, 1) || !slab(lz, dz, hz, 2)) continue;
          if (axis < 0 || tmin >= best) continue; // starts inside, or not the nearest
          best = tmin;
          out.t = tmin;
          out.x = ax + sx * tmin; out.y = ay + sy * tmin; out.z = az + sz * tmin;
          const lnx = axis === 0 ? sign : 0, lny = axis === 1 ? sign : 0, lnz = axis === 2 ? sign : 0;
          out.nx = lnx * cos - lnz * sin; out.ny = lny; out.nz = lnx * sin + lnz * cos;
          out.kind = d[o + 8];
          out.inner = false;
          if (e.of) {
            // The building it is part of; from outside, its wall is the building's own.
            const w = e.of.cell.data, q = e.of.o, bx = e.cell.x0 + w[q], bz = e.cell.z0 + w[q + 2], X = out.x - bx, Z = out.z - bz;
            const u = Math.abs(X * cos + Z * sin) / w[q + 3], v = Math.abs(-X * sin + Z * cos) / w[q + 5];
            out.inner = lny !== 0 || !((u > 0.97 && Math.abs(w[q + 3] * (1 - u)) < 0.05 && lnx * (X * cos + Z * sin) > 0) || (v > 0.97 && Math.abs(w[q + 5] * (1 - v)) < 0.05 && lnz * (-X * sin + Z * cos) > 0));
            out.cell = e.cell.key; out.o = q;
            out.cx = bx; out.cy = w[q + 1]; out.cz = bz; out.hx = w[q + 3]; out.hy = w[q + 4]; out.hz = w[q + 5]; out.cos = cos; out.sin = sin;
            continue;
          }
          out.cell = e.cell.key; out.o = o;
          out.cx = cx; out.cy = cy; out.cz = cz; out.hx = hx; out.hy = hy; out.hz = hz; out.cos = cos; out.sin = sin;
        }
      }
    }
    return best < Infinity;
  }

  /** Boxes whose footprint comes within `r` of a point, with their distance to it. */
  near(x: number, y: number, z: number, r: number, fn: (cell: string, o: number, data: Float32Array, x0: number, z0: number, dist: number) => void): void {
    const i0 = Math.floor((x - r) / BUCKET), i1 = Math.floor((x + r) / BUCKET);
    const j0 = Math.floor((z - r) / BUCKET), j1 = Math.floor((z + r) / BUCKET);
    const seen = new Set<string>();
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        for (const e of this.buckets.get(bucketKey(i, j)) ?? []) {
          if (e.of) continue;
          const id = e.cell.key + '#' + e.o;
          if (seen.has(id)) continue;
          seen.add(id);
          const d = e.cell.data, o = e.o;
          if (d[o + 4] <= 0.01) continue;
          const dx = x - (e.cell.x0 + d[o]), dz = z - (e.cell.z0 + d[o + 2]);
          const cos = d[o + 6], sin = d[o + 7];
          const lx = dx * cos + dz * sin, lz = -dx * sin + dz * cos, ly = y - d[o + 1];
          const qx = Math.max(0, Math.abs(lx) - d[o + 3]), qy = Math.max(0, Math.abs(ly) - d[o + 4]), qz = Math.max(0, Math.abs(lz) - d[o + 5]);
          const dist = Math.hypot(qx, qy, qz);
          if (dist <= r) fn(e.cell.key, o, d, e.cell.x0, e.cell.z0, dist);
        }
      }
    }
  }

  /** Deepest contact between a sphere and any box. Returns false when clear. `skip`: a kind of box to pass through. */
  sphere(x: number, y: number, z: number, r: number, out: SphereContact, skip = -1): boolean {
    let found = false;
    out.depth = 0;
    const i0 = Math.floor((x - r) / BUCKET), i1 = Math.floor((x + r) / BUCKET);
    const j0 = Math.floor((z - r) / BUCKET), j1 = Math.floor((z + r) / BUCKET);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const list = this.buckets.get(bucketKey(i, j));
        if (!list) continue;
        for (let n = 0; n < list.length; n++) {
          const e = list[n], d = e.cell.data, o = e.o;
          if (d[o + 4] <= 0.01 || d[o + 8] === skip || (this.walkIn ? e.open : e.of)) continue;
          if (boxContact(x, y, z, r, e.cell.x0 + d[o], d[o + 1], e.cell.z0 + d[o + 2], d[o + 3], d[o + 4], d[o + 5], d[o + 6], d[o + 7], out)) found = true;
        }
      }
    }
    const m = this.moving;
    for (let o = 0; o < this.movingCount * MOVING_STRIDE; o += MOVING_STRIDE) {
      if (boxContact(x, y, z, r, m[o], m[o + 1], m[o + 2], m[o + 3], m[o + 4], m[o + 5], m[o + 6], m[o + 7], out)) found = true;
    }
    return found;
  }

  // ---- Boxes that move: other players ------------------------------------------------

  /** World centre, half sizes and yaw (cos, sin) of each, set afresh every frame. */
  private moving = new Float64Array(MOVING_STRIDE * 16);
  movingCount = 0;

  clearMoving(): void {
    this.movingCount = 0;
  }

  /**
   * A box that is solid for sphere() only until the next clearMoving(). Segments (rounds)
   * and topAt (floors) never see it: other players are hit through combat, not as walls.
   * `yaw` turns the box's length (hz) to a heading measured like the game's (0 = −z).
   */
  addMoving(x: number, yc: number, z: number, hx: number, hy: number, hz: number, yaw: number): void {
    if ((this.movingCount + 1) * MOVING_STRIDE > this.moving.length) {
      const bigger = new Float64Array(this.moving.length * 2);
      bigger.set(this.moving);
      this.moving = bigger;
    }
    const o = this.movingCount++ * MOVING_STRIDE, m = this.moving;
    m[o] = x; m[o + 1] = yc; m[o + 2] = z;
    m[o + 3] = hx; m[o + 4] = hy; m[o + 5] = hz;
    m[o + 6] = Math.cos(yaw); m[o + 7] = Math.sin(yaw);
  }
}

const MOVING_STRIDE = 8;

/**
 * A sphere against one oriented box (world centre, half sizes, yaw as cos/sin). When the
 * sphere reaches in deeper than `out` already holds, fills `out` and returns true.
 */
function boxContact(x: number, y: number, z: number, r: number, cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, cos: number, sin: number, out: SphereContact): boolean {
  const ly = y - cy;
  if (Math.abs(ly) > hy + r) return false;
  const dx = x - cx, dz = z - cz;
  const lx = dx * cos + dz * sin, lz = -dx * sin + dz * cos;
  if (Math.abs(lx) > hx + r || Math.abs(lz) > hz + r) return false;
  // Closest point on the box, in box axes.
  const qx = lx < -hx ? -hx : lx > hx ? hx : lx;
  const qy = ly < -hy ? -hy : ly > hy ? hy : ly;
  const qz = lz < -hz ? -hz : lz > hz ? hz : lz;
  let nx = lx - qx, ny = ly - qy, nz = lz - qz;
  const dist = Math.hypot(nx, ny, nz);
  let depth: number;
  if (dist > 1e-6) {
    if (dist >= r) return false;
    depth = r - dist;
    nx /= dist; ny /= dist; nz /= dist;
  } else {
    // Centre is inside the box: push out through the nearest face.
    const px = hx - Math.abs(lx), py = hy - Math.abs(ly), pz = hz - Math.abs(lz);
    nx = ny = nz = 0;
    if (px <= py && px <= pz) {
      nx = Math.sign(lx) || 1;
      depth = px + r;
    } else if (py <= pz) {
      ny = Math.sign(ly) || 1;
      depth = py + r;
    } else {
      nz = Math.sign(lz) || 1;
      depth = pz + r;
    }
  }
  if (depth <= out.depth) return false;
  out.depth = depth;
  out.nx = nx * cos - nz * sin;
  out.ny = ny;
  out.nz = nx * sin + nz * cos;
  return true;
}
