/**
 * Armament, countermeasures and the enemy's guns. All positions are body axes
 * (+X right, +Y up, −Z forward, metres from the CG); speeds m/s, times s.
 * Damage to the player is a fraction of airframe health before the aircraft's
 * own fragility is applied; damage to compounds is in hit points.
 */
import { ARMS, type HandArm } from './arms';
import { NUKE } from './nuke';
import { OSPREY, OSPREY_ID } from './osprey';

export type V3 = [number, number, number];

export interface GunSpec {
  name: string;
  /** Bore, mm: what it sounds like. */
  caliber: number;
  /** Rounds per second. */
  rate: number;
  ammo: number;
  /** Muzzle velocity. */
  speed: number;
  /** Hit points per round, and the radius a round's burst reaches. */
  damage: number;
  splash: number;
  /** Round-to-round dispersion, radians. */
  spread: number;
  /** Barrels fire in turn. */
  muzzles: V3[];
  /** Turret travel: ± yaw and the pitch range, degrees. 180 / ±90 is free aim in every direction. */
  yawLimit: number;
  pitchMin: number;
  pitchMax: number;
  /** Every n-th round is a tracer. */
  tracerEvery: number;
  /** Armour a round goes through, mm (default: small arms, 12). */
  pen?: number;
  /** Mounted in a ground vehicle's turret: fires along its barrel (or coaxial with it). */
  onTurret?: boolean;
  /**
   * Fired from above: a round coming down at least this steeply (degrees below level) strikes a
   * ground vehicle's roof, its thinnest plate, instead of the face it came from.
   */
  plunge?: number;
  /**
   * Radar-laid: with an aircraft tracked, a round from a barrel within this many degrees of
   * the computed lead goes along the lead instead, so a gunner who is close puts rounds on it.
   */
  lead?: number;
  /** Explosive rounds: the size of each one's burst (1 ≈ a missile warhead). Each does its full damage; the flashes of a burst are drawn as one. */
  blast?: number;
  /** Guns that swivel each on its own mount: `muzzles` are then the mounts, and the barrels reach this far along the line of fire. */
  reach?: number;
}

/** A tank's main gun: one shell type at a time, a reload between shots. */
export interface ShellSpec {
  name: string;
  /** Short label for the HUD. */
  short: string;
  ammo: number;
  speed: number;
  damage: number;
  pen: number;
  /** Blast radius (high explosive), m; 0 for a solid penetrator. */
  splash: number;
}

export interface CannonSpec {
  name: string;
  reload: number;
  shells: ShellSpec[];
  spread: number;
}

/** What a bomb looks like (its model, in the rack and falling). */
export type BombKind = 'mk82' | 'mk84' | 'cbu' | 'jdam' | 'mop' | 'bomblet' | 'nuke';

/** Free-fall bombs: one type of the aircraft's bomb load. */
export interface BombSpec {
  name: string;
  /** Short label for the HUD and the stores page. */
  short: string;
  kind: BombKind;
  count: number;
  damage: number;
  radius: number;
  /** Armour a direct hit goes through, mm (default 120). */
  pen?: number;
  /** Size of its burst (1 ≈ a missile warhead; default 3). */
  blast?: number;
  /** One press lets go a stick of this many, `interval` s apart (default 1). */
  stick?: number;
  interval?: number;
  /** Release points in body axes, taken in turn (default: under each wing root). */
  from?: V3[];
  /** Time to load one at a supply point, as a share of SUPPLY.missileEvery (default 1). */
  load?: number;
  /**
   * Cluster dispenser: the case splits this high above the ground and throws `bomblets`
   * small bombs over a circle of radius `spread` round where it would have struck.
   */
  cluster?: { bomblets: number; spread: number; openAgl: number; damage: number; radius: number };
  /**
   * Satellite guidance: at release it takes the target nearest its impact point (within
   * `reach`, m) and steers for it all the way down, a moving vehicle included, with up to
   * `accel` m/s² of sideways correction.
   */
  guided?: { accel: number; reach: number };
}

/** The drone truck's launch trays, in the order they are emptied: four steps, the highest at the front, two to a step. */
export const DRONE_TRAYS: V3[] = Array.from({ length: 8 }, (_, i): V3 => {
  const step = 3 - (i >> 1);
  return [i % 2 ? 0.62 : -0.62, 1.42 - step * 0.3 + 0.17, 1.62 + step * 0.86];
});

export interface MissileSpec {
  name: string;
  /** Rails in firing order (alternate sides). Their count is the load. */
  rails: V3[];
  /** Top speed, motor acceleration and burn time. */
  speed: number;
  accel: number;
  burn: number;
  /** Largest sideways acceleration the fins can pull, m/s². */
  turn: number;
  life: number;
  damage: number;
  radius: number;
  /** Seconds between launches. */
  reload: number;
  /** Seeker: time to lock, range, and the cone around the sight line it searches, degrees. */
  lockTime: number;
  lockRange: number;
  lockCone: number;
  /**
   * How it finds its target: 'lock' (the default) locks what is under the sight, ground or air;
   * 'air' locks only aircraft (heat-seeking or radar air-to-air, and surface-to-air);
   * 'saclos' flies down the sight line for as long as the gunner holds it on the target;
   * 'drone' is flown by the player, from its own camera (see `drone`).
   */
  guidance?: 'lock' | 'air' | 'saclos' | 'drone';
  /** How a drone flies: `speed` is its fastest forward, `life` its battery. */
  drone?: {
    /** Sideways or backward, and straight up or down, m/s. */
    side: number;
    climb: number;
    /** Added to the top speed in a vertical dive, m/s. */
    dive: number;
    /** Hardest change of velocity, m/s². */
    pull: number;
    /** How far from the truck its radio reaches, m. */
    reach: number;
  };
  pen?: number;
  /** Damage to other players, as a multiple of PVP.missileDamage (default 1). */
  pvpScale?: number;
  /** Firing never empties the rails. */
  infinite?: boolean;
  /** Launchers fixed to the hull and raised this many degrees (a ground vehicle's otherwise turn with its turret). */
  elev?: number;
}

