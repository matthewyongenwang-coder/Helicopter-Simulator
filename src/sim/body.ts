import type { Attitude, Quat, Vec3 } from './math';
import type { ControlInput, EngineState, Telemetry } from './types';

/** Helicopter, fixed-wing jet, a vehicle on wheels or tracks, or a soldier on foot. */
export type BodyKind = 'heli' | 'jet' | 'ground' | 'foot';

/** Where and how a vehicle starts. */
export interface SpawnOptions {
  x: number;
  y: number; // surface height, or altitude when airborne
  z: number;
  heading?: number; // rad
  airborne?: boolean;
  speed?: number; // m/s forward when airborne
  fuelFraction?: number;
  payload?: number; // kg, defaults to the standard load
}

/**
 * What the game needs from any simulated vehicle. The helicopter fields
 * (rotor speed, autohover…) are present on every body so the shared code
 * paths stay simple; other kinds fill them with their nearest equivalent
 * (rotorN is engine speed) or leave them at rest.
 */
export interface Body {
  readonly kind: BodyKind;
  readonly pos: Vec3;
  readonly vel: Vec3;
  readonly q: Quat;
  /** Body-axis angular velocity, rad/s. */
  readonly omega: Vec3;
  readonly att: Attitude;
  readonly tel: Telemetry;
  engine: EngineState;
  /** Rotor (or engine) speed as a fraction of nominal. */
  rotorN: number;
  rotorAngle: number;
  rotorOk: boolean;
  tailRotorOk: boolean;
  readonly cmd: { wx: number; wy: number; wz: number; leverRate: number };
  readonly autohover: { engaged: boolean; active: boolean };
  brake: boolean;
  health: number;
  destroyed: boolean;
  destroyedReason: string;
  fuel: number;
  /** Soldiers aboard, kg. Helicopters feel it; it is nothing to a vehicle on the ground. */
  cargo: number;
  /** Full tanks, kg. */
  readonly fuelCapacity: number;
  /** Centre of gravity above the surface when resting, m. */
  readonly restHeight: number;
  step(dt: number, input: ControlInput): void;
  spawn(o: SpawnOptions): void;
  takeHit(amount: number, reason: string, crit?: number): void;
  repair(amount: number): void;
  /** Add fuel; returns what went in. */
  refuel(kg: number): number;
  fuelLimit(): number;
}
