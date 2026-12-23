import type { GroundData } from '../data/vehicles';
import type { SpawnOptions } from './body';
import { clamp, DEG, G, Vec3 } from './math';
import { RigidBody } from './rigid';
import { SurfaceKind, type ControlInput, type Environment } from './types';

/** Engine power multiplier over the real figures in data/vehicles.ts, for pace across the map. */
const POWER_GAIN = 2.4;

interface Wheel {
  x: number;
  z: number;
  /** Steers with the front axle. */
  steers: boolean;
  /** Suspension compression, m (for drawing the road wheels). */
  compression: number;
  /** Wheel spin angle, rad. */
  spin: number;
  touching: boolean;
}

/**
 * A vehicle on tracks or wheels. Each road wheel is a spring-damper on the
 * terrain; the tracks or tyres push along the ground and grip across it, so
 * a tank pivots by driving its tracks against each other and a truck turns
 * by steering its front wheels and leans and slides when pushed too hard.
 * The engine delivers its power up to the grip available. The turret and gun
 * slew toward a commanded aim at their real traverse and elevation rates.
 *
 * Controls: W/S throttle forward and back, A/D steer, Space brakes, J engine.
 */
export class GroundVehicle extends RigidBody {
  readonly kind = 'ground' as const;
  readonly wheels: Wheel[] = [];
  /** Turret angle off the hull's nose (positive to the right) and gun elevation, rad. */
  turretYaw = 0;
  gunPitch = 0;
  /** Where the gunner wants the gun: a world direction (unit), or null to hold. */
  aimDir: Vec3 | null = null;
  /** Smoothed controls: throttle −1…1, steering −1…1. */
  throttle = 0;
  steer = 0;
  /** Engine speed 0–1 (idle ≈ 0.3), for sound. */
  rpm = 0;
  private startClock = 0;
  private readonly k: number;
  private readonly c: number;
  private readonly rest: number;
  private readonly v = new Vec3();
  private readonly r = new Vec3();
  private readonly wf = new Vec3();
  private readonly wr = new Vec3();

  constructor(readonly data: GroundData, env: Environment) {
    super(env, data.fuel.capacity, data.mass.empty + data.mass.crew);
    const d = data, run = d.running;
    for (const z of run.z) {
      for (const x of [-run.track / 2, run.track / 2]) {
        this.wheels.push({ x, z, steers: !d.tracked && z === run.z[0], compression: 0, spin: 0, touching: false });
      }
    }
    const m = this.mass();
    const n = this.wheels.length;
    // Springs that sit at 60 % of their travel under the vehicle's own weight.
    this.k = (m * G) / (n * run.stroke * 0.6);
    this.c = 2 * 0.55 * Math.sqrt(this.k * (m / n));
    this.rest = -run.y + run.radius;
    const L = d.body.length, W = d.body.width, H = d.body.height;
    this.boxInertia(m, L, W, H, 0.8);
    // Hull corners and the turret: they hit walls and catch the ground when the vehicle tips.
    const hx = W / 2 - 0.25, hz = L / 2 - 0.3, yb = run.y + 0.25, yt = H * 0.55 + run.y;
    this.hull = [];
    for (const x of [-hx, hx]) for (const z of [-hz, 0, hz]) for (const y of [yb, yt]) this.hull.push({ x, y, z, r: 0.35 });
    this.hull.push({ x: 0, y: d.turret.y + 0.4, z: d.turret.z, r: Math.min(1.1, W * 0.3) });
  }

  get fuelCapacity(): number {
    return this.data.fuel.capacity;
  }

  /** CG above the ground at rest. */
  get restHeight(): number {
    return this.rest;
  }

  mass(): number {
    return this.data.mass.empty + this.data.mass.crew + this.fuel;
  }

  override spawn(o: SpawnOptions): void {
    super.spawn(o);
    this.turretYaw = 0;
    this.gunPitch = 0;
    this.throttle = this.steer = 0;
    this.engine = 'running';
    this.rpm = 0.3;
    this.rotorN = 0.3;
    this.brake = false;
    for (const w of this.wheels) w.compression = this.data.running.stroke * 0.6;
  }

  /** Carry on from another shape of the same vehicle (sim/transformer.ts), whose place and motion it already has. */
  takeOver(running: boolean): void {
    this.turretYaw = this.gunPitch = 0;
    this.aimDir = null;
    this.throttle = this.steer = 0;
    this.engine = running ? 'running' : 'off';
    this.rpm = this.rotorN = 0.3;
    this.brake = false;
    for (const w of this.wheels) w.compression = this.data.running.stroke * 0.6;
    this.refreshAttitude();
  }

  toggleEngine(): void {
    if (this.destroyed) return;
    if (this.engine === 'running' || this.engine === 'starting') this.engine = 'off';
    else if (this.fuel > 0) {
      this.engine = 'starting';
      this.startClock = 0;
    }
  }

