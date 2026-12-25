import type { MissileSpec } from '../data/weapons';
import type { SolidHit } from './colliders';

/** Why a drone came down without being set off. */
export type DroneLoss = 'battery' | 'signal' | 'truck' | 'dropped';

/** A drone in the air: how it moves, and what its pilot is told. */
export interface DroneFlight {
  vx: number;
  vy: number;
  vz: number;
  /** The way its camera faces (yaw clockwise from north). */
  yaw: number;
  /** Battery left, s, and the distance from its truck, m. */
  battery: number;
  range: number;
  /** The radio link: 1 clear, 0 gone. Ground in the way weakens it, but only distance ends it. */
  signal: number;
  /** Nothing solid stands between it and the truck, eased (1 clear, 0 masked), and when to look again. */
  clear: number;
  open: boolean;
  look: number;
  /** Its motors have stopped: it falls, and still goes off where it lands. */
  lost: DroneLoss | null;
}

/** The velocity its pilot asks for, m/s, and the way they look. */
export interface DroneStick {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

/** Slower than this it bumps along what it touches instead of going off, m/s. */
export const DRONE_BUMP = 7;
/** Its warhead must come down at least this steeply to meet a vehicle's roof, degrees. */
export const DRONE_PLUNGE = 32;
/** It climbs clear of the truck by itself for this long, s. */
const CLEAR_TIME = 0.8;
/** The picture begins to break up over this last share of the radio's reach. */
const FADE = 0.3;

export const newDrone = (yaw: number, life: number): DroneFlight => ({ vx: 0, vy: 6, vz: 0, yaw, battery: life, range: 0, signal: 1, clear: 1, open: true, look: 0, lost: null });

/** The velocity asked for by keys and view: forward goes where the camera looks, a dive adds speed. */
export function droneStick(spec: MissileSpec, yaw: number, pitch: number, fwd: number, side: number, up: number, out: DroneStick): DroneStick {
  const D = spec.drone!, cp = Math.cos(pitch), sp = Math.sin(pitch);
  const v = fwd > 0 ? spec.speed + D.dive * Math.max(0, -sp) : fwd < 0 ? -D.side : 0;
  // Backing off stays level, so a pilot who looks down and pulls back does not climb.
  const f = fwd < 0 ? 1 : cp, s = side * D.side * (fwd > 0 ? 0.6 : 1);
  out.x = Math.sin(yaw) * f * v + Math.cos(yaw) * s;
  out.z = -Math.cos(yaw) * f * v + Math.sin(yaw) * s;
  out.y = (fwd > 0 ? sp * v : 0) + up * D.climb;
  out.yaw = yaw;
  return out;
}

/** What flying a drone needs to know of the world. */
export interface DroneWorld {
  truck: { x: number; y: number; z: number; alive: boolean };
  sight: (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => boolean;
  surface: (x: number, z: number) => number;
  solids: { test(ax: number, ay: number, az: number, bx: number, by: number, bz: number, out: SolidHit): boolean } | null;
}

interface Flown {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  speed: number;
  age: number;
}

/** One step of a drone's flight. Gentle contact is absorbed here; anything harder is left for its fuse. */
export function flyDrone(m: Flown, d: DroneFlight, spec: MissileSpec, stick: DroneStick, w: DroneWorld, dt: number, hit: SolidHit): void {
  const D = spec.drone!, T = w.truck;
  d.battery = Math.max(0, d.battery - dt);
  d.range = Math.hypot(m.x - T.x, m.y - T.y, m.z - T.z);
  if ((d.look -= dt) <= 0) {
    d.look = 0.4;
    d.open = w.sight(m.x, m.y, m.z, T.x, T.y + 2.5, T.z);
  }
  d.clear += ((d.open ? 1 : 0) - d.clear) * Math.min(1, dt * 3);
  const near = Math.max(0, Math.min(1, (D.reach - d.range) / (D.reach * FADE)));
  d.signal = near * (0.72 + 0.28 * d.clear);
  if (!d.lost) d.lost = !T.alive ? 'truck' : d.battery <= 0 ? 'battery' : d.range >= D.reach ? 'signal' : null;
  if (d.lost) {
    // Dead motors: it falls, carrying on the way it was going.
    d.vy = Math.max(-45, d.vy - 9.81 * dt);
    d.vx *= Math.exp(-0.3 * dt);
    d.vz *= Math.exp(-0.3 * dt);
  } else {
    d.yaw = stick.yaw;
    const up = m.age < CLEAR_TIME ? 9 : 0;
    let ax = (stick.x * (up ? 0.3 : 1) - d.vx) * 3.2, ay = ((up ? Math.max(up, stick.y) : stick.y) - d.vy) * 4, az = (stick.z * (up ? 0.3 : 1) - d.vz) * 3.2;
    const a = Math.hypot(ax, ay, az), k = a > D.pull ? D.pull / a : 1;
    ax *= k; ay *= k; az *= k;
    d.vx += ax * dt; d.vy += ay * dt; d.vz += az * dt;
  }
  const v = Math.hypot(d.vx, d.vy, d.vz);
  if (!d.lost && v < DRONE_BUMP) {
    // Nudging a wall or settling on the ground: it stops against it.
    if (w.solids?.test(m.x, m.y, m.z, m.x + d.vx * dt * 2, m.y + d.vy * dt * 2, m.z + d.vz * dt * 2, hit)) {
      const n = d.vx * hit.nx + d.vy * hit.ny + d.vz * hit.nz;
      if (n < 0) { d.vx -= hit.nx * n * 1.2; d.vy -= hit.ny * n * 1.2; d.vz -= hit.nz * n * 1.2; }
    }
    const floor = w.surface(m.x, m.z) + 0.35;
    if (floor > 0.45 && m.y + d.vy * dt < floor) {
      m.y = floor;
      d.vy = Math.max(0, d.vy);
    }
  }
  m.x += d.vx * dt; m.y += d.vy * dt; m.z += d.vz * dt;
  m.speed = Math.hypot(d.vx, d.vy, d.vz);
  if (m.speed > 0.5) {
    m.dx = d.vx / m.speed; m.dy = d.vy / m.speed; m.dz = d.vz / m.speed;
  }
}

/** The chance that one round from a compound's gun hits a drone: near, slow and high is worst. */
export function droneRisk(gun: 'mg' | 'aaa', dist: number, range: number, speed: number, height: number): number {
  const near = Math.max(0, 1 - dist / range);
  return (gun === 'aaa' ? 0.034 : 0.016) * near * (speed > 24 ? 0.5 : 1) * (height < 9 ? 0.5 : 1);
}
/** How far off guns notice something this small, m. */
export const DRONE_SEEN = { mg: 550, aaa: 800 } as const;
