import { Noise2D } from './noise';
import { hash2, rng } from './rng';
import { SettlementKind, type Settlement } from './settlements';
import { smoothstep, type TerrainSample } from './terrain';

/**
 * The multiplayer battlefield: a bounded map instead of the endless world.
 *
 *   West (team A)                 river                    East (team B)
 *   airfield · base · village  ── bridges ──  city ──  village · base · airfield
 *
 * Around 7 × 7 km of fighting ground (the air boundary is wider): rolling
 * farmland and woods, a river winding north to south through the middle with
 * three bridges, a city astride it whose north-east quarter is already in ruins,
 * suburbs fading out into the fields, a village on each side, and each team's
 * base with a ground spawn, helipads and an airfield. Beyond the edge the land
 * climbs into hills, so the map closes in naturally. Everything is a pure
 * function of the seed, like the open world, so workers and every player build
 * the same map.
 */

/** Half the side of the ground battle area, and of the air boundary, m. */
export const ARENA_HALF = 3600;
export const AIR_HALF = 6500;
/** Fighter jets start this far out from the middle of the map (on their own side), m. */
export const FIGHTER_START_X = 6000;
/** Heavy aircraft start this far out from the middle of the map (on their own side), m. */
export const HEAVY_START_X = 8000;
/** Their air boundary: wider than everyone else's, so they can start out there and turn round. */
export const HEAVY_AIR_HALF = 10000;
/** Ground level of the field. */
const BASE_Y = 24;
/** River landings: half the width of the sloped part and how far it eases back into the bank either side, and how far it runs up from the middle of the river, m. */
const LANDING = { half: 32, ease: 45, reach: 95 };
/** How far from the middle each team's motor pool stands (the bases are 3 km out), and its set-back from the highway, m. */
const MOTOR_POOL_X = 2050;
const MOTOR_POOL_SET_BACK = 55;

export interface Zone {
  id: string;
  name: string;
  x: number;
  z: number;
  r: number;
}

export interface TeamBase {
  team: 0 | 1;
  name: string;
  /** Ground vehicle spawn row (centre), facing toward the enemy. */
  x: number;
  z: number;
  heading: number;
  /** Helipads (x, z, heading) and the runway (threshold x, z, heading, length, half-width). */
  pads: [number, number, number][];
  runway: { x: number; z: number; heading: number; length: number; halfWidth: number };
  /**
   * The motor pool: centre of its apron, and the heading out of its doors (toward the enemy).
   * It stands forward of the base, beside the highway toward the middle of the map, so tanks
   * and trucks do not spend minutes on the road before they reach the fighting.
   */
  garage: { x: number; z: number; heading: number };
  /** The flag (capture the flag). */
  flag: { x: number; z: number };
}

/** A road the map lays out on purpose: a polyline of control points. */
export interface ArenaRoad {
  points: [number, number][];
  highway: boolean;
}

/** A level platform (base, airfield) the terrain is cut and filled to. */
interface Flat {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  y: number;
  blend: number;
}

export class Arena {
  readonly half = ARENA_HALF;
  readonly airHalf = AIR_HALF;
  readonly heavyAirHalf = HEAVY_AIR_HALF;
  readonly settlements: Settlement[] = [];
  readonly bases: [TeamBase, TeamBase];
  readonly roads: ArenaRoad[] = [];
  /** Neutral resupply fields for helicopters. */
  readonly supplies: Zone[] = [];
  /** Neutral fuel depots for ground vehicles. */
  readonly depots: Zone[] = [];
  /** Capture points: Domination uses all three, King of the Hill the middle one. */
  readonly points: Zone[] = [];
  /** Where the river's steep banks slope down gently on both sides, for vehicles that swim: places along it (z). */
  readonly landings: number[] = [];
  /** The ruined district: a centre and radius inside the city. */
  readonly ruins: { x: number; z: number; r: number };
  private flats: Flat[] = [];
  /** Where teams start: each base and its airfield (rectangles, x0 z0 x1 z1). */
  private spawnRects: [number, number, number, number][] = [];
  private nA: Noise2D;
  private nB: Noise2D;
  private nRiver: Noise2D;
  /** River meander phase and amplitude. */
  private rp: number;
  private ra: number;