/**
 * Indirect fire: a round launched high toward a point picked on the map, not at
 * anything in sight. Ranges are scaled to the game's maps (the battlefield is
 * about 7 km across), keeping the real ratio of the closest to the farthest shot.
 */
export interface ArtilleryRound extends MissileSpec {
  /** Rounds carried. */
  count: number;
  /** Closest and farthest target, m. */
  minRange: number;
  maxRange: number;
  /** Scatter of the impact point around the aim point, m (one sigma). */
  spread: number;
  /** How high the round climbs: the aim point is raised by this share of the ground distance still to go. */
  loft: number;
}

export interface ArtillerySpec {
  rocket: ArtilleryRound;
  heavy: ArtilleryRound;
  /** Bearing the launcher must be laid within before it fires, degrees. */
  layTolerance: number;
}

/**
 * One gun of a side-firing battery (the AC-130's): every gun is laid on the sensor's line by
 * the fire-control computer, which allows for the aircraft's own motion and the round's drop.
 * One is selected at a time.
 */
export interface BatteryGun {
  name: string;
  /** Short label for the sensor display. */
  short: string;
  /** Rounds per second, rounds carried, muzzle velocity, hit points, blast radius, dispersion (rad), armour (mm). */
  rate: number;
  ammo: number;
  speed: number;
  damage: number;
  splash: number;
  spread: number;
  pen: number;
  /** Where it pokes out of the left side, body axes. */
  muzzle: V3;
  tracerEvery: number;
  /** Explosive round: the size of its burst (1 ≈ a missile warhead); 0 for ball ammunition. */
  blast: number;
  /** Sensor field of view this gun is usually laid with, degrees. */
  fov: number;
}

/**
 * The battery's arc: a gun bears on a point only out of the left side, from a little above the
 * horizon down to almost straight below (body axes: the line's leftward share must be at least
 * `side`, and its upward share at most `up`).
 */
export const BATTERY_ARC = { side: 0.3, up: 0.25 };

export interface Loadout {
  /** A vehicle that changes shape: what differs about the gun and launchers in each. */
  mounts?: Record<'heli' | 'jet' | 'ground', { gun?: Partial<GunSpec>; missile?: Partial<MissileSpec> }>;
  /** A soldier's weapons, in the order the number keys pick them. */
  arms?: HandArm[];
  /** Hand grenades: how many burst, and how many make smoke. */
  grenades?: [frag: number, smoke: number];
  /** A gunship's side-firing guns (the trigger fires the selected one). */
  battery?: BatteryGun[];
  gun?: GunSpec;
  missile?: MissileSpec;
  artillery?: ArtillerySpec;
  cannon?: CannonSpec;
  /** Bomb types carried, in the order the selector steps through them. */
  bombs?: BombSpec[];
  /** Flare cartridges carried, and how many one press of the dispenser fires. */
  flares: number;
  salvo: number;
  /** Where the dispensers sit (left and right). */
  dispensers: V3[];
  /** Flares out per dispenser tick (default 2) and seconds between ticks (default 0.14). */
  flareBurst?: number;
  flareTick?: number;
  /** Chaff bundles carried, and how many go with each salvo: a second, radar-confusing decoy. */
  chaff?: number;
  chaffSalvo?: number;
  /** A missile-warning system: fires a salvo by itself the moment a missile comes for the aircraft. */
  autoDispense?: boolean;
}

/** Chaff: base chance a bundle salvo breaks a missile's lock (on top of the flares' own roll). */
export const CHAFF = { decoy: 0.3, life: 9 };

const hellfire = (rails: V3[]): MissileSpec => ({
  name: 'Missile',
  pen: 800,
  rails,
  speed: 420,
  accel: 260,
  burn: 2.4,
  turn: 260,
  life: 13,
  damage: 600,
  radius: 22,
  reload: 0.55,
  lockTime: 0.7,
  lockRange: 5000,
  lockCone: 9,
});

