import type { VehicleKind } from '../data/vehicles';
import { AIRFIELD, GARAGE, SUPPLY } from '../data/weapons';
import { airfieldOutside, runwayEnds, runwayNumber, type Airfield, type Garage } from './bases';
import { compoundsNear } from './compounds';
import { hash2, rng } from './rng';
import type { World } from './world';

/**
 * Supply points: places where a ground crew repairs, refuels and rearms. Each serves
 * one kind of vehicle:
 *
 *   helicopters   a painted apron in a cleared field (and the helipad they started from)
 *   jets          the arming pad at either end of a runway
 *   ground        a motor pool's apron, or a roadside fuel point
 *
 * Some are also where that kind of vehicle starts (`spawn`): helipads, air bases'
 * runways and motor pools. Get inside the zone and stay put to be served. Placement is
 * a pure function of the seed.
 */

/** What stands at a supply point, for drawing it. */
export type SupplyStyle = 'field' | 'heliport' | 'runway' | 'garage' | 'fuel';

export interface SupplySite {
  /** Stable key: the generation cell, base or runway end (or 'home'). */
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
  /** Three.js rotation about y of the layout (field aprons). */
  yaw: number;
  /** The game heading it faces: a runway end's take-off direction, a garage's doors. */
  heading: number;
  /** The kind of vehicle the crew here serves. */
  serves: VehicleKind;
  style: SupplyStyle;
  /** Vehicles of that kind can also start here. */
  spawn: boolean;
  /** Get within this distance of the centre to be served. */
  r: number;
  /** A runway end: how much the runway rises per metre along `heading`. */
  grade?: number;
  /** Multiplayer: only this team's vehicles are served. */
  team?: 0 | 1;
}

/** The arming pads at both ends of a runway. */
export function runwaySites(a: Airfield): SupplySite[] {
  return runwayEnds(a).map(([x, z, heading, y], k) => ({
    id: `${a.id}:${k}`,
    name: `${a.name} · runway ${runwayNumber(heading)}`,
    x, z, y, yaw: -heading, heading,
    serves: 'jet', style: 'runway', spawn: a.base, r: AIRFIELD.zoneRadius, team: a.team,
    // The second end looks back up the runway: its slope the other way.
    grade: k === 0 ? a.grade : -a.grade,
  }));
}

/** A motor pool's apron or a fuel point. */
export function garageSite(g: Garage): SupplySite {
  return {
    id: g.id, name: g.name, x: g.x, z: g.z, y: g.y, yaw: -g.heading, heading: g.heading,
    serves: 'ground', style: g.pool ? 'garage' : 'fuel', spawn: g.pool, r: g.pool ? GARAGE.poolRadius : GARAGE.fuelRadius, team: g.team,
  };
}

const NAMES = ['Kestrel', 'Osprey', 'Heron', 'Falcon', 'Merlin', 'Harrier', 'Plover', 'Curlew', 'Swift', 'Wren', 'Raven', 'Lark', 'Petrel', 'Tern', 'Egret', 'Finch', 'Robin', 'Shrike', 'Condor', 'Kite'];

/** Level, dry, open ground away from buildings, roads and compounds? */
function siteOk(world: World, x: number, z: number): boolean {
  const h0 = world.height(x, z);
  if (h0 < 3 || h0 > 1300) return false;
  let lo = h0, hi = h0;
  for (const r of [SUPPLY.radius * 0.6, SUPPLY.radius * 1.2]) {
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const h = world.height(x + Math.cos(a) * r, z + Math.sin(a) * r);
      if (h < 1.5) return false;
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
  }
  if (hi - lo > SUPPLY.maxRelief) return false;
  if (world.density(x, z) > 0.002) return false;
  const road = world.roadAt(x, z);
  if (road && road.d < road.road!.halfWidth + SUPPLY.propRing + SUPPLY.roadClear) return false;
  for (const a of world.airfieldsNear(x, z, 3000)) if (airfieldOutside(a, x, z) < AIRFIELD.blend + 80) return false;
  if (compoundsNear(world, x, z, SUPPLY.compoundClear).length) return false;
  return true;
}

/** The supply point in generation cell (i, j), or null if the cell holds none. */
export function supplyInCell(world: World, i: number, j: number): SupplySite | null {
  const seed = world.seed ^ 0x5a99e7;
  if (hash2(i, j, seed) / 4294967296 >= SUPPLY.chance) return null;
  const rand = rng(hash2(i, j, seed + 11));
  const C = SUPPLY.cell;
  for (let t = 0; t < 8; t++) {
    const x = (i + 0.15 + rand() * 0.7) * C;
    const z = (j + 0.15 + rand() * 0.7) * C;
    if (!siteOk(world, x, z)) continue;
    const yaw = rand() * Math.PI * 2;
    return {
      id: `${i}:${j}`,
      name: `Supply ${NAMES[hash2(i, j, seed + 3) % NAMES.length]}`,
      x, z, y: Math.max(0, world.height(x, z)),
      yaw, heading: -yaw,
      serves: 'heli', style: 'field', spawn: false, r: SUPPLY.radius,
    };
  }
  return null;
}

/**
 * Every supply point within `range` of a point, for every kind of vehicle: helicopter
 * fields, runway arming pads, motor pools and fuel points. `cache` keeps generated
 * field cells between calls (airfields and garages are cached by the world).
 */
export function suppliesNear(world: World, x: number, z: number, range: number, cache?: Map<string, SupplySite | null>): SupplySite[] {
  if (world.arena) return world.arenaSupplies().filter((s) => Math.hypot(s.x - x, s.z - z) <= range);
  const out: SupplySite[] = [];
  // Runway ends lie within half a runway of the centre.
  for (const a of world.airfieldsNear(x, z, range + AIRFIELD.baseLength / 2)) {
    for (const s of runwaySites(a)) if (Math.hypot(s.x - x, s.z - z) <= range) out.push(s);
  }
  for (const g of world.garagesNear(x, z, range)) out.push(garageSite(g));
  const C = SUPPLY.cell;
  for (let j = Math.floor((z - range) / C); j <= Math.floor((z + range) / C); j++) {
    for (let i = Math.floor((x - range) / C); i <= Math.floor((x + range) / C); i++) {
      const key = `${i}:${j}`;
      let site = cache?.get(key);
      if (site === undefined) {
        site = supplyInCell(world, i, j);
        cache?.set(key, site);
      }
      if (site && Math.hypot(site.x - x, site.z - z) <= range) out.push(site);
    }
  }
  return out;
}
