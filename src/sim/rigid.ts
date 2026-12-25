import type { Body, BodyKind, SpawnOptions } from './body';
import { TUNING } from '../data/tuning';
import { attitudeOf, G, Quat, Vec3, type Attitude } from './math';
import { SurfaceKind, type ControlInput, type EngineState, type Environment, type SphereContact, type SurfaceHit, type Telemetry } from './types';

export const UP = new Vec3(0, 1, 0);
export const FWD = new Vec3(0, 0, -1);
export const RIGHT = new Vec3(1, 0, 0);

/** A rigid hull sphere: body position and radius. */
export interface HullPoint {
  x: number;
  y: number;
  z: number;
  r: number;
}

export function newTelemetry(mass: number, fuel: number): Telemetry {
  return {
    time: 0, mass, airspeed: 0, groundSpeed: 0, verticalSpeed: 0, radarAlt: 0, baroAlt: 0,
    heading: 0, pitch: 0, roll: 0, yawRate: 0, rotorRpm: 0, torque: 0, collective: 0, pedal: 0, thrust: 0, power: 0,
    gLoad: 1, onGround: false, gearLoad: 0, inGroundEffect: 0, translationalLift: 0, vortexRing: 0,
    vibration: 0, fuel, fuelFraction: 1, fuelFlow: 0, health: 1, warnings: 0,
    surfaceKind: SurfaceKind.Terrain, lastImpact: 0, impactCount: 0,
  };
}

/**
 * Shared machinery for the jet and ground vehicle models: a 6-DOF rigid body
 * with force and moment accumulators, hull contact against the ground and
 * buildings, damage and fuel. Subclasses add their own forces in `forces()`.
 */
export abstract class RigidBody implements Body {
  abstract readonly kind: BodyKind;
  readonly pos = new Vec3();
  readonly vel = new Vec3();
  readonly q = new Quat();
  readonly omega = new Vec3();
  readonly att: Attitude = { heading: 0, pitch: 0, roll: 0 };
  readonly tel: Telemetry;
  engine: EngineState = 'off';
  rotorN = 0;
  rotorAngle = 0;
  rotorOk = true;
  tailRotorOk = true;
  readonly cmd = { wx: 0, wy: 0, wz: 0, leverRate: 0 };
  readonly autohover = { engaged: false, active: false };
  brake = true;
  health = 1;
  destroyed = false;
  destroyedReason = '';
  fuel: number;
  cargo = 0;
  abstract readonly fuelCapacity: number;
  abstract readonly restHeight: number;
  time = 0;

  /** World axes of the body this step. */
  protected readonly up = new Vec3();
  protected readonly fwd = new Vec3();
  protected readonly right = new Vec3();
  /** Force (world) and moment (body) accumulated this step. */
  protected readonly F = new Vec3();
  protected readonly M = new Vec3();
  protected readonly hit: SurfaceHit = { height: 0, nx: 0, ny: 1, nz: 0, kind: SurfaceKind.Terrain };
  protected readonly sc: SphereContact = { depth: 0, nx: 0, ny: 1, nz: 0 };
  protected readonly t1 = new Vec3();
  protected readonly t2 = new Vec3();
  protected readonly t3 = new Vec3();
  /** Highest contact speed this step, for impact damage. */
  protected impact = 0;
  protected hull: HullPoint[] = [];
  /** Inertia about body axes. */
  protected Ixx = 1;
  protected Iyy = 1;
  protected Izz = 1;

  constructor(public env: Environment, fuel: number, mass: number) {
    this.fuel = fuel;
    this.tel = newTelemetry(mass, fuel);
  }

  abstract mass(): number;
  protected abstract forces(dt: number, input: ControlInput): void;

  /** Box inertia for a body of these outer dimensions, scaled by `k` (mass concentrated inward). */
  protected boxInertia(m: number, length: number, width: number, height: number, k = 1): void {
    this.Ixx = (k * m * (height * height + length * length)) / 12;
    this.Iyy = (k * m * (width * width + length * length)) / 12;
    this.Izz = (k * m * (width * width + height * height)) / 12;
  }

