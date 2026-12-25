import type { GroundData } from './vehicles';

/** A piston engine and its gearbox, as far as the ear can tell them apart. */
export interface DieselSound {
  kind: 'diesel';
  cylinders: number;
  /** One cylinder's displacement, l: a bigger one thumps deeper. */
  litres: number;
  /** Crankshaft speed idling and flat out, rpm. */
  idle: number;
  top: number;
  /** How fast each gear goes at full revs, as a fraction of the top speed. */
  gears: number[];
  level: number;
}

/** A gas turbine: no firing beat at all, a rush of exhaust with a whistle in it. */
export interface TurbineSound {
  kind: 'turbine';
  /** The whistle flat out, Hz. */
  whine: number;
  level: number;
}

export type MotorSound = DieselSound | TurbineSound;

const SIX_SPEED = [0.14, 0.22, 0.33, 0.49, 0.71, 1];
const FOUR_SPEED = [0.25, 0.42, 0.66, 1];

const MOTORS: Record<GroundData['class'], MotorSound> = {
  // Honeywell AGT1500.
  mbt: { kind: 'turbine', whine: 2500, level: 1 },
  // Cummins VTA-903, a 14.8 l V8.
  ifv: { kind: 'diesel', cylinders: 8, litres: 1.85, idle: 750, top: 2600, gears: FOUR_SPEED, level: 1.1 },
  // Detroit Diesel's 6V53T: a two-stroke, so it beats like an engine with twice its cylinders.
  lav: { kind: 'diesel', cylinders: 12, litres: 0.87, idle: 600, top: 2700, gears: SIX_SPEED, level: 0.95 },
  // A heavy truck's V8.
  spaa: { kind: 'diesel', cylinders: 8, litres: 1.6, idle: 650, top: 2200, gears: SIX_SPEED, level: 1 },
  // A big straight six.
  sam: { kind: 'diesel', cylinders: 6, litres: 1.8, idle: 700, top: 2200, gears: SIX_SPEED, level: 0.95 },
  // Caterpillar's 7.2 l straight six, as in the M142's truck.
  mlrs: { kind: 'diesel', cylinders: 6, litres: 1.2, idle: 750, top: 2500, gears: SIX_SPEED, level: 0.9 },
  // GM's 6.5 l V8: small cylinders, turning fast.
  light: { kind: 'diesel', cylinders: 8, litres: 0.81, idle: 700, top: 3400, gears: FOUR_SPEED, level: 0.75 },
  // Detroit Diesel's 8V92: another two-stroke, bigger and slower.
  repair: { kind: 'diesel', cylinders: 16, litres: 1.5, idle: 600, top: 2200, gears: SIX_SPEED, level: 1 },
  // The lighter carrier has the 8V92's smaller brother, the six-cylinder 6V92.
  drone: { kind: 'diesel', cylinders: 12, litres: 1.5, idle: 640, top: 2300, gears: SIX_SPEED, level: 0.92 },
  // The Osprey on its wheels still runs on its two turboshafts.
  apc: { kind: 'turbine', whine: 3100, level: 0.85 },
};

export const motorOf = (d: GroundData): MotorSound => MOTORS[d.class];

/** Length of one track link along the ground, m. */
export const trackPitch = (d: GroundData): number => (d.class === 'mbt' ? 0.194 : 0.152);
