import { AIRFIELD, GARAGE } from '../data/weapons';
import { SETTLEMENTS } from '../data/world';
import { compoundsNear } from './compounds';
import { newRoadHit } from './roads';
import { hash2, rng } from './rng';
import type { World } from './world';

/**
 * Airfields for the jets and garages for the ground vehicles, in the open world.
 *
 * An airfield is a runway on ground levelled for it (World.sample cuts and fills the
 * terrain under it), in open country away from towns and roads. Air bases have
 * hangars and a tower and are where jets start; strips are only somewhere to land and
 * rearm. A garage stands beside a road: a motor pool (where ground vehicles start)
 * or a fuel point. Placement is a pure function of the seed, like everything else.
 *
 * Frames: `heading` is the game's (0 north, −z; clockwise). Along a heading, `u` runs
 * forward and `v` to the right.
 */

export interface Airfield {
  id: string;
  name: string;
  /** Centre of the runway, and the runway's height there. */
  x: number;
  y: number;
  z: number;
  /** Direction of the runway from its first threshold to its second. */
  heading: number;
  /** Rise per metre along the heading: the runway is graded, not always level. */
  grade: number;
  length: number;
  halfWidth: number;
  /** A full air base (jets start here), or a bare strip. */
  base: boolean;
  /** Levelled half-width beside the centre line. */
  flatHalf: number;
  /** Multiplayer: the team whose base it is. */
  team?: 0 | 1;
}

export interface Garage {
  id: string;
  name: string;
  /** Centre of the apron. */
  x: number;
  y: number;
  z: number;
  /** Out of the doors, toward the road. */
  heading: number;
  /** A motor pool (vehicles start here), or a fuel point. */
  pool: boolean;
  team?: 0 | 1;
}

/** A point `u` ahead and `v` to the right of (x, z) along `heading`. */
export function along(x: number, z: number, heading: number, u: number, v: number): [number, number] {
  const s = Math.sin(heading), c = Math.cos(heading);
  return [x + s * u + c * v, z - c * u + s * v];
}

/** (px, pz) in the frame of (x, z, heading): [ahead, right]. */
export function toLocal(x: number, z: number, heading: number, px: number, pz: number): [number, number] {
  const s = Math.sin(heading), c = Math.cos(heading), dx = px - x, dz = pz - z;
  return [dx * s - dz * c, dx * c + dz * s];
}

/** Runway designator for a take-off heading: "09", "27"… */
export function runwayNumber(heading: number): string {
  let deg = ((heading * 180) / Math.PI) % 360;
  if (deg < 0) deg += 360;
  const n = Math.round(deg / 10) || 36;
  return String(n).padStart(2, '0');
}

/** The two arming pads: [centre x, centre z, take-off heading, height], at the first threshold and then the second. */
export function runwayEnds(a: Airfield): [number, number, number, number][] {
  const d = a.length / 2 - AIRFIELD.zoneIn;
  const [x0, z0] = along(a.x, a.z, a.heading, -d, 0);
  const [x1, z1] = along(a.x, a.z, a.heading, d, 0);
  return [[x0, z0, a.heading, a.y - a.grade * d], [x1, z1, a.heading + Math.PI, a.y + a.grade * d]];
}

const graded = { d: 0, y: 0 };
/**
 * How far outside the graded area a point lies (0 inside), and the runway's level beside it,
 * for blending the ground into it. The returned object is reused.
 */
export function airfieldGrade(a: Airfield, px: number, pz: number): { d: number; y: number } {
  const [u, v] = toLocal(a.x, a.z, a.heading, px, pz);
  const U = a.length / 2 + AIRFIELD.flatEnd;
  graded.d = Math.hypot(Math.max(0, Math.abs(u) - U), Math.max(0, Math.abs(v) - a.flatHalf));
  graded.y = a.y + a.grade * Math.max(-U, Math.min(U, u));
  return graded;
}

/** How far outside the graded area a point lies (0 inside). */
export function airfieldOutside(a: Airfield, px: number, pz: number): number {
  return airfieldGrade(a, px, pz).d;
}

