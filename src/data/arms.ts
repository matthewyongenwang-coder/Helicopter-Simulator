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
  reload: number;
  /** Time to bring it up after switching to it. */
  draw: number;
  speed: number;
  /** Seconds a round flies before it is spent. */
  life: number;
  /** Hit points against compounds and vehicles, armour gone through (mm), burst radius. */
  damage: number;
  pen: number;
  splash: number;
  /** Share of a soldier's health one round takes. */
  flesh: number;
  /** Dispersion from the hip and through the sights, and how much each shot adds until it settles. */
  hip: number;
  aimed: number;
  bloom: number;
  /** How far a shot throws the muzzle up, and to the side at most. */
  kick: number;
  sway: number;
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
  id: 'carbine', name: 'M4 carbine', short: 'M4', look: 'rifle', caliber: 5.56, auto: true, rate: 12.5, mag: 30, spare: 180, reload: 2.3, draw: 0.45,
  speed: 880, life: 1.6, damage: 2.4, pen: 6, splash: 0, flesh: 0.27,
  hip: 0.02, aimed: 0.0016, bloom: 0.0022, kick: 0.0062, sway: 0.0028, fov: 40, tracerEvery: 3,
};

const smg: HandArm = {
  id: 'smg', name: 'MP7 submachine gun', short: 'MP7', look: 'smg', caliber: 4.6, auto: true, rate: 15.8, mag: 40, spare: 240, reload: 1.9, draw: 0.35,
  speed: 690, life: 1.1, damage: 1.6, pen: 4, splash: 0, flesh: 0.19,
  hip: 0.013, aimed: 0.0034, bloom: 0.0014, kick: 0.0042, sway: 0.0026, fov: 46, tracerEvery: 4,
};

const shotgun: HandArm = {
  id: 'shotgun', name: 'M870 shotgun', short: 'M870', look: 'shotgun', caliber: 18.5, auto: false, rate: 1.35, mag: 7, spare: 42, reload: 3.6, draw: 0.5,
  speed: 400, life: 0.35, damage: 1.2, pen: 2, splash: 0, flesh: 0.17, pellets: 9,
  hip: 0.03, aimed: 0.018, bloom: 0, kick: 0.034, sway: 0.009, fov: 48, tracerEvery: 99,
};

const marksman: HandArm = {
  id: 'marksman', name: 'M110 marksman rifle', short: 'M110', look: 'marksman', caliber: 7.62, auto: false, rate: 4.2, mag: 20, spare: 100, reload: 2.7, draw: 0.6,
  speed: 800, life: 2.2, damage: 6, pen: 12, splash: 0, flesh: 0.55,
  hip: 0.045, aimed: 0.0003, bloom: 0.004, kick: 0.014, sway: 0.005, fov: 9, tracerEvery: 99, scope: true,
};

const machinegun: HandArm = {
  id: 'machinegun', name: 'M249 machine gun', short: 'M249', look: 'machinegun', caliber: 5.56, auto: true, rate: 13.5, mag: 100, spare: 300, reload: 5.2, draw: 0.8,
  speed: 900, life: 1.8, damage: 2.6, pen: 7, splash: 0, flesh: 0.26,
  hip: 0.034, aimed: 0.0028, bloom: 0.0012, kick: 0.0052, sway: 0.0036, fov: 42, tracerEvery: 4,
};

const pistol: HandArm = {
  id: 'pistol', name: 'M17 pistol', short: 'M17', look: 'pistol', caliber: 9, auto: false, rate: 7.5, mag: 17, spare: 68, reload: 1.5, draw: 0.25,
  speed: 370, life: 1, damage: 1.4, pen: 2, splash: 0, flesh: 0.21,
  hip: 0.016, aimed: 0.0038, bloom: 0.004, kick: 0.012, sway: 0.004, fov: 50, tracerEvery: 99,
};

const at4: HandArm = {
  id: 'at4', name: 'Anti-tank launcher', short: 'Anti-tank', look: 'launcher', caliber: 84, auto: false, rate: 1, mag: 1, spare: 3, reload: 3.4, draw: 0.8,
  speed: 270, life: 5, damage: 900, pen: 460, splash: 6, flesh: 3,
  hip: 0.02, aimed: 0.0025, bloom: 0, kick: 0.03, sway: 0.008, fov: 38, tracerEvery: 1, blast: 1,
};

const stinger: HandArm = {
  id: 'stinger', name: 'Anti-air missile', short: 'Anti-air', look: 'seeker', caliber: 70, auto: false, rate: 1, mag: 1, spare: 2, reload: 4, draw: 0.9,
  speed: 640, life: 9, damage: 500, pen: 60, splash: 5, flesh: 2,
  hip: 0, aimed: 0, bloom: 0, kick: 0.02, sway: 0.006, fov: 40, tracerEvery: 1,
  missile: {
    name: 'Stinger', rails: [[0.22, 0.62, -0.7]], speed: 620, accel: 420, burn: 2, turn: 200, life: 9, damage: 500, radius: 5, reload: 0.5,
    lockTime: 1.6, lockRange: 2600, lockCone: 9, guidance: 'air', pen: 60, pvpScale: 1.05,
  },
};

export const ARMS = { carbine, smg, shotgun, marksman, machinegun, pistol, at4, stinger } satisfies Record<string, HandArm>;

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
  /** Vehicles' guns: share of health a round takes, by its hit points. */
  fleshPerDamage: 0.075,
  /** Bursts reach this much further against someone on foot than against armour, and kill at this many hit points. */
  burstReach: 1.35,
  burstDeadly: 130,
  /** Full crates at a supply point in this long. */
  restock: 3,
};
