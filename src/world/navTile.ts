import { NAV } from '../data/squads';
import { PROPS } from '../data/world';
import { compoundsNear, PART_TYPES, type CompoundSite } from './compounds';
import { buildStructureCell, COLLIDER_STRIDE, ColliderKind } from './structures';
import type { World } from './world';

/**
 * Where a soldier can stand, one square tile at a time: a 4 m grid of heights and
 * open cells, and the solid boxes around them. Like the rest of the world it comes
 * from the seed alone, so it can be built for ground nobody is near (the buildings
 * drawn in the game load only round the player). Built in a worker: a tile takes a
 * few milliseconds.
 */
export interface NavTile {
  tx: number;
  tz: number;
  /** Standing height at the middle of each cell (row by row, x fastest). */
  y: Float32Array;
  /** 1 where a soldier can stand. */
  open: Uint8Array;
  /** Everything solid (and every raised floor) that reaches the tile, NAV_BOX numbers each. */
  boxes: Float32Array;
}

/** Numbers per box: x and z from the tile's corner, bottom, top, half width, half length, cos, sin, floor (1) or solid (0). */
export const NAV_BOX = 9;
export const NAV_TILE_SIZE = NAV.cell * NAV.tileCells;

/** A soldier's headroom, and the height of a kerb they step over, m. */
const HEADROOM = 2.2;
const KERB = 0.6;
/** Bridge decks are thin slabs; the motor pool's shed is stored as a deck too, but is a solid block. */
const DECK_HALF = 1;
/** How far a box's middle may lie outside a tile and still reach into it, m. */
const REACH = 70;
/** The barrier round a compound: half its thickness, and how far it stands above its footing. */
const WALL_HALF = 0.75;
const WALL_TOP = 2.4;

/** Building cells and compounds kept between tiles, since neighbouring tiles share them. */
export class NavSource {
  private cells = new Map<string, Float32Array>();
  private sites = new Map<string, CompoundSite | null>();

  constructor(readonly world: World) {}

  colliders(cx: number, cz: number): Float32Array {
    const key = `${cx},${cz}`;
    let c = this.cells.get(key);
    if (!c) {
      if (this.cells.size >= 16) this.cells.delete(this.cells.keys().next().value!);
      this.cells.set(key, (c = buildStructureCell(this.world, cx, cz).colliders));
    }
    return c;
  }

  compounds(x: number, z: number, range: number): CompoundSite[] {
    if (this.sites.size > 2000) this.sites.clear();
    return compoundsNear(this.world, x, z, range, this.sites);
  }
}