const AIR_NAMES = ['Ashford', 'Brackwater', 'Coldharbour', 'Dunmore', 'Elmstead', 'Fairholt', 'Glenrock', 'Highmoor', 'Ironbridge', 'Kingsfield', 'Larkhill', 'Marston', 'Northolt', 'Oakham', 'Penhallow', 'Redmere', 'Stonecross', 'Thornaby', 'Upwood', 'Westcott', 'Yarrow', 'Bramley', 'Culdrose', 'Lossie', 'Wittering'];
const GARAGE_NAMES = ['Anvil', 'Bastion', 'Citadel', 'Dagger', 'Ember', 'Forge', 'Granite', 'Hammer', 'Iron', 'Jackal', 'Keystone', 'Lancer', 'Mason', 'Nomad', 'Onyx', 'Piston', 'Quarry', 'Rampart', 'Sabre', 'Tumbler', 'Vanguard', 'Warden', 'Badger', 'Cobalt', 'Gauntlet'];

/** A name for cell (i, j) from a list of 25: no two cells in any 5 × 5 block share one. */
function cellName(names: string[], i: number, j: number, seed: number): string {
  const m = (v: number) => ((v % 5) + 5) % 5;
  return names[(m(i) * 5 + m(j) + (seed % 25)) % 25];
}

/**
 * The straight, gently sloping line the ground could be graded to for a runway here, as
 * [height at the centre, rise per metre], or null if the site will not do: dry, close
 * enough to that line everywhere, clear of towns and roads. Uses the ground before any
 * airfield (World.groundBase), so placement never depends on another airfield.
 */
function airfieldFit(world: World, x: number, z: number, heading: number, length: number, flatHalf: number): [number, number] | null {
  const h0 = world.groundBase(x, z);
  if (h0 < AIRFIELD.minHeight || h0 > AIRFIELD.maxHeight) return null;
  const U = length / 2 + AIRFIELD.flatEnd;
  const fit = (step: number, across: number[], slack: number): [number, number] | null => {
    const us: number[] = [], gs: number[] = [];
    for (let u = -U; u <= U + 1e-6; u += step) {
      for (const k of across) {
        const [px, pz] = along(x, z, heading, u, k * flatHalf);
        const g = world.groundBase(px, pz);
        if (g < 2.5) return null;
        us.push(u);
        gs.push(g);
      }
    }
    // Least squares along the runway, the slope held to the limit.
    const n = us.length;
    let su = 0, sg = 0, suu = 0, sug = 0;
    for (let i = 0; i < n; i++) {
      su += us[i];
      sg += gs[i];
      suu += us[i] * us[i];
      sug += us[i] * gs[i];
    }
    const b = Math.max(-AIRFIELD.maxGrade, Math.min(AIRFIELD.maxGrade, (n * sug - su * sg) / (n * suu - su * su)));
    const a = (sg - b * su) / n;
    for (let i = 0; i < n; i++) if (Math.abs(gs[i] - a - b * us[i]) > AIRFIELD.maxRelief + slack) return null;
    return [a, b];
  };
  // Coarse along the centre line first (cheap rejection), then the whole area.
  if (!fit(280, [0], 6)) return null;
  for (const s of world.settlements.within(x, z, U + 4000)) {
    const [u, v] = toLocal(x, z, heading, s.x, s.z);
    const d = Math.hypot(Math.max(0, Math.abs(u) - U), Math.max(0, Math.abs(v) - flatHalf));
    if (d < s.radius * SETTLEMENTS.flattenOuter + AIRFIELD.settlementClear) return null;
  }
  const line = fit(50, [-1, -0.5, 0, 0.5, 1], 0);
  if (!line) return null;
  const hit = newRoadHit();
  for (let u = -U; u <= U + 1e-6; u += 50) {
    for (const k of [-1, -0.5, 0, 0.5, 1]) {
      const [px, pz] = along(x, z, heading, u, k * flatHalf);
      if (world.roads.nearest(px, pz, hit) && hit.d < AIRFIELD.roadClear) return null;
    }
  }
  return line;
}

/** The airfield in generation cell (i, j), or null. Never on the battlefield (its bases have their own). */
export function airfieldInCell(world: World, i: number, j: number): Airfield | null {
  if (world.arena) return null;
  const seed = world.seed ^ 0xa1f1e1d;
  if (hash2(i, j, seed) / 4294967296 >= AIRFIELD.chance) return null;
  const rand = rng(hash2(i, j, seed + 5));
  const base = rand() < AIRFIELD.baseShare;
  const length = base ? AIRFIELD.baseLength : AIRFIELD.stripLength;
  const flatHalf = base ? AIRFIELD.flatHalf[0] : AIRFIELD.flatHalf[1];
  const C = AIRFIELD.cell;
  for (let t = 0; t < AIRFIELD.tries; t++) {
    // Well inside the cell, so the graded ground never reaches the next one.
    const x = (i + 0.22 + rand() * 0.56) * C;
    const z = (j + 0.22 + rand() * 0.56) * C;
    const heading = rand() * Math.PI;
    const line = airfieldFit(world, x, z, heading, length, flatHalf);
    if (!line) continue;
    const [y, grade] = line;
    const name = cellName(AIR_NAMES, i, j, seed >>> 0);
    return {
      id: `af${i}:${j}`,
      name: base ? `${name} Air Base` : `${name} airstrip`,
      x, y, z, heading, grade, length, halfWidth: AIRFIELD.halfWidth, base, flatHalf,
    };
  }
  return null;
}

