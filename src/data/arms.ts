/**
 * What a player on foot carries: weapons held in the hands, one at a time, each with its own
 * magazine and spare rounds. Distances in metres, times in seconds, angles in radians.
 */
import type { MissileSpec } from './weapons';

/** Which model, sound and way of holding it a weapon uses. */
export type ArmLook = 'rifle' | 'launcher' | 'seeker';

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

export const ARMS = { carbine, at4, stinger } satisfies Record<string, HandArm>;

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
