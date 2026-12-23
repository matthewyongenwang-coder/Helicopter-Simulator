import { interior, storeys, type Interior, type Shell } from '../world/interiors';
import { BOX_STRIDE, COLLIDER_STRIDE, ColliderKind, HOUSE_STRIDE, type StructureCell } from '../world/structures';
import type { ColliderSet } from './colliders';

/** Buildings open up this close to someone on foot, and close again when everyone is this far off, m. */
const OPEN = 70;
const SHUT = 100;
/** Most open at once, and most opened in one frame. */
const MOST = 16;

/** A building with a way in. */
export interface Hollow {
  cell: string;
  /** Its box in the cell's colliders. */
  o: number;
  /** Middle, relative to the cell, and in the world; the ground there. */
  lx: number;
  lz: number;
  x: number;
  y: number;
  z: number;
  cos: number;
  sin: number;
  shell: Shell;
  /** Its inside, once it has been open. */
  inside: Interior | null;
}

interface Drawn {
  open(h: Hollow, inside: Interior): void;
  shut(h: Hollow): void;
}

/**
 * Which buildings are hollow just now. Most of the world is solid boxes; round anyone on foot, in
 * every player's game alike, the buildings with a door are swapped for their insides.
 */
export class Interiors {
  private cells = new Map<string, Hollow[]>();
  readonly open = new Map<string, Hollow>();

  constructor(private colliders: ColliderSet, private ground: (x: number, z: number) => number, private fallen: (cell: string, lx: number, lz: number) => boolean, private view: Drawn | null) {}

  /** A cell of the world has come in. */
  addCell(key: string, c: StructureCell): void {
    const list: Hollow[] = [], box = c.colliders;
    let base = 0;
    /** The collider of the building at a spot, and not where something else stands in it (a ruin's rubble). */
    const find = (x: number, z: number, hx: number): number => {
      let at = -1, low = 0;
      for (let o = 0; o < box.length; o += COLLIDER_STRIDE) {
        if (box[o + 8] !== ColliderKind.Building || Math.abs(box[o] - x) > 0.01 || Math.abs(box[o + 2] - z) > 0.01) continue;
        if (at < 0 && Math.abs(box[o + 3] - hx) < 0.01) at = o;
        if (box[o + 1] - box[o + 4] < base + 2) low++;
      }
      return low === 1 ? at : -1;
    };
    const take = (a: Float32Array, i: number, house: boolean) => {
      const under = house ? 0.4 : 0.6, y = a[i + 1] + under;
      const shell: Shell = { sx: a[i + 3], height: a[i + 4] - under, sz: a[i + 5], house, style: a[i + 7], seed: house ? Math.round(a[i + 3] * 97 + a[i + 5] * 53) % 1000 : a[i + 8], rise: 0, fall: 0 };
      if (!storeys(shell)) return;
      base = y;
      const o = find(a[i], a[i + 2], shell.sx / 2);
      if (o < 0) return;
      list.push({ cell: key, o, lx: a[i], lz: a[i + 2], x: c.x0 + a[i], y, z: c.z0 + a[i + 2], cos: box[o + 6], sin: box[o + 7], shell, inside: null });
    };
    for (let i = 0; i < c.boxes.length; i += BOX_STRIDE) take(c.boxes, i, false);
    for (let i = 0; i < c.houses.length; i += HOUSE_STRIDE) take(c.houses, i, true);
    if (list.length) this.cells.set(key, list);
  }

  removeCell(key: string): void {
    for (const h of this.cells.get(key) ?? []) this.shut(h);
    this.cells.delete(key);
  }

  /** `feet`: everyone on foot. Opens and shuts buildings round them, one a frame. */
  update(feet: { x: number; z: number }[]): void {
    for (const h of this.open.values()) if (this.fallen(h.cell, h.lx, h.lz) || !feet.some((p) => gap(h, p) < SHUT)) this.shut(h);
    if (!feet.length) return;
    let best: Hollow | null = null, near = OPEN;
    for (const list of this.cells.values()) {
      for (const h of list) {
        if (h.shell.style < 0 || this.open.has(name(h))) continue;
        for (const p of feet) {
          if (Math.abs(p.x - h.x) > OPEN + 40 || Math.abs(p.z - h.z) > OPEN + 40) continue;
          const d = gap(h, p);
          if (d < near && !this.fallen(h.cell, h.lx, h.lz)) [best, near] = [h, d];
        }
      }
    }
    if (!best) return;
    if (this.open.size >= MOST) {
      // The furthest makes room, if it is further than this one.
      let far: Hollow | null = null, fd = near + 5;
      for (const h of this.open.values()) {
        const d = Math.min(...feet.map((p) => gap(h, p)));
        if (d > fd) [far, fd] = [h, d];
      }
      if (!far) return;
      this.shut(far);
    }
    this.openUp(best);
  }

  /** The hollow building at a point, or null. */
  at(x: number, z: number): Hollow | null {
    for (const h of this.open.values()) if (gap(h, { x, z }) === 0) return h;
    return null;
  }

  /** Every way in to the buildings open now. */
  *doorways(): Iterable<{ h: Hollow; x: number; y: number; z: number }> {
    for (const h of this.open.values()) for (const d of h.inside!.doors) yield { h, x: h.x + d.x * h.cos - d.z * h.sin, y: h.y + h.inside!.floors[0], z: h.z + d.x * h.sin + d.z * h.cos };
  }

  private openUp(h: Hollow): void {
    if (!h.inside) {
      const s = h.shell;
      let rise = -9, fall = 9;
      for (const u of [-0.5, -0.17, 0.17, 0.5]) for (const v of [-0.5, -0.17, 0.17, 0.5]) {
        const x = u * s.sx, z = v * s.sz, d = this.ground(h.x + x * h.cos - z * h.sin, h.z + x * h.sin + z * h.cos) - h.y;
        rise = Math.max(rise, d);
        fall = Math.min(fall, d);
      }
      s.rise = rise;
      s.fall = fall;
      h.inside = interior(s);
      if (!h.inside) {
        s.style = -1; // on a slope: it stays shut
        return;
      }
    }
    const solid = h.inside.boxes.filter((b) => !b.show), data = new Float32Array(solid.length * COLLIDER_STRIDE);
    solid.forEach((b, i) => data.set([h.lx + b.x * h.cos - b.z * h.sin, h.y + b.y, h.lz + b.x * h.sin + b.z * h.cos, b.hx, b.hy, b.hz, h.cos, h.sin, ColliderKind.Building], i * COLLIDER_STRIDE));
    if (!this.colliders.hollow(h.cell, h.o, data)) return;
    this.open.set(name(h), h);
    this.view?.open(h, h.inside);
  }

  private shut(h: Hollow): void {
    if (!this.open.delete(name(h))) return;
    this.colliders.fill(h.cell, h.o);
    this.view?.shut(h);
  }
}

const name = (h: Hollow) => `${h.cell}~${h.o}`;

/** Distance from a point to a building's walls, 0 inside. */
function gap(h: Hollow, p: { x: number; z: number }): number {
  const dx = p.x - h.x, dz = p.z - h.z, u = Math.abs(dx * h.cos + dz * h.sin), v = Math.abs(-dx * h.sin + dz * h.cos);
  return Math.hypot(Math.max(0, u - h.shell.sx / 2), Math.max(0, v - h.shell.sz / 2));
}