/** Can a garage stand with its apron centred here, facing `heading`? Returns the apron level. */
function garageLevel(world: World, x: number, z: number, heading: number): number | null {
  const G = GARAGE;
  const h0 = world.height(x, z);
  if (h0 < 3 || h0 > 1300) return null;
  if (world.density(x, z) > 0.02) return null;
  let lo = h0, hi = h0;
  const hit = newRoadHit();
  // The apron (u from −D to D) and the building behind it.
  for (const u of [G.apronHalfD, 0, -G.apronHalfD, -G.apronHalfD - G.buildingDepth]) {
    for (const v of [-G.apronHalfW, 0, G.apronHalfW]) {
      const [px, pz] = along(x, z, heading, u, v);
      const g = world.height(px, pz);
      if (g < 1.5) return null;
      lo = Math.min(lo, g);
      hi = Math.max(hi, g);
      if (world.roads.nearest(px, pz, hit) && hit.d < hit.road!.halfWidth + 4) return null;
    }
  }
  if (hi - lo > G.maxRelief) return null;
  for (const a of world.airfieldsNear(x, z, 3000)) if (airfieldOutside(a, x, z) < AIRFIELD.blend + 60) return null;
  if (compoundsNear(world, x, z, G.compoundClear).length) return null;
  return h0;
}

/**
 * The garage in generation cell (i, j), or null: beside one of the cell's roads, facing it,
 * or where the cell has no road, on open level ground.
 */
export function garageInCell(world: World, i: number, j: number): Garage | null {
  if (world.arena) return null;
  const seed = world.seed ^ 0x6a7a6e;
  if (hash2(i, j, seed) / 4294967296 >= GARAGE.chance) return null;
  const C = GARAGE.cell, m = 0.12;
  const x0 = (i + m) * C, z0 = (j + m) * C, x1 = (i + 1 - m) * C, z1 = (j + 1 - m) * C;
  // Road points inside the cell, in a stable order whatever order the roads were generated in.
  const roads = world.roads.inRect(x0, z0, x1, z1).sort((a, b) => a.id - b.id || a.points[0].x - b.points[0].x);
  const spots: [number, number][] = [];
  roads.forEach((r, ri) => {
    for (let k = 1; k < r.points.length - 2; k++) {
      const p = r.points[k];
      if (!p.bridge && !r.points[k + 1].bridge && p.x > x0 && p.x < x1 && p.z > z0 && p.z < z1) spots.push([ri, k]);
    }
  });
  const rand = rng(hash2(i, j, seed + 9));
  const pool = rand() < GARAGE.poolShare;
  const name = cellName(GARAGE_NAMES, i, j, seed >>> 0);
  const make = (x: number, z: number, heading: number): Garage | null => {
    const y = garageLevel(world, x, z, heading);
    return y === null ? null : { id: `ga${i}:${j}`, name: pool ? `${name} motor pool` : `${name} fuel point`, x, y, z, heading, pool };
  };
  for (let t = 0; t < GARAGE.tries; t++) {
    let g: Garage | null;
    if (spots.length) {
      const [ri, k] = spots[Math.floor(rand() * spots.length)];
      const road = roads[ri], p = road.points[k];
      const side = rand() < 0.5 ? -1 : 1;
      const off = road.halfWidth + GARAGE.roadGap + GARAGE.apronHalfD;
      // Facing the road: back along the offset.
      g = make(p.x + p.nx * off * side, p.z + p.nz * off * side, Math.atan2(-p.nx * side, p.nz * side));
    } else {
      g = make(x0 + rand() * (x1 - x0), z0 + rand() * (z1 - z0), rand() * Math.PI * 2);
    }
    if (g) return g;
  }
  return null;
}
