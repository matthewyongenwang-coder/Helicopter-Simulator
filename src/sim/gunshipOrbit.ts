import { clamp, DEG, G } from './math';
import type { Jet } from './jet';
import type { AutolandCmd } from './jetAutoland';
import { SurfaceKind, type SurfaceHit } from './types';

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const probe: SurfaceHit = { height: 0, nx: 0, ny: 1, nz: 0, kind: SurfaceKind.Terrain };

/** Never let down below this height over the ground under or just ahead of the aircraft, m. */
const FLOOR = 350;
/** Steepest bank it flies the orbit at, and the most it adds to steer onto the circle. */
const MAX_BANK = 38 * DEG;
const STEER_BANK = 22 * DEG;

export type OrbitPhase = 'off' | 'inbound' | 'orbit';

/**
 * The gunship's orbit autopilot: a left-hand pylon turn round a locked point, at a set radius,
 * height above the point and speed, so the guns out of the left side bear on it all the way
 * round. From anywhere it turns toward the circle and joins it on a tangent. Like the autoland
 * it flies through the flight control system (rate commands inside the g and alpha limits) and
 * any stick or throttle input hands the aircraft back. Re-locking a new point moves the orbit
 * there without breaking it.
 */
export class GunshipOrbit {
  engaged = false;
  phase: OrbitPhase = 'off';
  /** The locked point (world). */
  cx = 0;
  cy = 0;
  cz = 0;
  radius = 1500;
  height = 1300;
  speed = 83;
  /** Distance from the circle's centre, m, and the slant range to the point, for the displays. */
  distance = 0;
  slant = 0;
  /** Seconds flown on the circle. */
  onOrbit = 0;
  private thrI = 0.6;
  private ahead = 0;
  private aheadClock = 0;
  readonly cmd: AutolandCmd = { wx: 0, wy: 0, wz: 0, throttle: 0, airbrake: false, brake: false, steer: 0, gearDown: false };

  /** Lock onto a point and fly round it. False (and nothing changes) on the ground or with the engines out. */
  engage(j: Jet, x: number, y: number, z: number): boolean {
    if (j.destroyed || j.engine !== 'running' || j.tel.onGround) return false;
    const g = j.data.gunship;
    if (g) {
      this.radius = g.orbitRadius;
      this.height = g.orbitHeight;
      this.speed = g.orbitKmh / 3.6;
    }
    if (!this.engaged) {
      this.thrI = j.throttle;
      this.onOrbit = 0;
      this.aheadClock = 0;
    }
    this.cx = x;
    this.cy = y;
    this.cz = z;
    this.engaged = true;
    this.phase = 'inbound';
    return true;
  }

  disengage(): void {
    this.engaged = false;
    this.phase = 'off';
  }

  /** One line for the HUD. */
  get status(): string {
    const km = (m: number) => `${(m / 1000).toFixed(1)} km`;
    return this.phase === 'orbit' ? `Pylon turn · ${km(this.radius)} radius · slant ${km(this.slant)}` : `Joining orbit · ${km(Math.max(0, this.distance - this.radius))}`;
  }

  update(j: Jet, dt: number): AutolandCmd | null {
    if (!this.engaged) return null;
    if (j.destroyed || j.engine !== 'running' || j.tel.onGround) {
      this.disengage();
      return null;
    }
    const V = Math.max(j.tel.airspeed, 30);
    const pos = j.pos, vel = j.vel;
    const gs = Math.hypot(vel.x, vel.z);
    const track = gs > 5 ? Math.atan2(vel.x, -vel.z) : j.att.heading;
    const dx = this.cx - pos.x, dz = this.cz - pos.z;
    const d = Math.hypot(dx, dz);
    this.distance = d;
    this.slant = Math.hypot(d, pos.y - this.cy);
    const R = this.radius;
    // Bearing to the centre; on a left-hand circle the centre is 90° left of the track.
    const b = Math.atan2(dx, -dz);
    const err = (d - R) / R;
    // Outside the circle turn in toward it (straight at it from far off); inside, ease out.
    const cut = clamp(err * 1.3, -0.6, Math.PI / 2);
    const want = wrap(b + Math.PI / 2 - cut);
    const e = wrap(want - track);
    if (this.phase === 'inbound' && Math.abs(err) < 0.15 && Math.abs(e) < 20 * DEG) this.phase = 'orbit';
    if (this.phase === 'orbit') this.onOrbit += dt;
    // Bank: the turn a circle of this radius needs at this speed (to the left), plus a correction toward the wanted track.
    const onCircle = this.phase === 'orbit' || Math.abs(err) < 0.6;
    const ff = onCircle ? -Math.atan((gs * gs) / (G * Math.max(300, d))) : 0;
    const steer = STEER_BANK + (onCircle ? 0 : 18 * DEG);
    const phiD = clamp(ff + clamp(e * 1.6, -steer, steer), -MAX_BANK, MAX_BANK);
    const phi = j.att.roll;
    const cmd = this.cmd;
    cmd.wz = -clamp(2.0 * (phiD - phi), -18 * DEG, 18 * DEG);
    const ph = clamp(phi, -60 * DEG, 60 * DEG);
    cmd.wy = -(G * Math.sin(ph)) / V;

    // Height: over the locked point, and never low over the ground near the aircraft.
    this.aheadClock -= dt;
    if (this.aheadClock <= 0) {
      this.aheadClock = 0.4;
      let top = -Infinity;
      for (const t of [0, 4, 9, 15]) {
        j.env.surface(pos.x + vel.x * t, pos.z + vel.z * t, 1e5, probe);
        top = Math.max(top, probe.height);
      }
      this.ahead = top;
    }
    const hT = Math.max(this.cy + this.height, this.ahead + FLOOR);
    const vsd = clamp(0.08 * (hT - pos.y), -10, 14);
    const gam = Math.asin(clamp(vel.y / V, -1, 1));
    const gamD = Math.asin(clamp(vsd / V, -0.25, 0.25));
    cmd.wx = clamp(1.4 * (gamD - gam), -5 * DEG, 6 * DEG) + (G / V) * Math.tan(ph) * Math.sin(ph);
    // Speed on the throttle.
    const se = this.speed - V;
    this.thrI = clamp(this.thrI + se * 0.01 * dt, 0.1, 1);
    cmd.throttle = clamp(this.thrI + 0.05 * se, 0, 1);
    cmd.airbrake = false;
    cmd.brake = false;
    cmd.steer = 0;
    cmd.gearDown = false;
    return cmd;
  }
}