  constructor(readonly seed: number) {
    const r = rng(hash2(31, 77, seed ^ 0xa7e4a));
    this.nA = new Noise2D(hash2(5, 9, seed ^ 0xa1));
    this.nB = new Noise2D(hash2(7, 3, seed ^ 0xb2));
    this.nRiver = new Noise2D(hash2(2, 8, seed ^ 0xc3));
    this.rp = r() * 10;
    this.ra = 140 + r() * 120;

    // The city sits astride the river near the middle; villages one each side, offset north/south.
    const flip = r() < 0.5 ? 1 : -1;
    const cityZ = (r() - 0.5) * 500;
    const cityX = this.riverX(cityZ) + (r() - 0.5) * 200;
    const city = this.settlement(cityX, cityZ, 1150, SettlementKind.City, r, 'Halden');
    const villageA = this.settlement(-1900, -1500 * flip, 420, SettlementKind.Village, r, 'Westmere');
    const villageB = this.settlement(1900, 1500 * flip, 420, SettlementKind.Village, r, 'Eastholm');
    const townS = this.settlement(-700, 2500 * flip, 300, SettlementKind.Village, r, 'Southgate');
    const townN = this.settlement(800, -2500 * flip, 300, SettlementKind.Village, r, 'Northcross');
    this.settlements.push(city, villageA, villageB, townS, townN);
    // The quarter facing team B's side of the river, north-east of the centre, lies in ruins.
    this.ruins = { x: cityX + 420, z: cityZ - 380, r: 480 };

    const base = (team: 0 | 1): TeamBase => {
      const sx = team === 0 ? -1 : 1;
      const x = sx * 3000, z = (r() - 0.5) * 600;
      const rwx = sx * 4600, rwz = z + (r() - 0.5) * 800;
      this.flats.push({ x0: x - 220, z0: z - 260, x1: x + 220, z1: z + 260, y: BASE_Y + 2, blend: 120 });
      this.flats.push({ x0: rwx - 120, z0: rwz - 1100, x1: rwx + 120, z1: rwz + 1100, y: BASE_Y + 4, blend: 260 });
      this.spawnRects.push([x - 260, z - 300, x + 260, z + 300], [rwx - 160, rwz - 1150, rwx + 160, rwz + 1150]);
      return {
        team,
        name: team === 0 ? 'West base' : 'East base',
        x, z,
        heading: team === 0 ? Math.PI / 2 : -Math.PI / 2,
        pads: [[x - sx * 120, z - 140, 0], [x - sx * 120, z, 0], [x - sx * 120, z + 140, 0]],
        runway: { x: rwx, z: rwz + 900, heading: 0, length: 1800, halfWidth: 24 },
        // In front of the base's south-west (or north-east) corner, its doors toward the enemy.
        garage: { x: x - sx * 22, z: z - 180, heading: team === 0 ? Math.PI / 2 : -Math.PI / 2 },
        flag: { x: x + sx * 60, z },
      };
    };
    this.bases = [base(0), base(1)];

    // Roads: a highway across the middle through the city, two country roads north and south
    // crossing the river on their own bridges, and spurs to the villages and airfields.
    const [A, B] = this.bases;
    const rx = (z: number) => this.riverX(z);
    this.roads.push({ highway: true, points: [[A.x, A.z], [villageA.x, (villageA.z + A.z) / 2], [city.x - 700, city.z], [rx(city.z), city.z], [city.x + 700, city.z], [villageB.x, (villageB.z + B.z) / 2], [B.x, B.z]] });
    for (const zz of [-1700, 1700]) {
      this.roads.push({ highway: false, points: [[A.x + 150, A.z + zz * 0.25], [-1600, zz], [rx(zz) - 200, zz], [rx(zz) + 200, zz], [1600, zz], [B.x - 150, B.z + zz * 0.25]] });
    }
    for (const v of [villageA, villageB, townN, townS]) this.roads.push({ highway: false, points: [[v.x, v.z], [v.x * 0.6 + city.x * 0.4, v.z * 0.6 + city.z * 0.4], [city.x + Math.sign(v.x - city.x) * 500, city.z + Math.sign(v.z - city.z) * 300]] });
    for (const b of this.bases) this.roads.push({ highway: false, points: [[b.x, b.z], [(b.x + b.runway.x) / 2, (b.z + b.runway.z - 900) / 2], [b.runway.x - Math.sign(b.runway.x) * 140, b.runway.z - 900]] });

    // Each motor pool: forward along the highway from its base, set back beside the road.
    for (const b of this.bases) {
      const hw = this.roads[0].points, sx = b.team === 0 ? -1 : 1;
      // The highway's first leg out of this base (it is listed west to east).
      const [p0, p1] = b.team === 0 ? [hw[0], hw[1]] : [hw[hw.length - 1], hw[hw.length - 2]];
      const t = (Math.abs(p0[0]) - MOTOR_POOL_X) / Math.max(1, Math.abs(p0[0] - p1[0]));
      const k = Math.max(0, Math.min(0.95, t));
      const rx = p0[0] + (p1[0] - p0[0]) * k, rz = p0[1] + (p1[1] - p0[1]) * k;
      // Off to the side of the road nearer the map's middle line, clear of the verge.
      const dx = p1[0] - p0[0], dz = p1[1] - p0[1], dl = Math.hypot(dx, dz) || 1;
      let nx = -dz / dl, nz = dx / dl;
      if (nz * -Math.sign(rz || 1) < 0) { nx = -nx; nz = -nz; }
      const gx = rx + nx * MOTOR_POOL_SET_BACK, gz = rz + nz * MOTOR_POOL_SET_BACK;
      b.garage = { x: gx, z: gz, heading: b.heading };
      this.flats.push({ x0: gx - 75, z0: gz - 65, x1: gx + 75, z1: gz + 65, y: BASE_Y + 2, blend: 90 });
      this.spawnRects.push([gx - 110, gz - 100, gx + 110, gz + 100]);
      // A short spur from the highway to the apron.
      this.roads.push({ highway: false, points: [[rx, rz], [gx - sx * 40, gz]] });
    }

    // Neutral ground: helicopter resupply north and south on the river, and fuel depots for
    // the ground vehicles in the fields between.
    for (const [i, zz] of [[0, -2700], [1, 2700]] as const) this.supplies.push({ id: `sup${i}`, name: zz < 0 ? 'North field' : 'South field', x: rx(zz) + 260, z: zz, r: 55 });
    this.depots.push({ id: 'sup2', name: 'Mill fuel depot', x: -900, z: 300 * flip, r: 55 });
    this.depots.push({ id: 'sup3', name: 'Farm fuel depot', x: 900, z: -300 * flip, r: 55 });
    for (const s of [...this.supplies, ...this.depots]) this.flats.push({ x0: s.x - 60, z0: s.z - 60, x1: s.x + 60, z1: s.z + 60, y: 0, blend: 60 });

    // Landings: one on each side of the city, and two farther out, all clear of the bridges.
    const past = city.radius + 170;
    this.landings.push(-3050, -2150, city.z - past, city.z + past, 2150, 3050);

    this.points.push({ id: 'A', name: 'Alpha', x: rx(-1700) + 320, z: -1700, r: 70 });
    this.points.push({ id: 'B', name: 'Bravo', x: city.x, z: city.z, r: 80 });
    this.points.push({ id: 'C', name: 'Charlie', x: rx(1700) - 320, z: 1700, r: 70 });
  }