export const LOADOUTS: Record<string, Loadout> = {
  scout: {
    gun: {
      name: '12.7 mm pods', caliber: 12.7, rate: 15, ammo: 900, speed: 900, damage: 7, splash: 0, spread: 0.0035,
      muzzles: [[-1.05, -0.62, -1.3], [1.05, -0.62, -1.3]], yawLimit: 180, pitchMin: -90, pitchMax: 90, tracerEvery: 3,
    },
    missile: hellfire([[-1.42, -0.62, -0.45], [1.42, -0.62, -0.45]]),
    flares: 30,
    salvo: 4,
    dispensers: [[-0.6, -0.3, 1.0], [0.6, -0.3, 1.0]],
  },
  utility: { flares: 30, salvo: 4, dispensers: [[-1.2, -0.6, 1.8], [1.2, -0.6, 1.8]] },
  medium: {
    gun: {
      name: '20 mm turret', caliber: 20, rate: 12, ammo: 750, speed: 1000, damage: 10, splash: 2, spread: 0.0035,
      muzzles: [[0, -1.24, -5.75]], yawLimit: 180, pitchMin: -90, pitchMax: 90, tracerEvery: 3,
    },
    missile: hellfire([[-2.05, -0.78, -0.55], [2.05, -0.78, -0.55], [-2.42, -0.78, -0.55], [2.42, -0.78, -0.55]]),
    flares: 60,
    salvo: 6,
    dispensers: [[-1.1, -0.5, 2.6], [1.1, -0.5, 2.6]],
  },
  heavy: { flares: 90, salvo: 6, dispensers: [[-1.9, -0.9, 4.2], [1.9, -0.9, 4.2]] },
  attack: {
    gun: {
      name: '30 mm chin turret', caliber: 30, rate: 10, ammo: 600, speed: 1050, damage: 16, splash: 3, spread: 0.003,
      muzzles: [[0, -1.05, -5.2]], yawLimit: 180, pitchMin: -90, pitchMax: 90, tracerEvery: 2,
    },
    missile: hellfire([
      [-1.2, -0.62, -0.75], [1.2, -0.62, -0.75], [-1.52, -0.62, -0.75], [1.52, -0.62, -0.75],
      [-1.2, -0.94, -0.75], [1.2, -0.94, -0.75], [-1.52, -0.94, -0.75], [1.52, -0.94, -0.75],
    ]),
    flares: 60,
    salvo: 6,
    dispensers: [[-0.6, -0.2, 3.0], [0.6, -0.2, 3.0]],
  },
  rescue: { flares: 30, salvo: 4, dispensers: [[-1.1, -0.5, 1.8], [1.1, -0.5, 1.8]] },
  gunship: {
    gun: {
      name: '30 mm chin turret', caliber: 30, rate: 10, ammo: 900, speed: 1050, damage: 16, splash: 3, spread: 0.003,
      muzzles: [[0, -1.12, -5.6]], yawLimit: 180, pitchMin: -90, pitchMax: 90, tracerEvery: 2,
    },
    // Four pylons, each a pack of six; ripples out faster than the others' single rails.
    missile: { ...hellfire(gunshipRails()), reload: 0.22 },
    flares: 90,
    salvo: 6,
    dispensers: [[-0.7, -0.2, 3.2], [0.7, -0.2, 3.2]],
  },
};

/**
 * The jets' missiles lock the way the helicopters' do: whatever sits under the sight, an
 * aircraft, a vehicle or a compound, with the same lock tone and diamond. Three times the
 * warhead of the old air-to-air round, against compounds and other players alike.
 */
const aam = (rails: V3[], range: number): MissileSpec => ({
  name: 'Missile', rails, speed: 900, accel: 520, burn: 3, turn: 420, life: 18, damage: 2100, radius: 24,
  reload: 0.6, lockTime: 1.0, lockRange: range, lockCone: 14, guidance: 'lock', pen: 300, pvpScale: 3,
});
const jetGun = (name: string, rate: number, ammo: number, damage: number, mz: V3): GunSpec => ({
  name, caliber: parseFloat(name), rate, ammo, speed: 1050, damage, splash: 1.2, spread: 0.0022, muzzles: [mz],
  yawLimit: 1.2, pitchMin: -1.2, pitchMax: 1.2, tracerEvery: 4, pen: 40,
});
const mk82 = (count: number): BombSpec => ({ name: 'Mk 82 bombs', short: 'MK82', kind: 'mk82', count, damage: 2600, radius: 34 });

/**
 * The B-52's bomb load: 84 bombs of five kinds. Sticks of Mk 82s ripple out along the track
 * (carpet bombing), the 2,000 lb Mk 84s go in pairs, cluster dispensers burst over an area,
 * GPS-guided JDAMs steer onto whatever is nearest the pipper, a vehicle on the move included,
 * and one 30,000 lb penetrator digs out anything at all.
 *
 * Every bomb has its own rack position (`from`, its centre in body axes), and the model hangs
 * it there, so the racks empty in the order the bombs fall. The bomb bay runs between the
 * main gear trucks: Mk 82 clips forward, the penetrator under two tiers of Mk 84s amidships,
 * the cluster dispensers aft. Under each wing, a beam of twelve Mk 82s inboard of the engines
 * and a beam of six JDAMs between them.
 */
export const B52_RACKS = {
  /** Stores beams: spanwise position, the wing's underside there, and their clusters' centres along the fuselage. */
  mk82Beam: { x: 5.2, y: 0.2, z: [-6.3, -4.0, -1.7, 0.6] },
  jdamBeam: { x: 14.1, y: -0.35, z: [1.4, 5.0] },
  bay: { z0: -8.3, z1: 4.3, half: 0.78, top: 0.45, doors: -1.78 },
};
/** Three bombs to a cluster on a beam: one on top, two below it, `r` the bomb's radius. */
const triple = (x: number, y: number, z: number, r: number): V3[] => [[x, y - r, z], [x - r * 1.08, y - r * 2.85, z], [x + r * 1.08, y - r * 2.85, z]];
/** Left and right in turn, so the jet stays in trim as the wings empty. */
const alternate = (left: V3[]): V3[] => left.flatMap((p): V3[] => [p, [-p[0], p[1], p[2]]]);
function b52Racks(): Record<'mk82' | 'mk84' | 'cbu' | 'jdam' | 'mop', V3[]> {
  const R = B52_RACKS;
  const wing82 = alternate(R.mk82Beam.z.flatMap((z) => triple(-R.mk82Beam.x, R.mk82Beam.y, z, 0.137)));
  const wingJdam = alternate(R.jdamBeam.z.flatMap((z) => triple(-R.jdamBeam.x, R.jdamBeam.y, z, 0.235)));
  // Forward bay: four columns of seven Mk 82s (27 of the 28 places filled), bottom row first.
  const bay82: V3[] = [];
  for (let row = 0; row < 7 && bay82.length < 27; row++) {
    for (const x of [-0.5, -0.17, 0.17, 0.5]) if (bay82.length < 27) bay82.push([x, -1.5 + row * 0.29, -7.05]);
  }
  // Amidships: two tiers of Mk 84s, two abreast and two deep, over the penetrator.
  const mk84: V3[] = [];
  for (const y of [-0.62, -0.1]) for (const z of [-3.55, -0.1]) for (const x of [-0.33, 0.33]) mk84.push([x, y, z]);
  // Aft: three columns of four dispensers.
  const cbu: V3[] = [];
  for (const y of [-1.48, -0.98, -0.48, 0.02]) for (const x of [-0.46, 0, 0.46]) cbu.push([x, y, 2.95]);
  return { mk82: [...wing82, ...bay82], mk84, cbu, jdam: wingJdam, mop: [[0, -1.3, -1.85]] };
}
const RACK = b52Racks();
const b52Bombs: BombSpec[] = [
  { name: 'Mk 82 · stick of 6', short: 'MK82', kind: 'mk82', count: 51, damage: 2600, radius: 34, stick: 6, interval: 0.13, load: 0.15, from: RACK.mk82 },
  { name: 'Mk 84 2,000 lb', short: 'MK84', kind: 'mk84', count: 8, damage: 6200, radius: 58, blast: 4.4, pen: 380, stick: 2, interval: 0.3, load: 0.5, from: RACK.mk84 },
  {
    name: 'CBU-87 cluster', short: 'CBU87', kind: 'cbu', count: 12, damage: 400, radius: 12, blast: 1, stick: 2, interval: 0.25, load: 0.3, from: RACK.cbu,
    cluster: { bomblets: 32, spread: 95, openAgl: 320, damage: 480, radius: 13 },
  },
  { name: 'GBU-31 JDAM', short: 'JDAM', kind: 'jdam', count: 12, damage: 5600, radius: 52, blast: 4, pen: 300, load: 0.5, from: RACK.jdam, guided: { accel: 7, reach: 450 } },
  { name: 'GBU-57 MOP 30,000 lb', short: 'MOP', kind: 'mop', count: 1, damage: 26000, radius: 125, blast: 6.5, pen: 3000, load: 3, from: RACK.mop },
];