  protected refreshAttitude(): void {
    attitudeOf(this.q, this.att);
    this.q.rotate(UP, this.up);
    this.q.rotate(FWD, this.fwd);
    this.q.rotate(RIGHT, this.right);
  }

  spawn(o: SpawnOptions): void {
    this.q.setFromHPR(o.heading ?? 0, 0, 0);
    this.omega.set(0, 0, 0);
    this.vel.set(0, 0, 0);
    this.health = 1;
    this.destroyed = false;
    this.destroyedReason = '';
    this.fuel = this.fuelCapacity * (o.fuelFraction ?? 1);
    this.cargo = 0;
    this.pos.set(o.x, o.y + this.restHeight + 0.03, o.z);
    this.refreshAttitude();
  }

  /** World position of a body point. */
  protected toWorld(bx: number, by: number, bz: number, out: Vec3): Vec3 {
    this.q.rotate(this.t3.set(bx, by, bz), out);
    return out.add(this.pos);
  }

  /** Velocity of a world-offset point r (from the CG). */
  protected pointVel(r: Vec3, out: Vec3): Vec3 {
    // ω is in body axes: rotate it to world first.
    const w = this.q.rotate(this.omega, this.t3);
    return out.set(w.y * r.z - w.z * r.y + this.vel.x, w.z * r.x - w.x * r.z + this.vel.y, w.x * r.y - w.y * r.x + this.vel.z);
  }

  /** Apply a world force at a world offset r from the CG. */
  protected applyAt(fx: number, fy: number, fz: number, r: Vec3): void {
    this.F.x += fx; this.F.y += fy; this.F.z += fz;
    // Torque r × F (world) into body axes.
    const tx = r.y * fz - r.z * fy, ty = r.z * fx - r.x * fz, tz = r.x * fy - r.y * fx;
    this.q.rotateInv(this.t2.set(tx, ty, tz), this.t2);
    this.M.x += this.t2.x; this.M.y += this.t2.y; this.M.z += this.t2.z;
  }

  /** What the hull comes to rest on at a point, into `hit`. Water holds up whatever does not sink or float for itself. */
  protected footing(x: number, z: number, y: number): void {
    this.env.surface(x, z, y, this.hit);
  }

  /** Stiff hull spheres against the ground and buildings, with friction. */
  protected hullContacts(m: number): number {
    let touching = 0;
    const k = m * 400, c = 2 * 0.6 * Math.sqrt(k * m);
    const r = this.t1, v = new Vec3();
    for (const p of this.hull) {
      this.q.rotate(this.t3.set(p.x, p.y, p.z), r);
      const wx = this.pos.x + r.x, wy = this.pos.y + r.y, wz = this.pos.z + r.z;
      let depth = 0, nx = 0, ny = 1, nz = 0;
      this.footing(wx, wz, wy);
      const d0 = this.hit.height - (wy - p.r);
      if (d0 > 0) {
        depth = d0; nx = this.hit.nx; ny = this.hit.ny; nz = this.hit.nz;
      }
      if (this.env.collide && this.env.collide(wx, wy, wz, p.r, this.sc) && this.sc.depth > depth) {
        depth = this.sc.depth; nx = this.sc.nx; ny = this.sc.ny; nz = this.sc.nz;
      }
      if (depth <= 0) continue;
      touching++;
      this.pointVel(r, v);
      const vn = v.x * nx + v.y * ny + v.z * nz;
      if (-vn > this.impact) this.impact = -vn;
      const fn = Math.max(0, k * Math.min(depth, 1.5) - c * vn);
      // Sliding friction against the tangential velocity.
      const tx = v.x - vn * nx, ty = v.y - vn * ny, tz = v.z - vn * nz;
      const tl = Math.hypot(tx, ty, tz);
      const mu = (this.destroyed ? TUNING.hull.wreckFriction : TUNING.hull.friction) * fn * Math.min(1, tl / 0.3);
      const fx = nx * fn - (tl > 1e-6 ? (tx / tl) * mu : 0);
      const fy = ny * fn - (tl > 1e-6 ? (ty / tl) * mu : 0);
      const fz = nz * fn - (tl > 1e-6 ? (tz / tl) * mu : 0);
      this.applyAt(fx, fy, fz, r);
    }
    this.hullTouching = touching;
    return touching;
  }