  private settlement(x: number, z: number, radius: number, kind: SettlementKind, r: () => number, name: string): Settlement {
    const ang = r() * Math.PI;
    const id = hash2(Math.round(x), Math.round(z), this.seed ^ 0x5e7);
    return { id, ci: 0, cj: 0, x, z, y: BASE_Y + 1, radius, kind, cos: Math.cos(ang), sin: Math.sin(ang), name, seed: id };
  }

  /** Centre line of the river at a given z. */
  riverX(z: number): number {
    return this.ra * Math.sin(z / 900 + this.rp) + 70 * this.nRiver.get(z / 600, 3.1);
  }

  /** How much of a river landing a place along the river is, 0–1. */
  private landingAlong(z: number): number {
    let k = 0;
    for (const l of this.landings) k = Math.max(k, 1 - smoothstep(LANDING.half, LANDING.half + LANDING.ease, Math.abs(z - l)));
    return k;
  }

  /** Is this the gravel of a river landing? 0–1. */
  landingAt(x: number, z: number): number {
    const k = this.landingAlong(z);
    return k > 0 ? k * (1 - smoothstep(LANDING.reach - 10, LANDING.reach + 12, Math.abs(x - this.riverX(z)))) : 0;
  }

  /** Inside the ground battle area? (`margin` widens it.) */
  inside(x: number, z: number, margin = 0): boolean {
    return Math.abs(x) <= this.half + margin && Math.abs(z) <= this.half + margin;
  }

