/**
 * The insides of buildings: walls with door and window openings, floors, stairs, partitions and
 * furniture, all as boxes. A pure function of the building, so every player gets the same rooms.
 *
 * Openings follow the windows the walls are painted with (the building and house shaders in
 * `render/propSystem.ts`): the numbers in FACADE and HOUSE are the shader's, and must stay so.
 *
 * Everything is in the building's own axes: x along its width, z along its depth, y up from the
 * ground at its centre.
 */
import { rng } from './rng';

/** Painted windows of city buildings, m. */
export const FACADE = {
  /** Shop fronts on the ground floor: one every `shop`, open between these shares of it. */
  shop: 4.2, shopLo: 0.07, shopHi: 0.93,
  /** Opened up, the sill stands this high, and the glass is gone up to here (in a tower's lobby: up to there). */
  sill: 1, shopTop: 3.3, lobbyTop: 5,
  /** Floors above, and where in each the windows are. */
  floor: 3.6, winLo: 0.3, winHi: 0.84,
  /** The doorway: in the shop front just right of the middle, where the wall is long enough. */
  doorLo: 1.35, doorHi: 2.85, doorTop: 2.35, doorHalf: 4.6,
};

/** Windows and doors painted on houses, m: both sides of the middle, every `pitch`. */
export const HOUSE = { pitch: 3, half: 0.55, sill: 1.05, top: 2.25, storey: 2.9, twoFrom: 5, doorHalf: 0.6, doorTop: 2.2, edge: 0.45 };

/** What a box is made of, for its colour. */
export const enum Stuff { Plaster, Concrete, Floor, Wood, Dark, Metal, Crate, Cloth, Lamp }

export interface RoomBox {
  x: number;
  y: number;
  z: number;
  hx: number;
  hy: number;
  hz: number;
  stuff: Stuff;
  /** Only to look at: nothing bumps into it. */
  show?: boolean;
  /** Bumped into, but drawn by finer boxes. */
  unseen?: boolean;
  /** The outside of an outer wall: the face the building itself is drawn on (0 +x, 1 −x, 2 +z, 3 −z). */
  outer?: number;
}

export interface Interior {
  boxes: RoomBox[];
  /** Storeys that are open. */
  levels: number;
  /** Height of the ceiling over the top one. */
  top: number;
  /** Middle of each doorway to the outside, and the way out. */
  doors: { x: number; z: number; nx: number; nz: number }[];
  /** Height of each storey's floor. */
  floors: number[];
  /** Foot of the first flight of stairs, and its head, or null. */
  stairs: { x0: number; x1: number; z: number; swap: boolean } | null;
}

export interface Shell {
  /** Full width, height over the ground, and depth, m. */
  sx: number;
  height: number;
  sz: number;
  house: boolean;
  /** As given to the shader: 0 to 6, and 8 more for a tower. */
  style: number;
  seed: number;
  /** The highest the ground comes over its middle under it, and the lowest. */
  rise: number;
  fall: number;
}

const T = 0.13; // half an outer wall
const IN = 0.02; // its outside, behind the drawn one
const SLAB = 0.25;
const STEP = 0.75; // the highest ledge a soldier walks up

/** The shader's hash12, in the same 32-bit steps. */
function hash12(x: number, y: number): number {
  const f = Math.fround, fract = (v: number) => f(v - Math.floor(v));
  let a = fract(f(f(x) * 0.1031)), b = fract(f(f(y) * 0.1031)), c = a;
  const d = f(f(a * f(b + 33.33)) + f(b * f(c + 33.33)) + f(c * f(a + 33.33)));
  a = f(a + d);
  b = f(b + d);
  c = f(c + d);
  return fract(f(f(a + b) * c));
}

/** Spacing of the windows over the ground floor, and half of one's width. */
export function windowPitch(style: number, seed: number): { pitch: number; half: number } {
  const s = style % 8;
  const hb = hash12(s * 3.7 + 0.31, seed * 0.173 + 1.3), hb2 = hash12(seed * 0.291 + 7.1, s + 2.9);
  const pitch = 2.5 + 1.6 * hb2;
  return { pitch, half: (0.2 + 0.14 * hb) * pitch };
}