  /** World muzzle position and the barrel's direction. */
  barrel(pos: Vec3, dir: Vec3): void {
    const t = this.data.turret;
    const cy = Math.cos(this.turretYaw), sy = Math.sin(this.turretYaw), cp = Math.cos(this.gunPitch), sp = Math.sin(this.gunPitch);
    // In hull axes: turret yaw turns from −Z toward +X; elevation lifts toward +Y.
    const bx = sy * cp, by = sp, bz = -cy * cp;
    this.q.rotate(this.t1.set(bx, by, bz), dir);
    const L = t.barrel;
    this.q.rotate(this.t1.set(bx * L, t.y + t.gunY + by * L, t.z + bz * L), pos);
    pos.add(this.pos);
  }

  protected forces(dt: number, input: ControlInput): void {
    const d = this.data, run = d.running;
    if (input.engineToggle) this.toggleEngine();
    if (input.brakeToggle) this.brake = !this.brake;
    // Engine: a few seconds to crank; it starts itself when the driver asks for drive.
    if (this.engine === 'off' && !this.destroyed && this.fuel > 0 && Math.abs(input.pitch) > 0.5) {
      this.engine = 'starting';
      this.startClock = 0;
    }
    if (this.engine === 'starting') {
      this.startClock += dt;
      if (this.startClock > 1.8) this.engine = 'running';
    }
    const running = this.engine === 'running' && !this.destroyed;
    // Controls ease in: a driver does not slam a 60 t tank from full reverse to full ahead.
    const tIn = running ? input.pitch : 0;
    this.throttle += clamp(tIn - this.throttle, -dt * 2.2, dt * 2.2);
    this.steer += clamp(input.roll - this.steer, -dt * 3, dt * 3);
    const braking = input.collective > 0.2 || this.brake;

    const m = this.mass();
    const fwd = this.fwd, right = this.right;
    const vFwd = this.vel.dot(fwd);
    const top = (d.perf.topSpeedKmh / 3.6), rev = d.perf.reverseKmh / 3.6;
    // Power to the ground, as force: P / v, capped by what the engine can push at walking pace.
    // Tuned up from the real engines (POWER_GAIN) so a drive across the map takes a minute, not five.
    const P = d.engine.powerKW * 1000 * 0.8 * POWER_GAIN;
    const sp = Math.max(2.5, Math.abs(vFwd));
    // Governor: no more push past the top speed either way.
    const gov = vFwd > top && this.throttle > 0 ? Math.max(0, 1 - (vFwd - top) / 2) : vFwd < -rev && this.throttle < 0 ? Math.max(0, 1 - (-rev - vFwd) / 1.5) : 1;
    const drive = running ? (P / sp) * this.throttle * gov : 0;
    this.rpm += ((running ? 0.3 + 0.7 * Math.max(Math.abs(this.throttle), Math.min(1, Math.abs(vFwd) / top)) : this.engine === 'starting' ? 0.2 : 0) - this.rpm) * Math.min(1, dt * 3);
    this.rotorN = this.rpm;

    // Tracks: each side gets its share; steering speeds one side and slows the other.
    // With no throttle the tracks counter-rotate (a neutral pivot).
    const nSide = this.wheels.length / 2;
    let touching = 0, load = 0;
    const tracked = d.tracked;
    const steerAngle = tracked ? 0 : this.steer * d.perf.turn * DEG * clamp(1 - Math.abs(vFwd) / (top * 1.15), 0.14, 1);
    const kLat = tracked ? 0.85 : 0.95;
    for (const w of this.wheels) {
      const r = this.toWorld(w.x, run.y, w.z, this.r).sub(this.pos);
      const wx = this.pos.x + r.x, wy = this.pos.y + r.y, wz = this.pos.z + r.z;
      this.env.surface(wx, wz, wy + 0.5, this.hit);
      // Bottom of the wheel at full droop.
      const droop = run.stroke * 0.6;
      const bottom = wy - run.radius - droop;
      const x = this.hit.height - bottom;
      w.touching = x > 0;
      if (!w.touching) {
        w.compression = Math.max(0, w.compression - dt * 2);
        continue;
      }
      touching++;
      w.compression = Math.min(run.stroke, x);
      const n = this.t2.set(this.hit.nx, this.hit.ny, this.hit.nz);
      this.pointVel(r, this.v);
      const vn = this.v.dot(n);
      if (-vn > this.impact) this.impact = -vn;
      // Spring, with a hard bump stop past the travel.
      let fn = this.k * Math.min(x, run.stroke) - this.c * vn;
      if (x > run.stroke) fn += this.k * 12 * (x - run.stroke) - this.c * 3 * vn;
      fn = Math.max(0, fn);
      load += fn;
      // Wheel axes on the ground plane (front wheels steered).
      let fx = fwd.x, fz = fwd.z;
      if (w.steers && steerAngle !== 0) {
        const c = Math.cos(steerAngle), s = Math.sin(steerAngle);
        fx = fwd.x * c + right.x * s;
        fz = fwd.z * c + right.z * s;
      }
      const wf = this.wf.set(fx, fwd.y, fz);
      wf.addScaled(n, -wf.dot(n)).normalize();
      const wr = this.wr.cross(wf, n).normalize();
      const vl = this.v.dot(wf);
      const vs = tracked ? this.vel.dot(wr) : this.v.dot(wr);
      const mu = this.hit.kind === SurfaceKind.Road || this.hit.kind === SurfaceKind.Structure || this.hit.kind === SurfaceKind.Helipad ? 0.95 : 0.8;
      // Drive (tracks: by side; wheels: all driven).
      let push = 0;
      push = drive / this.wheels.length;
      // Brakes and rolling resistance oppose rolling.
      const resist = (braking || (Math.abs(this.throttle) < 0.05 && tracked) ? 0.7 : tracked ? 0.035 : 0.015) * fn;
      const roll = -Math.tanh(vl / 0.4) * resist;
      // Grip: what the tyre or track can hold, shared between along and across.
      const lat = -Math.tanh(vs / 0.25) * kLat * mu * fn;
      let along = push + roll;
      const grip = mu * fn;
      const tot = Math.hypot(along, lat);
      const scale = tot > grip ? grip / tot : 1;
      along *= scale;
      this.applyAt(n.x * fn + wf.x * along + wr.x * lat * scale, n.y * fn + wf.y * along + wr.y * lat * scale, n.z * fn + wf.z * along + wr.z * lat * scale, r);
      w.spin += (vl / run.radius) * dt;
    }
    // Air drag.
    const sp2 = this.vel.lenSq();
    if (sp2 > 0.01) {
      const v = Math.sqrt(sp2), k = 0.5 * 1.2 * 1.1 * d.body.width * d.body.height * v;
      this.F.addScaled(this.vel, -k);
    }
    // Tracks: steering is the tracks driven at different speeds, which turns the hull at a rate
    // set by the transmission; the grip of the tracks on the ground caps how hard it can swing.
    if (touching && tracked) {
      const turn = running ? this.steer * d.perf.turn * DEG * (1 - 0.45 * Math.min(1, Math.abs(vFwd) / top)) * (vFwd < -0.5 ? -1 : 1) : 0;
      const want = -turn;
      const most = 0.55 * load * d.body.length * 0.25;
      this.M.y += clamp(this.Iyy * 6 * (want - this.omega.y), -most, most);
    } else if (touching) this.M.y -= this.omega.y * this.Iyy * 0.1;
    touching += this.hullContacts(m);
    const t = this.tel;
    t.onGround = touching > 0;
    t.gearLoad = load / (m * G);
    t.collective = this.throttle;
    t.torque = Math.abs(this.throttle);
    t.rotorRpm = this.rpm;
    t.airspeed = Math.abs(vFwd);
    t.fuelFlow = running ? ((d.fuel.burnRated / 3600) * (d.fuel.idleFraction + (1 - d.fuel.idleFraction) * Math.abs(this.throttle))) : 0;
    this.fuel = Math.max(0, this.fuel - t.fuelFlow * dt);
    if (this.fuel <= 0 && running) this.engine = 'off';
    t.vibration = running ? 0.06 + 0.2 * Math.min(1, Math.abs(vFwd) / top) : 0;
    if (this.impact > 2) this.noteImpact(this.impact);
    if (this.impact > d.damage.crash) this.destroy('Wrecked');
    else if (this.impact > d.damage.hardLanding) this.takeHit(((this.impact - d.damage.hardLanding) / (d.damage.crash - d.damage.hardLanding)) * 0.4, 'Wrecked');
    // Under water the engine drowns.
    if (this.hit.kind === SurfaceKind.Water && this.pos.y < -d.body.height * 0.4) this.destroy('Drowned');
    this.slewTurret(dt);
  }

  /** Turn the turret and lift the gun toward the aim, at their real rates. */
  private slewTurret(dt: number): void {
    if (!this.aimDir || this.destroyed) return;
    const t = this.data.turret;
    const b = this.q.rotateInv(this.aimDir, this.t1);
    const wantYaw = Math.atan2(b.x, -b.z);
    const wantPitch = clamp(Math.atan2(b.y, Math.hypot(b.x, b.z)), t.elevMin * DEG, t.elevMax * DEG);
    let dy = wantYaw - this.turretYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    // Hydraulic traverse slows with no engine.
    const pow = this.engine === 'running' ? 1 : 0.25;
    const maxY = t.traverse * DEG * dt * pow, maxP = t.elevate * DEG * dt * pow;
    this.turretYaw += clamp(dy, -maxY, maxY);
    this.turretYaw = Math.atan2(Math.sin(this.turretYaw), Math.cos(this.turretYaw));
    this.gunPitch += clamp(wantPitch - this.gunPitch, -maxP, maxP);
  }
}
