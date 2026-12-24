/**
 * What a player on foot carries: weapons held in the hands, one at a time, each with its own
 * magazine and spare rounds. Distances in metres, times in seconds, angles in radians.
 */
import type { MissileSpec } from './weapons';

/** Which model, sound and way of holding it a weapon uses. */
export type ArmLook = 'rifle' | 'smg' | 'shotgun' | 'marksman' | 'machinegun' | 'pistol' | 'launcher' | 'seeker';

/** Fired off the shoulder as a tube, rather than a gun with a magazine. */
export const isTube = (look: ArmLook): boolean => look === 'launcher' || look === 'seeker';

export interface HandArm {
  id: string;
  name: string;
  /** For the row on the HUD. */
  short: string;
  look: ArmLook;
  /** Bore, mm: what it sounds like. */
  caliber: number;
  /** Keeps firing while the trigger is held. */
  auto: boolean;
  /** Rounds a second. */
  rate: number;
  mag: number;
  /** Rounds carried besides the loaded magazine. */
  spare: number;
  /** Changing the magazine with a round still in the chamber (or loading one shell), and what it takes on top once empty: the bolt. */
  reload: number;
  rack: number;
  /** Loaded a shell at a time: firing stops it, and what is in stays in. */
  shells?: boolean;
  /** Time to bring it up after switching to it, and to get the sights up to the eye. */
  draw: number;
  raise: number;
  speed: number;
  /** How fast the air slows a round: share of its speed lost per metre. */
  drag: number;
  /** Seconds a round flies before it is spent. */
  life: number;
  /** Hit points against compounds and vehicles, armour gone through (mm), burst radius. */
  damage: number;
  pen: number;
  splash: number;
  /** Share of a soldier's health one round takes to the body. */
  flesh: number;
  /** All of that out to the first distance; at the second and beyond, only this share of it is left. */
  reach: [near: number, far: number, left: number];
  /** Dispersion from the hip and through the sights, and how much each shot adds until it settles. */
  hip: number;
  aimed: number;
  bloom: number;
  /** How far a shot throws the muzzle up, and to the side at most. Held down, a gun climbs hardest at first and wanders sideways the same way every time. */
  kick: number;
  sway: number;
  /** How far the sights drift with the soldier's breathing, standing. */
  wander: number;
  /** Field of view with the sights up, degrees. */
  fov: number;
  tracerEvery: number;
  /** Shot: this many pellets leave at once, each doing what `flesh` and `damage` say. */
  pellets?: number;
  /** A telescopic sight: the view goes through it, and the weapon out of the way. */
  scope?: boolean;
  /** A rocket: size of its burst (1 is a missile warhead). */
  blast?: number;
  /** A guided missile: the round itself. Fires only once locked. */
  missile?: MissileSpec;
}

const carbine: HandArm = {
  id: 'carbine', name: 'M4 carbine', short: 'M4', look: 'rifle', caliber: 5.56, auto: true, rate: 13, mag: 30, spare: 180, reload: 2.1, rack: 0.6, draw: 0.45, raise: 0.19,
  speed: 880, drag: 0.0011, life: 1.6, damage: 2.4, pen: 6, splash: 0, flesh: 0.27, reach: [90, 350, 0.65],
  hip: 0.022, aimed: 0.0014, bloom: 0.0021, kick: 0.0064, sway: 0.0032, wander: 0.0012, fov: 40, tracerEvery: 3,
};

const smg: HandArm = {
  id: 'smg', name: 'MP7 submachine gun', short: 'MP7', look: 'smg', caliber: 4.6, auto: true, rate: 15.8, mag: 40, spare: 240, reload: 1.7, rack: 0.45, draw: 0.32, raise: 0.14,
  speed: 690, drag: 0.0019, life: 1.1, damage: 1.6, pen: 5, splash: 0, flesh: 0.21, reach: [30, 140, 0.45],
  hip: 0.012, aimed: 0.0034, bloom: 0.0011, kick: 0.0034, sway: 0.0024, wander: 0.0014, fov: 48, tracerEvery: 4,
};

const shotgun: HandArm = {
  id: 'shotgun', name: 'M870 shotgun', short: 'M870', look: 'shotgun', caliber: 18.5, auto: false, rate: 1.3, mag: 7, spare: 42, reload: 0.55, rack: 0.5, shells: true, draw: 0.5, raise: 0.2,
  speed: 400, drag: 0.006, life: 0.45, damage: 1.2, pen: 2, splash: 0, flesh: 0.17, reach: [14, 45, 0.3], pellets: 9,
  hip: 0.022, aimed: 0.017, bloom: 0, kick: 0.036, sway: 0.009, wander: 0.0014, fov: 50, tracerEvery: 99,
};

const marksman: HandArm = {
  id: 'marksman', name: 'M110 marksman rifle', short: 'M110', look: 'marksman', caliber: 7.62, auto: false, rate: 4, mag: 20, spare: 100, reload: 2.6, rack: 0.7, draw: 0.65, raise: 0.3,
  speed: 780, drag: 0.0007, life: 2.4, damage: 6, pen: 12, splash: 0, flesh: 0.55, reach: [450, 900, 0.8],
  hip: 0.05, aimed: 0.0003, bloom: 0.005, kick: 0.016, sway: 0.005, wander: 0.0019, fov: 9, tracerEvery: 99, scope: true,
};