/**
 * The admin special: a B53 on the bay's strongest rack, amidships, where the Mk 84s and the
 * penetrator hang otherwise. It is not one of the B-52's usual bombs, so `LOADOUTS` leaves it
 * out; `nukeLoadout` puts it aboard once its password has been given.
 */
export const NUKE_BOMB: BombSpec = {
  name: 'B53 nuclear bomb', short: 'B53', kind: 'nuke', count: 1, damage: 1e6, radius: NUKE.kill, blast: 7, pen: 1e5, load: 20, from: [[0, -1.02, -1.85]],
};
/** The bombs that come off to make room for it. */
const NUKE_REPLACES: BombKind[] = ['mk84', 'mop'];
export function nukeLoadout(l: Loadout): Loadout {
  return l.bombs ? { ...l, bombs: [...l.bombs.filter((b) => !NUKE_REPLACES.includes(b.kind)), NUKE_BOMB] } : l;
}

Object.assign(LOADOUTS, {
  f16: {
    gun: jetGun('20 mm M61', 100, 510, 14, [-0.7, 0.4, -4.6]),
    missile: aam([[-5, -0.22, -0.4], [5, -0.22, -0.4], [-3.9, -0.22, -0.7], [3.9, -0.22, -0.7]], 6000),
    bombs: [mk82(2)],
    flares: 60, salvo: 6, dispensers: [[-0.8, -0.4, 4], [0.8, -0.4, 4]],
  },
  f22: {
    gun: jetGun('20 mm M61', 100, 480, 14, [1.1, 0.5, -3.2]),
    missile: aam([[-6.8, -0.22, -0.4], [6.8, -0.22, -0.4], [-5.7, -0.22, -0.7], [5.7, -0.22, -0.7], [-4.6, -0.22, -1], [4.6, -0.22, -1]], 12000),
    bombs: [mk82(2)],
    flares: 60, salvo: 6, dispensers: [[-1, -0.4, 5], [1, -0.4, 5]],
  },
  f35: {
    gun: jetGun('25 mm GAU-22', 55, 180, 22, [-0.8, 0.5, -3.2]),
    missile: aam([[-5.3, -0.22, -0.4], [5.3, -0.22, -0.4], [-4.2, -0.22, -0.7], [4.2, -0.22, -0.7]], 9000),
    bombs: [mk82(4)],
    flares: 60, salvo: 6, dispensers: [[-0.9, -0.4, 4.5], [0.9, -0.4, 4.5]],
  },
  a10: {
    gun: {
      name: '30 mm GAU-8', caliber: 30, rate: 65, ammo: 1174, speed: 1010, damage: 30, splash: 2.2, spread: 0.0028, muzzles: [[0, -0.62, -8.45]],
      yawLimit: 1.6, pitchMin: -1.8, pitchMax: 1.6, tracerEvery: 5, pen: 70, plunge: 12,
    },
    // Mavericks: made for tanks. Slow and wide in the turn, so a poor shot at anything that flies.
    missile: {
      name: 'AGM-65', rails: [[-4.55, -0.98, -0.5], [4.55, -0.98, -0.5], [-5.15, -0.94, -0.45], [5.15, -0.94, -0.45]], speed: 380, accel: 260, burn: 3.5, turn: 70, life: 22, damage: 2300, radius: 20,
      reload: 1, lockTime: 1.1, lockRange: 6000, lockCone: 10, guidance: 'lock', pen: 800,
    },
    bombs: [mk82(6)],
    flares: 240, salvo: 8, dispensers: [[-8.5, -0.1, 1.6], [8.5, -0.1, 1.6], [-2.6, -0.8, 2.2], [2.6, -0.8, 2.2]],
  },
  b52: {
    bombs: b52Bombs,
    // Big buckets along the fuselage and in the tail: a long burst of decoys per press.
    flares: 192, salvo: 12, dispensers: [[-1.6, -1.2, 8], [1.6, -1.2, 8], [-1.1, -0.6, 20], [1.1, -0.6, 20]],
  },
  ac130: {
    battery: [
      {
        name: '105 mm M102 howitzer', short: '105', rate: 0.42, ammo: 100, speed: 490, damage: 2400, splash: 30, spread: 0.0012,
        pen: 180, muzzle: [-2.45, -0.85, 7.4], tracerEvery: 1, blast: 2.3, fov: 22,
      },
      {
        name: '40 mm L/60 Bofors', short: '40', rate: 2, ammo: 256, speed: 880, damage: 260, splash: 9, spread: 0.0016,
        pen: 70, muzzle: [-2.4, -0.8, 4.6], tracerEvery: 1, blast: 1.05, fov: 14,
      },
      {
        name: '25 mm GAU-12 Gatling', short: '25', rate: 30, ammo: 3000, speed: 1040, damage: 30, splash: 3.5, spread: 0.0028,
        pen: 40, muzzle: [-2.28, -1.15, -6.8], tracerEvery: 3, blast: 0.4, fov: 9,
      },
      {
        name: 'Twin 7.62 mm miniguns', short: '7.62', rate: 100, ammo: 9000, speed: 860, damage: 7, splash: 0.8, spread: 0.004,
        pen: 14, muzzle: [-2.3, -1.25, -3.6], tracerEvery: 5, blast: 0, fov: 9,
      },
    ],
    // Pods down both sides of the fuselage and under the tail: a salvo is a cascade of forty flares
    // thrown out and up in the "angel wings", with chaff, and the warning system fires one by itself.
    flares: 600, salvo: 40, flareBurst: 6, flareTick: 0.07, chaff: 300, chaffSalvo: 20, autoDispense: true,
    dispensers: [
      [-2.2, -1.2, 3.5], [2.2, -1.2, 3.5], [-2.25, -0.6, 7.5], [2.25, -0.6, 7.5],
      [-2.0, 0.6, 10.5], [2.0, 0.6, 10.5], [-2.3, -1.6, -1.5], [2.3, -1.6, -1.5],
      [-1.0, 0.2, 13.2], [1.0, 0.2, 13.2],
    ],
  },
  mbt: {
    cannon: {
      name: '120 mm gun', reload: 6.5, spread: 0.0006,
      shells: [
        { name: 'APFSDS', short: 'AP', ammo: 26, speed: 1650, damage: 950, pen: 620, splash: 0 },
        { name: 'HEAT-MP', short: 'HE', ammo: 14, speed: 1140, damage: 650, pen: 480, splash: 8 },
      ],
    },
    gun: {
      name: '7.62 mm coax', caliber: 7.62, rate: 14, ammo: 2400, speed: 850, damage: 4, splash: 0, spread: 0.003,
      muzzles: [[0.45, 0, -2]], yawLimit: 0, pitchMin: 0, pitchMax: 0, tracerEvery: 4, pen: 8, onTurret: true,
    },
    flares: 0, salvo: 0, dispensers: [],
  },
  ifv: {
    gun: {
      name: '25 mm M242', caliber: 25, rate: 3.4, ammo: 900, speed: 1100, damage: 26, splash: 1.5, spread: 0.0015,
      muzzles: [[0, 0, 0]], yawLimit: 0, pitchMin: 0, pitchMax: 0, tracerEvery: 2, pen: 65, onTurret: true,
    },
    missile: {
      name: 'TOW', rails: [[-1.7, 1.4, 0.3], [-1.7, 1.8, 0.3]], speed: 300, accel: 300, burn: 1.5, turn: 160, life: 16,
      damage: 1100, radius: 7, reload: 9, lockTime: 0.1, lockRange: 3750, lockCone: 4, guidance: 'saclos', pen: 850,
    },
    flares: 0, salvo: 0, dispensers: [],
  },
  lav: {
    gun: {
      name: '25 mm M242', caliber: 25, rate: 3.4, ammo: 630, speed: 1100, damage: 26, splash: 1.5, spread: 0.0015,
      muzzles: [[0, 0, 0]], yawLimit: 0, pitchMin: 0, pitchMax: 0, tracerEvery: 2, pen: 65, onTurret: true,
    },
    flares: 0, salvo: 0, dispensers: [],
  },
  spaa: {
    gun: {
      // Two six-barrel rotary guns: a wall of lighter rounds, laid by the radar onto the lead.
      name: '20 mm rotary', caliber: 20, rate: 50, ammo: 2400, speed: 1100, damage: 11, splash: 3, spread: 0.003,
      muzzles: [[-1.25, 0, 0], [1.25, 0, 0]], yawLimit: 0, pitchMin: 0, pitchMax: 0, tracerEvery: 3, pen: 45, onTurret: true, lead: 4,
    },
    flares: 0, salvo: 0, dispensers: [],
  },
  samtruck: {
    missile: {
      name: 'Radar SAM', rails: Array.from({ length: 8 }, (_, i): V3 => [i % 2 ? 1.05 : -1.05, 2.2, -1]),
      speed: 1000, accel: 650, burn: 2.6, turn: 520, life: 14, damage: 750, radius: 16, reload: 1.2,
      lockTime: 1.4, lockRange: 9000, lockCone: 10, guidance: 'air', pen: 30,
    },
    flares: 0, salvo: 0, dispensers: [],
  },
  rocket: {
    artillery: {
      layTolerance: 2.5,
      rocket: {
        name: 'Guided rocket', count: 6, rails: [[-0.3, 0.3, 0], [0, 0.3, 0], [0.3, 0.3, 0], [-0.3, 0, 0], [0, 0, 0], [0.3, 0, 0]],
        speed: 650, accel: 260, burn: 5, turn: 300, life: 45, damage: 2200, radius: 28, reload: 0.55,
        lockTime: 0, lockRange: 0, lockCone: 0, pen: 250, pvpScale: 2.4,
        minRange: 2000, maxRange: 9000, spread: 18, loft: 0.75,
      },
      heavy: {
        name: 'Heavy missile', count: 1, rails: [[0, 0.15, 0]],
        speed: 820, accel: 300, burn: 6, turn: 520, life: 45, damage: 7000, radius: 60, reload: 2,
        lockTime: 0, lockRange: 0, lockCone: 0, pen: 800, pvpScale: 4,
        minRange: 4000, maxRange: 9000, spread: 4, loft: 1.0,
      },
    },
    flares: 0, salvo: 0, dispensers: [],
  },
  drone: {
    missile: {
      name: 'Attack drone', rails: DRONE_TRAYS,
      speed: 36, accel: 0, burn: 0, turn: 0, life: 90, damage: 700, radius: 7, reload: 3,
      lockTime: 0, lockRange: 0, lockCone: 0, guidance: 'drone', pen: 520, pvpScale: 1.5,
      drone: { side: 18, climb: 13, dive: 14, pull: 24, reach: 2600 },
    },
    flares: 0, salvo: 0, dispensers: [],
  },
  repair: {
    gun: {
      name: '.50 cal M2', caliber: 12.7, rate: 9, ammo: 600, speed: 890, damage: 9, splash: 0, spread: 0.0035,
      muzzles: [[0, 0, 0]], yawLimit: 0, pitchMin: 0, pitchMax: 0, tracerEvery: 3, pen: 25, onTurret: true,
    },
    flares: 0, salvo: 0, dispensers: [],
  },
  humvee: {
    gun: {
      name: '.50 cal M2', caliber: 12.7, rate: 9, ammo: 600, speed: 890, damage: 9, splash: 0, spread: 0.0035,
      muzzles: [[0, 0, 0]], yawLimit: 0, pitchMin: 0, pitchMax: 0, tracerEvery: 3, pen: 25, onTurret: true,
    },
    flares: 0, salvo: 0, dispensers: [],
  },
} satisfies Record<string, Loadout>);

