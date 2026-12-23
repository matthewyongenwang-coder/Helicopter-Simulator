import { ROPE, type TroopDoor } from '../data/squads';
import type { VehicleSpec } from '../data/vehicles';
import type { Cabin, Rope } from './squads';

/**
 * A vehicle as the soldiers using its doors and ropes see it: where it is, which way it
 * points and what it is. The player's own, or another player's as it is drawn here.
 */
export interface Ride {
  x: number;
  y: number;
  z: number;
  heading: number;
  spec: VehicleSpec;
}

export const doorOf = (spec: VehicleSpec): TroopDoor => spec.door ?? { z: 0 };

/** A point beside the vehicle: metres to its right, and behind its centre. */
export function beside(r: Ride, x: number, z: number): [number, number] {
  const c = Math.cos(r.heading), s = Math.sin(r.heading);
  return [r.x + x * c - z * s, r.z + x * s + z * c];
}

/** The other way round: how far right of it, and behind its centre, a point lies. */
export function fromRide(r: Ride, wx: number, wz: number): [number, number] {
  const c = Math.cos(r.heading), s = Math.sin(r.heading), dx = wx - r.x, dz = wz - r.z;
  return [dx * c + dz * s, -dx * s + dz * c];
}

/** Which side of it a point is on: 1 right, −1 left. */
export const sideOf = (r: Ride, x: number, z: number): number => (fromRide(r, x, z)[0] < 0 ? -1 : 1);

/** The way in and out as it stands now. `side`: which side they get out on. */
export function cabinOf(ride: () => Ride, side: number): Cabin {
  return {
    toward: (px, pz) => {
      const r = ride(), d = doorOf(r.spec), w = r.spec.body.width / 2;
      const point = (x: number, z: number, door: boolean) => {
        const p = beside(r, x, z);
        return { x: p[0], z: p[1], door };
      };
      const [x, z] = fromRide(r, px, pz), s = x < 0 ? -1 : 1, off = Math.abs(x);
      if (d.ramp) {
        if (z > d.z - 0.3) return point(0, d.z, true);
        return off < w + 1 ? point(s * (w + 1.6), z, false) : point(s * (w + 1.6), d.z + 0.8, false);
      }
      return off < w + 0.4 ? point(s * (w + 1.2), z, false) : point(s * (w + 0.6), d.z, true);
    },
    exit: () => {
      const r = ride(), d = doorOf(r.spec), p = d.ramp ? beside(r, 0, d.z + 0.4) : beside(r, side * (r.spec.body.width / 2 + 0.7), d.z);
      return { x: p[0], z: p[1] };
    },
  };
}

/** Where the rope on one side hangs from. */
export function hookOf(r: Ride, side: number): [number, number] {
  const d = doorOf(r.spec);
  return d.ramp ? beside(r, side * ROPE.ramp, d.z + ROPE.out) : beside(r, side * (r.spec.body.width / 2 + ROPE.out), d.z);
}

/** What the ropes need to know of the ground. */
export interface Footing {
  stand(x: number, z: number): number;
  footing(x: number, z: number): boolean;
}

/** A rope on each side (or both out of the back) that someone could stand under. */
export function hangRopes(r: Ride, ground: Footing): Rope[] {
  return [1, -1].map((side): Rope => {
    const [x, z] = hookOf(r, side), face = doorOf(r.spec).ramp ? r.heading : r.heading - (side * Math.PI) / 2;
    return { x, y: r.y + ROPE.top, z, fx: x, fy: ground.stand(x, z), fz: z, side, out: 0, open: ground.footing(x, z), face, free: false, v: 0 };
  }).filter((o) => o.open);
}

/** The ropes hang from the doors, their feet trailing a little behind; let go, they fall and are gone. */
export function moveRopes(ropes: Rope[], r: Ride | null, ground: Footing, dt: number): void {
  for (let i = ropes.length - 1; i >= 0; i--) {
    const o = ropes[i];
    if (o.free || !r) {
      o.v += 9.81 * dt;
      o.y -= o.v * dt;
      if (o.y <= o.fy + 0.2) ropes.splice(i, 1);
      continue;
    }
    const [x, z] = hookOf(r, o.side), lag = Math.min(1, dt * 2.5);
    Object.assign(o, { x, z, y: r.y + ROPE.top, fx: o.fx + (x - o.fx) * lag, fz: o.fz + (z - o.fz) * lag });
    o.fy = ground.stand(o.fx, o.fz);
    o.out = Math.min(1, o.out + (ROPE.fall * dt) / Math.max(1, o.y - o.fy));
    o.open = ground.footing(o.fx, o.fz);
  }
}