const machinegun: HandArm = {
  id: 'machinegun', name: 'M249 machine gun', short: 'M249', look: 'machinegun', caliber: 5.56, auto: true, rate: 13.5, mag: 100, spare: 300, reload: 4.6, rack: 0.9, draw: 0.85, raise: 0.36,
  speed: 915, drag: 0.0011, life: 1.8, damage: 2.6, pen: 7, splash: 0, flesh: 0.26, reach: [120, 450, 0.7],
  hip: 0.036, aimed: 0.0026, bloom: 0.001, kick: 0.005, sway: 0.004, wander: 0.0016, fov: 44, tracerEvery: 4,
};

const pistol: HandArm = {
  id: 'pistol', name: 'M17 pistol', short: 'M17', look: 'pistol', caliber: 9, auto: false, rate: 7, mag: 17, spare: 68, reload: 1.35, rack: 0.3, draw: 0.22, raise: 0.13,
  speed: 370, drag: 0.0014, life: 1, damage: 1.4, pen: 2, splash: 0, flesh: 0.23, reach: [25, 90, 0.5],
  hip: 0.015, aimed: 0.0036, bloom: 0.0045, kick: 0.013, sway: 0.004, wander: 0.0018, fov: 52, tracerEvery: 99,
};

const at4: HandArm = {
  id: 'at4', name: 'Anti-tank launcher', short: 'Anti-tank', look: 'launcher', caliber: 84, auto: false, rate: 1, mag: 1, spare: 3, reload: 3.4, rack: 0, draw: 0.8, raise: 0.28,
  speed: 270, drag: 0, life: 5, damage: 900, pen: 460, splash: 6, flesh: 3, reach: [1e4, 1e4, 1],
  hip: 0.02, aimed: 0.0025, bloom: 0, kick: 0.03, sway: 0.008, wander: 0.0018, fov: 38, tracerEvery: 1, blast: 1,
};

const stinger: HandArm = {
  id: 'stinger', name: 'Anti-air missile', short: 'Anti-air', look: 'seeker', caliber: 70, auto: false, rate: 1, mag: 1, spare: 2, reload: 4, rack: 0, draw: 0.9, raise: 0.28,
  speed: 640, drag: 0, life: 9, damage: 500, pen: 60, splash: 5, flesh: 2, reach: [1e4, 1e4, 1],
  hip: 0, aimed: 0, bloom: 0, kick: 0.02, sway: 0.006, wander: 0.0018, fov: 40, tracerEvery: 1,
  missile: {
    name: 'Stinger', rails: [[0.22, 0.62, -0.7]], speed: 620, accel: 420, burn: 2, turn: 200, life: 9, damage: 500, radius: 5, reload: 0.5,
    lockTime: 1.6, lockRange: 2600, lockCone: 9, guidance: 'air', pen: 60, pvpScale: 1.05,
  },
};

export const ARMS = { carbine, smg, shotgun, marksman, machinegun, pistol, at4, stinger } satisfies Record<string, HandArm>;

/** What is left of a round's harm to a person after it has flown this far (a share). */
export function fade(reach: HandArm['reach'], flown: number): number {
  const [near, far, left] = reach;
  return flown <= near ? 1 : flown >= far ? left : 1 - ((1 - left) * (flown - near)) / (far - near);
}

/** How far a round fired level has fallen after `dist` metres, the air slowing it all the way. */
export function dropAt(a: Pick<HandArm, 'speed' | 'drag'>, dist: number, g: number): number {
  const k = a.drag, l = Math.min(dist, k ? 3 / k : dist);
  if (k * l < 1e-3) return 0.5 * g * (l / a.speed) ** 2;
  return (g / (2 * (k * a.speed) ** 2)) * ((Math.exp(2 * k * l) - 1) / 2 - k * l);
}

/** Thrown by hand. Distances in metres, times in seconds. */
export const GRENADES = {
  /** How fast it leaves the hand, and how much of that is upward besides where the thrower looks. */
  speed: 16,
  lift: 3.2,
  /** Time the hands are busy, and the fuse. */
  busy: 0.75,
  fuse: 3.4,
  smokeFuse: 1.8,
  /** What a bounce leaves of the speed: into the surface, and along it. */
  bounce: 0.32,
  rub: 0.62,
  frag: { damage: 230, radius: 7, pen: 6, size: 0.4 },
  /** A smoke cloud: how wide and tall it gets, how long it takes to and how long it lasts. */
  cloud: { radius: 6, height: 4.5, grow: 3, life: 26 },
};

/** Help from a medic or an engineer who is on foot close by. */
export const AID = {
  reach: 7,
  /** Nobody is treated under fire: this long after the last hit, s. */
  calm: 3,
  /** Share of full health given back each second: to people, and to vehicles that stand still. */
  heal: 0.14,
  repair: 0.045,
  slow: 2.5,
  /** A medic gets a squad's fallen soldier back on their feet in this long, s. */
  revive: 7,
};

/** Being shot at on foot. */
export const ON_FOOT = {
  /** Emplaced guns see someone standing from this far, and kneeling from this far, m. */
  spot: 340,
  spotKneeling: 190,
  /** The enemy's rounds are given as a share of an aircraft: a soldier loses this many times more. */
  frail: 12,
  /** A hit to the head does this much more. */
  head: 2.6,
  /** And one to the legs, this much of it. */
  legs: 0.75,
  /** The soldiers of a squad have this much of a player's health: a good hit from a rifle leaves them standing, two do not. */
  squadHealth: 0.5,
  /** Vehicles' guns: share of health a round takes, by its hit points. */
  fleshPerDamage: 0.075,
  /** Bursts reach this much further against someone on foot than against armour, and kill at this many hit points. */
  burstReach: 1.35,
  burstDeadly: 130,
  /** Full crates at a supply point in this long. */
  restock: 3,
};