/** 24 rails: a 3 × 2 pack under each of four pylons, fired outside-in and left-right in turn. */
function gunshipRails(): V3[] {
  const rails: V3[] = [];
  for (const pylon of [2.62, 1.5]) {
    for (const y of [-0.62, -0.94]) {
      for (const dx of [0.3, 0, -0.3]) {
        rails.push([-(pylon + dx), y, -0.7], [pylon + dx, y, -0.7]);
      }
    }
  }
  return rails;
}

/**
 * Matches against other players: shorter reach than the open world, so nobody is locked or
 * shelled the moment they spawn. Seekers lock out to 1.5 km (2 km for the SAM truck and the
 * jets), and rocket artillery reaches about the middle of the map from its own base, not
 * the other team's.
 */
export const MATCH_RULES = {
  lockRange: 1500,
  longLockRange: 2000,
  longLock: ['samtruck', 'f16', 'f22', 'f35', 'a10', 'b52'],
  /** The admin vehicle keeps its full reach. */
  freeLock: [OSPREY_ID],
  artillery: {
    rocket: { minRange: 1000, maxRange: 4000 },
    heavy: { minRange: 2000, maxRange: 4500 },
  },
  /** How long a crater lasts inside a team's base or airfield, s. */
  spawnCraterLife: 20,
};