  /** Inside (or within `margin` of) either team's base, airfield or motor pool, where vehicles start? */
  inSpawnZone(x: number, z: number, margin = 0): boolean {
    for (const [x0, z0, x1, z1] of this.spawnRects) if (x >= x0 - margin && x <= x1 + margin && z >= z0 - margin && z <= z1 + margin) return true;
    return false;
  }

  /** Inside this team's base, airfield or motor pool? (Each stands on its own side of the map.) */
  inSpawnOf(team: 0 | 1, x: number, z: number): boolean {
    return this.sideOf(x) === team && this.inSpawnZone(x, z);
  }

  /** The areas where vehicles start (x0, z0, x1, z1), for the map. */
  get spawnZones(): readonly (readonly [number, number, number, number])[] {
    return this.spawnRects;
  }

  /** Team that owns a position by side of the map (spawn halves): 0 west, 1 east. */
  sideOf(x: number): 0 | 1 {
    return x < 0 ? 0 : 1;
  }

  /**
   * Shape the natural terrain into the battlefield: rolling fields inside the area, a
   * river valley through the middle, level bases and airfields, hills beyond the edge.
   */
  shape(x: number, z: number, h: number, out: TerrainSample): number {
    const ex = Math.max(0, Math.abs(x) - this.half), ez = Math.max(0, Math.abs(z) - this.half);
    const outside = Math.hypot(ex, ez);
    let e = BASE_Y + 11 * this.nA.get(x / 1500, z / 1500) + 4 * this.nB.get(x / 430, z / 430) + 1.2 * this.nB.get(x / 90 + 17, z / 90);
    // Toward the edges the fields rise a little into low ridges.
    const edge = Math.max(Math.abs(x), Math.abs(z)) / this.half;
    e += 18 * smoothstep(0.75, 1, edge);
    // Beyond the edge: hills, then the natural land raised into a ring of high ground.
    const rim = smoothstep(0, 1600, outside);
    if (rim > 0) e = e + (Math.max(h, 0) * 0.6 + 70 + 260 * smoothstep(400, 3500, outside) - e) * rim;
    // Level pads for bases, airfields and depots.
    for (const f of this.flats) {
      const dx = Math.max(f.x0 - x, 0, x - f.x1), dz = Math.max(f.z0 - z, 0, z - f.z1);
      const d = Math.hypot(dx, dz);
      if (d < f.blend) {
        const k = 1 - smoothstep(0, f.blend, d);
        e += ((f.y || BASE_Y + 1) - e) * k;
      }
    }
    // The river: a valley, then the channel itself, all the way through.
    const d = Math.abs(x - this.riverX(z));
    const valley = 1 - smoothstep(40, 300, d);
    e += (8 - e) * valley * 0.85 * (1 - rim * 0.5);
    const channel = 1 - smoothstep(18, 38 + (LANDING.reach - 38) * this.landingAlong(z), d);
    e += (-3.5 - e) * channel;
    out.h = e;
    out.cont = Math.max(out.cont, 0.35);
    out.mountain = out.mountain * rim;
    out.river = channel;
    out.valley = valley;
    out.lake = 0;
    return e;
  }
}