/** How many storeys of a building open up: 0 when it has no way in. */
export function storeys(b: Shell): number {
  if (b.rise - b.fall > 0.6 || b.rise + 0.05 - b.fall > STEP) return 0;
  if (b.house) {
    if (b.sx < 6.5 || b.sz < 5.5 || b.height < 2.9) return 0;
    return b.height > HOUSE.twoFrom && b.sx >= 9.8 ? 2 : 1;
  }
  if (b.style >= 16 || b.seed >= 1000 || Math.max(b.sx, b.sz) / 2 < FACADE.doorHalf || Math.min(b.sx, b.sz) < 7) return 0;
  if (b.style >= 8) return 1; // a tower's lobby
  // Never higher than what still stands once the top floors are shot off (see game/buildings.ts).
  const room = b.height >= 13 ? b.height * 0.5 - 0.2 : b.height - 1.6;
  const n = Math.min(3, Math.floor(room / FACADE.floor));
  return n > 1 && Math.max(b.sx, b.sz) / 2 < 7.4 ? 1 : n;
}

interface Hole { u0: number; u1: number; y0: number; y1: number }

/** The openings in one outer wall, `half` long to each side of its middle. `front`: a side houses have a door on. */
export function openings(b: Shell, half: number, levels: number, floor: number, front: boolean): Hole[] {
  const out: Hole[] = [];
  if (b.house) {
    const H = HOUSE;
    if (front) out.push({ u0: -H.doorHalf, u1: H.doorHalf, y0: floor, y1: H.doorTop });
    for (let k = 0; (k + 0.5) * H.pitch + H.half < half - H.edge; k++) for (const s of [-1, 1]) for (let l = 0; l < levels; l++) {
      const c = s * (k + 0.5) * H.pitch;
      out.push({ u0: c - H.half, u1: c + H.half, y0: l * H.storey + H.sill, y1: l * H.storey + H.top });
    }
    return out;
  }
  const F = FACADE, top = b.style >= 8 ? F.lobbyTop : F.shopTop;
  if (half >= F.doorHalf) out.push({ u0: F.doorLo, u1: F.doorHi, y0: floor, y1: F.doorTop });
  for (let k = Math.floor(-half / F.shop); k * F.shop < half; k++) {
    const u0 = (k + F.shopLo) * F.shop, u1 = (k + F.shopHi) * F.shop;
    if (u0 > -half + 0.3 && u1 < half - 0.3) out.push({ u0, u1, y0: F.sill, y1: top });
  }
  const { pitch, half: w } = windowPitch(b.style, b.seed);
  for (let l = 1; l < levels; l++) for (let k = Math.floor(-half / pitch); k * pitch < half; k++) {
    const c = (k + 0.5) * pitch;
    if (c - w > -half + 0.3 && c + w < half - 0.3) out.push({ u0: c - w, u1: c + w, y0: (l + F.winLo) * F.floor, y1: (l + F.winHi) * F.floor });
  }
  return out;
}

/** A wall from u0 to u1 and y0 to y1 with holes in it, as rectangles. */
function pierce(u0: number, u1: number, y0: number, y1: number, holes: Hole[], add: (u0: number, u1: number, y0: number, y1: number) => void): void {
  const cuts = [...new Set([u0, u1, ...holes.flatMap((h) => [h.u0, h.u1])])].filter((u) => u >= u0 && u <= u1).sort((a, b) => a - b);
  let from = u0, was: [number, number][] | null = null;
  const same = (a: [number, number][], b: [number, number][]) => a.length === b.length && a.every((v, i) => v[0] === b[i][0] && v[1] === b[i][1]);
  const flush = (to: number) => was?.forEach(([a, b]) => to - from > 0.01 && b - a > 0.01 && add(from, to, a, b));
  for (let i = 0; i < cuts.length - 1; i++) {
    const mid = (cuts[i] + cuts[i + 1]) / 2;
    const here = holes.filter((h) => h.u0 < mid && h.u1 > mid).sort((a, b) => a.y0 - b.y0);
    const solid: [number, number][] = [];
    let y = y0;
    for (const h of here) {
      if (h.y0 > y) solid.push([y, h.y0]);
      y = Math.max(y, h.y1);
    }
    if (y < y1) solid.push([y, y1]);
    if (was && same(was, solid)) continue;
    flush(cuts[i]);
    from = cuts[i];
    was = solid;
  }
  flush(u1);
}