const onFoot = (arms: HandArm[], grenades: [number, number]): Loadout => ({ arms, grenades, flares: 0, salvo: 0, dispensers: [] });
LOADOUTS.rifleman = onFoot([ARMS.carbine, ARMS.at4, ARMS.stinger], [2, 1]);
LOADOUTS.medic = onFoot([ARMS.smg, ARMS.pistol], [1, 3]);
LOADOUTS.engineer = onFoot([ARMS.shotgun, ARMS.at4, ARMS.pistol], [2, 1]);
LOADOUTS.marksman = onFoot([ARMS.marksman, ARMS.pistol], [1, 1]);
LOADOUTS.gunner = onFoot([ARMS.machinegun, ARMS.pistol], [2, 1]);

/** The loadout as it is in a match (see MATCH_RULES); the open world's is unchanged. */
export function matchLoadout(id: string, l: Loadout): Loadout {
  const out: Loadout = { ...l };
  if (l.missile && l.missile.guidance !== 'saclos' && !MATCH_RULES.freeLock.includes(id)) {
    const reach = MATCH_RULES.longLock.includes(id) ? MATCH_RULES.longLockRange : MATCH_RULES.lockRange;
    out.missile = { ...l.missile, lockRange: Math.min(l.missile.lockRange, reach) };
  }
  if (l.artillery) {
    const A = MATCH_RULES.artillery;
    out.artillery = {
      ...l.artillery,
      rocket: { ...l.artillery.rocket, ...A.rocket },
      heavy: { ...l.artillery.heavy, ...A.heavy },
    };
  }
  return out;
}

/**
 * The admin Osprey: four miniguns on two arms, whose rounds each burst like the gunship's
 * 105 mm howitzer (same damage, blast and armour figures), and missiles that never run out.
 */
const HOWITZER = LOADOUTS.ac130.battery![0];
const guns = (y: number): V3[] => [-1, 1].flatMap((s): V3[] => [[s * (OSPREY.arm.x - 0.2), y, OSPREY.arm.z], [s * (OSPREY.arm.x + 0.2), y, OSPREY.arm.z]]);
const tubes = [0.16, -0.16].flatMap((y) => [-0.15, 0.15].flatMap((x) => [-1, 1].map((s): V3 => [s * (OSPREY.pod.x + x), OSPREY.pod.y + y, OSPREY.pod.z])));
LOADOUTS[OSPREY_ID] = {
  gun: {
    name: '4× howitzer miniguns', caliber: 30, rate: 100, ammo: 999_999, speed: 1100,
    damage: HOWITZER.damage, splash: HOWITZER.splash, pen: HOWITZER.pen, blast: HOWITZER.blast,
    spread: 0.0045, muzzles: guns(OSPREY.arm.y - OSPREY.arm.len), reach: OSPREY.arm.reach, yawLimit: 180, pitchMin: -90, pitchMax: 90, tracerEvery: 2,
  },
  missile: {
    ...aam(tubes, 6900),
    name: 'Endless seekers', infinite: true, reload: 0.18, lockTime: 0.45, lockCone: 16, pen: 800,
  },
  flares: 600, salvo: 10, dispensers: [[-1.2, -0.6, 5.5], [1.2, -0.6, 5.5]], chaff: 120, chaffSalvo: 4, autoDispense: true,
  mounts: {
    heli: {},
    jet: {},
    ground: {
      gun: { onTurret: true, muzzles: guns(OSPREY.arm.y + OSPREY.arm.len) },
      missile: { elev: OSPREY.pod.raise },
    },
  },
};