export function buildNavTile(src: NavSource, tx: number, tz: number): NavTile {
  const S = NAV_TILE_SIZE, N = NAV.tileCells, C = NAV.cell;
  const x0 = tx * S, z0 = tz * S;
  const boxes: number[] = [];
  const add = (x: number, z: number, bottom: number, top: number, hx: number, hz: number, cos: number, sin: number, floor: number) => {
    const r = Math.hypot(hx, hz) + C;
    const lx = x - x0, lz = z - z0;
    if (lx < -r || lz < -r || lx > S + r || lz > S + r) return;
    boxes.push(lx, lz, bottom, top, hx, hz, cos, sin, floor);
  };

  const B = PROPS.structureCell;
  for (let cz = Math.floor((z0 - REACH) / B); cz <= Math.floor((z0 + S + REACH) / B); cz++) {
    for (let cx = Math.floor((x0 - REACH) / B); cx <= Math.floor((x0 + S + REACH) / B); cx++) {
      const d = src.colliders(cx, cz);
      for (let o = 0; o < d.length; o += COLLIDER_STRIDE) {
        const kind = d[o + 8], hy = d[o + 4];
        const floor = kind === ColliderKind.Helipad || (kind === ColliderKind.Deck && hy <= DECK_HALF);
        add(cx * B + d[o], cz * B + d[o + 2], d[o + 1] - hy, d[o + 1] + hy, d[o + 3], d[o + 5], d[o + 6], d[o + 7], floor ? 1 : 0);
      }
    }
  }
  // Compounds are not among the buildings: their walls and what stands inside come from their own layout.
  for (const s of src.compounds(x0 + S / 2, z0 + S / 2, S * 0.71 + 90)) {
    for (const w of s.walls) add(w.x, w.z, w.y - 1.2, w.y + WALL_TOP, w.len / 2, WALL_HALF, Math.cos(w.yaw), -Math.sin(w.yaw), 0);
    for (const p of s.parts) {
      const t = PART_TYPES[p.kind];
      add(p.x, p.z, p.y - 0.5, p.y + 2 * t.hy, t.hx + 0.6, t.hz + 0.6, Math.cos(p.yaw), -Math.sin(p.yaw), 0);
    }
  }

  const y = new Float32Array(N * N), open = new Uint8Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) y[j * N + i] = src.world.height(x0 + (i + 0.5) * C, z0 + (j + 0.5) * C);
  /** Every cell whose middle is within `grow` of the box's footprint. */
  const cover = (o: number, grow: number, fn: (k: number) => void) => {
    const bx = boxes[o], bz = boxes[o + 1], hx = boxes[o + 4], hz = boxes[o + 5], cos = boxes[o + 6], sin = boxes[o + 7];
    const r = Math.hypot(hx, hz) + grow;
    const i0 = Math.max(0, Math.floor((bx - r) / C)), i1 = Math.min(N - 1, Math.floor((bx + r) / C));
    const j0 = Math.max(0, Math.floor((bz - r) / C)), j1 = Math.min(N - 1, Math.floor((bz + r) / C));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = (i + 0.5) * C - bx, dz = (j + 0.5) * C - bz;
        const qx = Math.max(0, Math.abs(dx * cos + dz * sin) - hx), qz = Math.max(0, Math.abs(-dx * sin + dz * cos) - hz);
        if (qx * qx + qz * qz <= grow * grow) fn(j * N + i);
      }
    }
  };
  // Floors first: a bridge deck wins over whatever is under it; a ground-level helipad raises the ground a little.
  for (let o = 0; o < boxes.length; o += NAV_BOX) {
    if (!boxes[o + 8]) continue;
    const top = boxes[o + 3], pad = top - boxes[o + 2] < 0.5;
    cover(o, 0, (k) => {
      if (top > y[k] && (!pad || top - y[k] < 1.2)) y[k] = top;
    });
  }
  for (let k = 0; k < y.length; k++) open[k] = y[k] >= NAV.waterLine ? 1 : 0;
  for (let o = 0; o < boxes.length; o += NAV_BOX) {
    if (boxes[o + 8]) continue;
    const bottom = boxes[o + 2], top = boxes[o + 3];
    cover(o, NAV.clearance, (k) => {
      if (top > y[k] + KERB && bottom < y[k] + HEADROOM) open[k] = 0;
    });
  }
  return { tx, tz, y, open, boxes: new Float32Array(boxes) };
}

/** Something solid within `r` of a soldier standing at (x, z) with their feet at `y`. */
export function navSolid(t: NavTile, x: number, z: number, y: number, r: number): boolean {
  const b = t.boxes, lx0 = x - t.tx * NAV_TILE_SIZE, lz0 = z - t.tz * NAV_TILE_SIZE;
  for (let o = 0; o < b.length; o += NAV_BOX) {
    if (b[o + 8]) continue;
    const dx = lx0 - b[o], dz = lz0 - b[o + 1];
    if (Math.abs(dx * b[o + 6] + dz * b[o + 7]) >= b[o + 4] + r || Math.abs(-dx * b[o + 7] + dz * b[o + 6]) >= b[o + 5] + r) continue;
    if (b[o + 3] > y + KERB && b[o + 2] < y + HEADROOM) return true;
  }
  return false;
}

/** The height a soldier stands at: the ground, or the bridge deck or pad over it. */
export function navFloor(t: NavTile, x: number, z: number, ground: number): number {
  const b = t.boxes, lx0 = x - t.tx * NAV_TILE_SIZE, lz0 = z - t.tz * NAV_TILE_SIZE;
  let y = ground;
  for (let o = 0; o < b.length; o += NAV_BOX) {
    if (!b[o + 8]) continue;
    const dx = lx0 - b[o], dz = lz0 - b[o + 1];
    if (Math.abs(dx * b[o + 6] + dz * b[o + 7]) > b[o + 4] || Math.abs(-dx * b[o + 7] + dz * b[o + 6]) > b[o + 5]) continue;
    const top = b[o + 3];
    if (top > y && (top - b[o + 2] >= 0.5 || top - ground < 1.2)) y = top;
  }
  return y;
}