/** The inside of a building, or null when it has none. */
export function interior(b: Shell): Interior | null {
  const levels = storeys(b);
  if (!levels) return null;
  const boxes: RoomBox[] = [], rand = rng((b.seed * 7919 + Math.round(b.sx * 131) * 31 + Math.round(b.sz * 17)) >>> 0);
  const tower = !b.house && b.style >= 8;
  const floor0 = b.rise + 0.05, storey = b.house ? HOUSE.storey : FACADE.floor;
  // Floors above lie a little over the shader's line between storeys.
  const floors = Array.from({ length: levels }, (_, l) => (l ? l * storey + 0.1 : floor0));
  const top = tower ? 5.7 : b.house ? Math.min(b.height - 0.05, levels * storey + 0.1) : levels * storey + 0.1 - SLAB;

  // Laid out with the long side along x (`a`), then turned if the building lies the other way. Houses have their doors on the z sides.
  const swap = !b.house && b.sz > b.sx;
  const a = (swap ? b.sz : b.sx) / 2, d = (swap ? b.sx : b.sz) / 2;
  const box = (x: number, y: number, z: number, hx: number, hy: number, hz: number, stuff: Stuff, more: Partial<RoomBox> = {}) =>
    boxes.push(swap ? { x: z, y, z: x, hx: hz, hy, hz: hx, stuff, ...more } : { x, y, z, hx, hy, hz, stuff, ...more });
  const span = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, stuff: Stuff, more?: Partial<RoomBox>) =>
    x1 - x0 > 0.005 && y1 - y0 > 0.005 && z1 - z0 > 0.005 && box((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2, stuff, more);

  // Outer walls. `outer` is in the building's own axes.
  const doors: Interior['doors'] = [];
  for (const side of [1, -1]) {
    const zAt = side * (d - IN - T), xAt = side * (a - IN - T);
    const alongX = openings(b, a, levels, floor0, true), alongZ = openings(b, d, levels, floor0, false);
    pierce(-a + IN, a - IN, -0.5, top, alongX, (u0, u1, y0, y1) => span(u0, u1, y0, y1, zAt - T, zAt + T, Stuff.Plaster, { outer: (swap ? 0 : 2) + (side > 0 ? 0 : 1) }));
    pierce(-d + IN + 2 * T, d - IN - 2 * T, -0.5, top, alongZ, (u0, u1, y0, y1) => span(xAt - T, xAt + T, y0, y1, u0, u1, Stuff.Plaster, { outer: (swap ? 2 : 0) + (side > 0 ? 0 : 1) }));
    const du = b.house ? 0 : (FACADE.doorLo + FACADE.doorHi) / 2;
    if (b.house || a >= FACADE.doorHalf) doors.push(swap ? { x: side * d, z: du, nx: side, nz: 0 } : { x: du, z: side * d, nx: 0, nz: side });
    if (!b.house && d >= FACADE.doorHalf) doors.push(swap ? { x: du, z: side * a, nx: 0, nz: side } : { x: side * a, z: du, nx: side, nz: 0 });
  }
  const ax = a - IN - 2 * T, dz = d - IN - 2 * T;

  // Stairs along the −z wall, from near the −x end toward the middle, one flight over the other.
  const run = b.house ? 0.28 : 0.3, wide = b.house ? 1 : 1.3;
  const steps = levels > 1 ? Math.ceil((floors[1] - floor0) / 0.31) : 0;
  const sx0 = b.house ? -ax + 1.05 : -6, sx1 = sx0 + steps * run, sz0 = -dz, sz1 = -dz + wide;
  const holeX = sx0 + 1.2;

  // Floors.
  span(-ax, ax, -0.5, floor0, -dz, dz, Stuff.Floor);
  for (let l = 1; l <= levels; l++) {
    const y1 = l < levels ? floors[l] : tower || b.house ? top + 0.1 : top + SLAB, y0 = l < levels ? y1 - SLAB : top;
    const stuff = l < levels ? Stuff.Floor : Stuff.Concrete;
    if (l === levels) span(-ax, ax, y0, y1, -dz, dz, stuff);
    else {
      span(-ax, ax, y0, y1, sz1, dz, stuff);
      span(-ax, holeX, y0, y1, -dz, sz1, stuff);
      span(sx1, ax, y0, y1, -dz, sz1, stuff);
      // A rail round the hole, where the next flight does not start.
      span(holeX, sx1, y1, y1 + 1, sz1, sz1 + 0.07, Stuff.Metal);
      if (l === levels - 1) span(holeX - 0.07, holeX, y1, y1 + 1, -dz, sz1 + 0.07, Stuff.Metal);
    }
  }
  for (let l = 0; l + 1 < levels; l++) {
    const lo = floors[l], rise = (floors[l + 1] - lo) / steps;
    for (let i = 0; i < steps; i++) {
      const y1 = lo + rise * (i + 1);
      span(sx0 + i * run, sx0 + (i + 1) * run, Math.max(lo - (l ? SLAB : 0), y1 - 0.42), y1, sz0, sz1, Stuff.Concrete);
    }
  }

  // Lamps on the ceilings, partitions, and things in the rooms.
  const clear = (x: number, z: number, r: number, l: number): boolean => {
    if (l === 0) for (const q of doors) {
      const qx = swap ? q.z : q.x, qz = swap ? q.x : q.z;
      if (Math.hypot(x - qx, z - qz) < r + 1.6) return false;
    }
    if (steps && x > sx0 - 1.4 - r && x < sx1 + 1.4 + r && z < sz1 + 0.5 + r) return false;
    return true;
  };
  for (let l = 0; l < levels; l++) {
    const y = floors[l], roof = l + 1 < levels ? floors[l + 1] - SLAB : top;
    const grid = b.house ? HOUSE.pitch : l ? windowPitch(b.style, b.seed).pitch : FACADE.shop;
    const gaps: { x: number; z: number }[] = [];
    // Walls across, each between two windows, a doorway in every one.
    const across: number[] = [];
    if (!tower) {
      const every = b.house ? 4 : 6.2;
      let last = -ax;
      for (let k = Math.ceil((-ax + 2.6) / grid); k * grid < ax - 2.6; k++) {
        const x = k * grid;
        if (x - last < every || (steps && x > sx0 - 1.3 && x < sx1 + 1.1)) continue;
        if (l === 0 && (b.house ? Math.abs(x) < 1.6 : x > 0.6 && x < 3.6)) continue;
        if (rand() < 0.2) continue;
        across.push(x);
        last = x;
        const g = (rand() - 0.5) * 1.1 * (dz - 1.2);
        pierce(-dz, dz, y, roof, [{ u0: g - 0.7, u1: g + 0.7, y0: y, y1: y + 2.25 }], (u0, u1, y0, y1) => span(x - 0.07, x + 0.07, y0, y1, u0, u1, Stuff.Plaster));
        gaps.push({ x, z: g });
      }
    }
    // The rooms between them; an end room may be split down the middle.
    const edges = [-ax, ...across, ax], rooms: [number, number, number, number][] = [];
    for (let i = 0; i + 1 < edges.length; i++) {
      const x0 = edges[i], x1 = edges[i + 1];
      const stair = steps > 0 && x0 < sx1 + 1.2 && x1 > sx0 - 1.2;
      const atGap = gaps.some((g) => Math.abs(g.z) < 1 && (g.x === x0 || g.x === x1));
      if (!tower && !b.house && dz > 5.5 && x1 - x0 > 4 && !stair && !atGap && rand() < 0.6) {
        const g = x0 + (x1 - x0) * (0.3 + 0.4 * rand());
        pierce(x0, x1, y, roof, [{ u0: g - 0.7, u1: g + 0.7, y0: y, y1: y + 2.25 }], (u0, u1, y0, y1) => span(u0, u1, y0, y1, -0.07, 0.07, Stuff.Plaster));
        gaps.push({ x: g, z: 0 });
        rooms.push([x0, x1, -dz, 0], [x0, x1, 0, dz]);
      } else rooms.push([x0, x1, -dz, dz]);
    }
    if (tower) {
      // Lift shafts in the middle, columns round them, a desk facing the door.
      const cx = ax * 0.38, cz = dz * 0.34;
      span(-cx, cx, y, top, -cz, cz, Stuff.Concrete);
      for (const s of [-1, 1]) for (const e of [-0.6, 0, 0.6]) span(cx * e - 0.55, cx * e + 0.55, y, y + 2.3, s > 0 ? cz : -cz - 0.03, s > 0 ? cz + 0.03 : -cz, Stuff.Metal, { show: true });
      for (const x of [-0.72, 0.72]) for (const z of [-0.68, 0.68]) box(x * ax, (y + top) / 2, z * dz, 0.32, (top - y) / 2, 0.32, Stuff.Concrete);
    }
    for (const [x0, x1, z0, z1] of rooms) {
      const w = x1 - x0, h = z1 - z0, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
      if (!tower) for (const e of w > 9 ? [-0.25, 0.25] : [0]) for (const f of h > 9 ? [-0.25, 0.25] : [0]) box(mx + e * w, roof - 0.03, mz + f * h, 0.6, 0.03, 0.12, Stuff.Lamp, { show: true });
      const taken: { x: number; z: number; r: number }[] = tower ? [{ x: 0, z: 0, r: Math.hypot(ax * 0.38, dz * 0.34) + 0.6 }] : [];
      const want = Math.min(9, Math.round((w * h) / (b.house ? 9 : 17)));
      for (let n = 0, tries = 0; n < want && tries < want * 7; tries++) {
        const kind = rand(), turn = rand() < 0.5, wall = rand();
        const [lw, lh, ld] = kind < 0.34 ? [0.8, 0.45, 0.42] : kind < 0.62 ? [0.55, 0.55, 0.55] : kind < 0.86 ? [0.85, 1, 0.22] : [1, 0.42, 0.45];
        const hx = turn ? ld : lw, hz = turn ? lw : ld, r = Math.hypot(hx, hz);
        if (w < 2 * hx + 1.6 || h < 2 * hz + 1.6) continue;
        // Shelves stand against a wall, the rest anywhere.
        const flat = kind >= 0.62 && kind < 0.86;
        let x = x0 + hx + 0.15 + rand() * (w - 2 * hx - 0.3), z = z0 + hz + 0.15 + rand() * (h - 2 * hz - 0.3);
        if (flat) {
          if (turn) x = wall < 0.5 ? x0 + hx + 0.1 : x1 - hx - 0.1;
          else z = wall < 0.5 ? z0 + hz + 0.1 : z1 - hz - 0.1;
        }
        if (!clear(x, z, r, l) || gaps.some((g) => Math.hypot(x - g.x, z - g.z) < r + 1.1) || taken.some((q) => Math.hypot(x - q.x, z - q.z) < r + q.r + 0.7)) continue;
        // A shelf across a window would be seen from the street.
        if (flat && [x0, x1].some((e) => Math.abs(e) > ax - 0.01 && Math.abs(x - e) < 0.5) && turn) continue;
        if (flat && [z0, z1].some((e) => Math.abs(e) > dz - 0.01 && Math.abs(z - e) < 0.5) && !turn) continue;
        taken.push({ x, z, r });
        n++;
        const part = (ox: number, oy: number, oz: number, px: number, py: number, pz: number, stuff: Stuff) => box(x + (turn ? oz : ox), y + oy, z + (turn ? ox : oz), turn ? pz : px, py, turn ? px : pz, stuff, { show: true });
        box(x, y + lh, z, hx, lh, hz, Stuff.Wood, { unseen: true });
        if (kind < 0.34) {
          part(0, 2 * lh - 0.03, 0, lw, 0.03, ld, Stuff.Wood);
          for (const s of [-1, 1]) part(s * (lw - 0.22), lh - 0.03, 0, 0.2, lh - 0.03, ld - 0.04, Stuff.Metal);
          part(0.1, 2 * lh + 0.2, -0.12, 0.27, 0.17, 0.02, Stuff.Dark);
          part(0.1, 2 * lh + 0.02, -0.12, 0.1, 0.02, 0.08, Stuff.Dark);
        } else if (kind < 0.62) {
          part(0, lh, 0, lw - 0.03, lh - 0.03, ld - 0.03, Stuff.Crate);
          for (const e of [-1, 1]) for (const f of [-1, 1]) {
            part(e * (lw - 0.06), lh, f * (ld - 0.06), 0.06, lh, 0.06, Stuff.Wood);
            part(0, lh + e * (lh - 0.06), f * (ld - 0.04), lw, 0.06, 0.04, Stuff.Wood);
          }
        } else if (flat) {
          for (const s of [-1, 1]) part(s * (lw - 0.02), lh, 0, 0.02, lh, ld, Stuff.Metal);
          for (let i = 0; i < 4; i++) {
            const at = 0.08 + i * 0.6;
            part(0, at, 0, lw, 0.02, ld, Stuff.Metal);
            for (const s of [-0.55, 0, 0.55]) if (rand() < 0.65) part(s * lw, at + 0.17, 0, 0.17 + 0.05 * rand(), 0.15, ld - 0.05, rand() < 0.5 ? Stuff.Crate : Stuff.Dark);
          }
        } else {
          part(0, 0.22, 0.06, lw, 0.2, ld - 0.06, Stuff.Cloth);
          part(0, 0.55, -ld + 0.1, lw, 0.3, 0.1, Stuff.Cloth);
          for (const s of [-1, 1]) part(s * (lw - 0.09), 0.36, 0, 0.09, 0.26, ld, Stuff.Cloth);
        }
      }
    }
  }
  return { boxes, levels, top, doors, floors, stairs: steps ? { x0: sx0, x1: sx1, z: (sz0 + sz1) / 2, swap } : null };
}