/** Every bomb aboard, of every type. */
export function bombCount(l: Loadout): number {
  return (l.bombs ?? []).reduce((n, b) => n + b.count, 0);
}

/** One-line summary for the menu. */
export function armamentText(id: string): string {
  const l = LOADOUTS[id];
  if (!l) return '—';
  if (l.arms) return l.arms.map((a) => a.name).join(' · ');
  const parts: string[] = [];
  if (l.gun) parts.push(l.gun.name);
  if (l.missile) parts.push(l.missile.guidance === 'drone' ? `${l.missile.rails.length} attack drones` : l.missile.infinite ? 'endless missiles' : `${l.missile.rails.length} missiles`);
  if (l.artillery) parts.push(`${l.artillery.rocket.count} rockets`, `${l.artillery.heavy.count} heavy missile`);
  if (l.bombs) parts.push(`${bombCount(l)} bombs`);
  if (l.battery) parts.push(...l.battery.map((g) => `${g.short} mm`.replace('7.62 mm', '2× 7.62 mm')));
  if (l.flares) parts.push(`${l.flares} flares`);
  if (l.chaff) parts.push(`${l.chaff} chaff`);
  return parts.join(' · ');
}

export interface EnemyGun {
  range: number;
  speed: number;
  rate: number;
  burstMin: number;
  burstMax: number;
  pauseMin: number;
  pauseMax: number;
  damage: number;
  spread: number;
  /** Aim error per burst: a base and a part that grows with the target's speed (per m/s). */
  bias: number;
  biasPerSpeed: number;
  /** Rounds burst near the target (flak) inside this distance. 0 = solid shot. */
  proximity: number;
  /** Slew rate of the mount, rad/s. */
  slew: number;
}

/**
 * Pilot against pilot. The shooter's game decides hits on what it sees and tells
 * the target, whose game applies the damage (scaled by its own aircraft's fragility).
 * Damage is a fraction of a full airframe.
 */
export const PVP = {
  /**
   * Airframe damage per point of a gun's compound damage: a 30 mm round (16) takes about 6.4 %,
   * so a couple of seconds on target brings an aircraft down. Guns are the main PvP weapon.
   */
  gunScale: 0.004,
  /** Tank shells and bombs: hit points to airframe (or hull) fraction. */
  shellScale: 0.0012,
  /** Anti-tank missiles (penetration 500 mm or more) hit this much harder. */
  heavyMissile: 2.6,
  /** Chance a gun hit takes out the tail rotor. */
  gunCrit: 0.05,
  /**
   * A missile bursting right on an aircraft; less the further off it passes. It takes a few to
   * bring a pilot down (three on the Wasp, five or six on the armoured gunships).
   */
  missileDamage: 0.35,
  missileCrit: 0.08,
  /** Proximity fuse radius, m: it has to get close, but when it does it counts. */
  fuse: 6,
  /** Base chance a missile chasing a pilot takes a flare they drop (rolled at most every 0.7 s; see FLARES). */
  decoy: 0.4,
  /** Hits are summed and sent this often, s. */
  hitBatch: 0.1,
  /** The largest single hit message a game accepts. */
  maxHit: 1.2,
  /** A hit counts toward a kill for this long, s. */
  killCredit: 15,
  /** Closing speed above which touching another aircraft wrecks you, m/s; any contact with a turning rotor does too. */
  crashSpeed: 6,
  /** No collisions for this long after a spawn, s. */
  spawnGrace: 5,
  /** Pilots within this range get a marker over their aircraft, m. */
  markerRange: 3000,
};

/**
 * How a missile's seeker follows an aircraft (an aircraft, not a compound: missiles fired
 * at the ground keep their full accuracy). The seeker sees the target late, the fins pull
 * less, and a target that swings far off the missile's nose is lost, so a hard, well-timed
 * break or flip in the last second or two can make it miss. Flares remain the sure answer.
 */
/**
 * Flares only lower the odds. A salvo is weighed once per missile; what it is
 * worth depends on how far the missile still has to fly (a seeker already
 * filled by the target ignores a flare at the last moment) and on aspect (a
 * missile coming from behind sees the hot exhaust and is harder to fool). A
 * seduced missile keeps looking: while the real aircraft stays in its field
 * of view it may take it back, and does whenever the flare burns out.
 */
export const FLARES = {
  /** Closer than this the decoy chance falls away, reaching `closeScale` at 0 m. */
  closeRange: 450,
  closeScale: 0.25,
  /** Multiplier for a missile closing from directly behind (rear aspect) and head-on. */
  rearScale: 0.75,
  headScale: 1.15,
  /** How often a seduced seeker checks for the real target, s, and the chance each time. */
  recheck: 0.3,
  reacquire: 0.22,
  /** A SAM launched into fresh flares starts on one this often. */
  launchInto: 0.2,
};