  private hullTouching = 0;

  step(dt: number, input: ControlInput): void {
    this.time += dt;
    this.refreshAttitude();
    const m = this.mass();
    this.F.set(0, -m * G, 0);
    this.M.set(0, 0, 0);
    this.impact = 0;
    this.hullTouching = 0;
    this.forces(dt, input);
    const before = this.vel.len(), rise = this.vel.y;
    // Integrate: linear, then Euler's equations for the rotation in body axes.
    this.vel.addScaled(this.F, dt / m);
    this.pos.addScaled(this.vel, dt);
    const w = this.omega;
    const gx = (this.Iyy - this.Izz) * w.y * w.z, gy = (this.Izz - this.Ixx) * w.z * w.x, gz = (this.Ixx - this.Iyy) * w.x * w.y;
    w.x += ((this.M.x + gx) / this.Ixx) * dt;
    w.y += ((this.M.y + gy) / this.Iyy) * dt;
    w.z += ((this.M.z + gz) / this.Izz) * dt;
    // Crumpling metal swallows a crash: a wreck leaves the ground slower than it came.
    if (this.destroyed && this.hullTouching > 0) {
      const after = this.vel.len(), hop = TUNING.hull.wreckHop;
      if (after > before && after > 1) this.vel.scale(Math.max(1, before) / after);
      if (this.vel.y > hop) this.vel.y = Math.max(hop, Math.min(this.vel.y, rise));
      w.scale(Math.exp(-TUNING.hull.wreckSpinLoss * dt));
    }
    // Bound spin so no contact can blow the integration up.
    const wl = w.len();
    if (wl > 12) w.scale(12 / wl);
    this.q.integrateBody(w.x, w.y, w.z, dt);
    if (!Number.isFinite(this.pos.x + this.pos.y + this.pos.z + this.vel.x + this.vel.y + this.vel.z)) {
      this.vel.set(0, 0, 0);
      this.omega.set(0, 0, 0);
      this.destroy('Crashed');
    }
    this.afterStep(dt);
  }

  /** Telemetry and anything else after the integration. */
  protected afterStep(dt: number): void {
    this.refreshAttitude();
    const t = this.tel;
    t.time = this.time;
    t.mass = this.mass();
    t.groundSpeed = Math.hypot(this.vel.x, this.vel.z);
    t.verticalSpeed = this.vel.y;
    t.baroAlt = this.pos.y;
    t.heading = this.att.heading;
    t.pitch = this.att.pitch;
    t.roll = this.att.roll;
    t.yawRate = -this.omega.y;
    t.fuel = this.fuel;
    t.fuelFraction = this.fuelCapacity > 0 ? this.fuel / this.fuelCapacity : 0;
    t.health = this.health;
    this.env.surface(this.pos.x, this.pos.z, this.pos.y, this.hit);
    t.radarAlt = Math.max(0, this.pos.y - this.restHeight - this.hit.height);
    t.surfaceKind = this.hit.kind;
    void dt;
  }

  protected noteImpact(speed: number): void {
    if (speed > 0.3) {
      this.tel.lastImpact = speed;
      this.tel.impactCount++;
    }
  }

  protected destroy(reason: string): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.destroyedReason = reason;
    this.health = 0;
    this.engine = 'off';
    this.tumble();
  }

  /** What a wreck does as it falls: nothing for something already on the ground. */
  protected tumble(): void {}

  takeHit(amount: number, reason: string): void {
    if (this.destroyed || amount <= 0) return;
    this.health -= amount;
    if (this.health <= 0) this.destroy(reason);
  }

  repair(amount: number): void {
    if (this.destroyed || amount <= 0) return;
    this.health = Math.min(1, this.health + amount);
  }

  fuelLimit(): number {
    return this.fuelCapacity;
  }

  refuel(kg: number): number {
    const add = Math.max(0, Math.min(kg, this.fuelLimit() - this.fuel));
    this.fuel += add;
    return add;
  }
}