export const SEEKER = {
  /**
   * The seeker's picture of the target (position, velocity and turn) lags the real one by
   * this much, s. Tuned so a steady turn or a single break is still hit, but a hard flip
   * the other way about 1 to 1.5 s before impact makes it miss (tests/game/dodge.test.ts).
   */
  lag: 0.7,
  /** Share of the fins' full turn available against an aircraft. */
  turnScale: 0.5,
  /** Off-nose angle beyond which the seeker loses the target, degrees. */
  gimbal: 45,
};

export const ENEMY = {
  mg: {
    range: 1100, speed: 820, rate: 11, burstMin: 6, burstMax: 11, pauseMin: 1.3, pauseMax: 2.6,
    damage: 0.011, spread: 0.006, bias: 0.012, biasPerSpeed: 0.00022, proximity: 0, slew: 1.6,
  } satisfies EnemyGun,
  aaa: {
    range: 1700, speed: 950, rate: 9, burstMin: 8, burstMax: 14, pauseMin: 2.0, pauseMax: 3.2,
    damage: 0.028, spread: 0.007, bias: 0.016, biasPerSpeed: 0.00025, proximity: 9, slew: 1.1,
  } satisfies EnemyGun,
  sam: {
    range: 3300,
    minRange: 280,
    /** The target must be at least this high above the ground for the seeker to see it. */
    minAgl: 14,
    lockTime: 2.4,
    reload: 9,
    speed: 390,
    accel: 210,
    burn: 2.6,
    turn: 175,
    life: 13,
    damage: 0.7,
    fuse: 6.5,
    /** Base chance one flare salvo pulls a missile off (see FLARES for what scales it). */
    decoy: 0.42,
  },
};

/** Where compounds are placed and how tough they are. */
export const COMPOUNDS = {
  /** One candidate site per cell of this size. */
  cell: 3400,
  chance: 0.55,
  /** No compound this close to the start. */
  homeClear: 4500,
  /** Away from towns and roads. */
  settlementClear: 1100,
  roadClear: 90,
  /** Steepest height change across the site, m. */
  maxRelief: 16,
  /** Load, and unload, compounds inside / outside these ranges. */
  activeRange: 7000,
  dropRange: 8000,
  /** The compound falls when its remaining strength drops to this fraction. */
  breakAt: 0.4,
  /** Share of a blast's overkill (damage past what a part could take) that counts against the whole compound. */
  structuralShare: 0.6,
  /** Seconds after it falls before the enemy moves back in and rebuilds it. */
  respawnTime: 120,
  /** It only rebuilds while the aircraft is at least this far away, so it never appears under the nose. */
  respawnClear: 1200,
};

/** Supply points: where they stand, and how quickly they patch up, refuel and rearm a landed aircraft. */
export const SUPPLY = {
  /** One candidate site per cell of this size. */
  cell: 2800,
  chance: 0.8,
  /** Keep well out of reach of every compound's guns. */
  compoundClear: 2600,
  roadClear: 30,
  /** Steepest height change across the landing area, m. */
  maxRelief: 2.2,
  /** Land within this distance of the centre to be served. */
  radius: 30,
  /** Painted apron, and where the crates and fuel stand (outside the landing zone). */
  apron: 17,
  propRing: 36,
  /** Draw sites within this range. */
  viewRange: 6000,
  /** Seconds on the ground, settled, before the crew starts work. */
  settle: 1,
  /** Fastest the aircraft may still be moving for the crew to work, m/s. */
  maxSpeed: 1.2,
  /** Health restored per second (a wreck-in-waiting is fully patched in 20 s). */
  repairRate: 0.05,
  /** Seconds to fill an empty tank, reload the gun, and the flare buckets; and per missile. */
  refuelTime: 15,
  gunTime: 10,
  flareTime: 6,
  missileEvery: 1.2,
};

/**
 * Airfields: a runway on levelled ground for the jets. Air bases (hangars, a tower)
 * are where jets start; bare strips are only for landing and rearming. Each runway
 * end has an arming pad: roll to a stop on it to be resupplied.
 */
export const AIRFIELD = {
  /** One candidate site per cell of this size. */
  cell: 10000,
  chance: 0.92,
  /** Share of airfields that are full air bases rather than strips. */
  baseShare: 0.6,
  /** Runway length (base, strip) and half-width, m. */
  baseLength: 1700,
  stripLength: 1300,
  halfWidth: 22,
  /** Ground graded beside the centre line (base, strip), beyond each end, and the blend outside that. */
  flatHalf: [150, 70] as const,
  flatEnd: 120,
  blend: 220,
  /** The runway may slope this much end to end (rise over run); the natural ground may stray this far from that slope. */
  maxGrade: 0.02,
  maxRelief: 30,
  minHeight: 4,
  maxHeight: 700,
  /** Sites tried per cell. */
  tries: 40,
  /** Away from towns and roads. */
  settlementClear: 150,
  roadClear: 60,
  /** Arming pad at each end: its centre this far in from the threshold, and its radius. */
  zoneIn: 110,
  zoneRadius: 55,
  /** Draw runways within this range. */
  viewRange: 18000,
};

/**
 * Garages beside the roads for ground vehicles: motor pools (vehicles start here)
 * and smaller fuel points. Drive onto the apron and stop to be resupplied.
 */
export const GARAGE = {
  cell: 4200,
  chance: 0.9,
  /** Share that are motor pools rather than fuel points. */
  poolShare: 0.55,
  /** Apron half-width (along the road) and half-depth, building depth and height, m. */
  apronHalfW: 30,
  apronHalfD: 17,
  buildingDepth: 16,
  buildingHeight: 8,
  /** Gap between the road's edge and the apron. */
  roadGap: 10,
  maxRelief: 4,
  /** Tries per cell, and how far from a compound. */
  tries: 24,
  compoundClear: 1500,
  /** Resupply radius: motor pool, fuel point. */
  poolRadius: 28,
  fuelRadius: 22,
  viewRange: 5000,
};
