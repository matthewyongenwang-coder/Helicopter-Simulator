import { clamp, DEG, G } from './math';
import type { Jet } from './jet';
import { SurfaceKind, type SurfaceHit } from './types';

/** The runway to land on: its centre (and height there), direction, slope and length. An Airfield fits. */
export interface AutolandRunway {
  x: number;
  y: number;
  z: number;
  heading: number;
  grade: number;
  length: number;
  name?: string;
}

export type AutolandPhase = 'off' | 'searching' | 'approach' | 'final' | 'flare' | 'rollout';

/** What the autoland asks of the flight control system this step. */
export interface AutolandCmd {
  /** Body rates, rad/s, in the FCS's own sense (`omega`): x nose up, y nose left, z left wing up. */
  wx: number;
  wy: number;
  wz: number;
  /** Throttle lever 0–1. */
  throttle: number;
  airbrake: boolean;
  /** Wheel brakes on the roll-out. */
  brake: boolean;
  /** Nose wheel steering, −1 left to 1 right. */
  steer: number;
  gearDown: boolean;
}

/** Glide path angle, steepened (up to MAX_GLIDE) where high ground stands under the approach. */
const GLIDE = 3 * DEG;
const MAX_GLIDE = 6.5 * DEG;
/** Height kept over the ground and buildings under the approach (less close in, as on a real approach), and over ground ahead elsewhere. */
const CLEAR = 90;
const clearAt = (d: number) => 30 + (CLEAR - 30) * Math.min(1, d / 4000);
const CLEAR_EN_ROUTE = 180;
/** The approach is surveyed at this spacing out to past the fix. */
const SURVEY = 250;
/** The outer fix, this far out on the extended centre line: the jet turns inbound around it. */
const FIX = 14000;
/** Inbound and in line by this far out, or it goes round again. */
const CAPTURE = 6000;
/** The aim point, this far in from the threshold. */
const AIM = 150;
/** Approach angle of attack the approach speed is set for. */
const APPROACH_AOA = 13 * DEG;
/** The flare starts this high (wheels above the runway). */
const FLARE = 12;

const probe: SurfaceHit = { height: 0, nx: 0, ny: 1, nz: 0, kind: SurfaceKind.Terrain };
/** Highest ground, water or roof at a point. */
function groundAt(j: Jet, x: number, z: number): number {
  j.env.surface(x, z, 1e5, probe);
  return probe.height;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Autoland for the jets: picks the end of the runway the jet is best placed for,
 * flies out to a fix on the extended centre line (turning inbound there if it came
 * from the wrong side), intercepts the centre line and a 3° glide path, slows to
 * approach speed with the gear down, flares, and brakes to a stop on the centre line.
 * It surveys the ground under each approach and picks the clearer one, steepening the
 * glide over high ground, and never lets down below the ground it is flying toward.
 * Off the line or too high close in, it goes round and tries again. It flies through the same flight control system as the stick
 * (rate commands inside the g and alpha limits), so it can be no rougher than a pilot.
 * Any stick or throttle input hands control back.
 */
export class JetAutoland {
  engaged = false;
  phase: AutolandPhase = 'off';
  runway: AutolandRunway | null = null;
  /** Landing direction on the runway (game heading). */
  private H = 0;
  private chosen = false;
  private established = false;
  private thrI = 0;
  /** Glide angle for the chosen approach. */
  private glide = GLIDE;
  /** Under the approach: for each survey point out from the runway, the highest ground between it and the runway, plus clearance. */
  private envelope: number[] = [];
  /** Highest ground ahead along the track (refreshed a few times a second), and the clock for it. */
  private ahead = -Infinity;
  private aheadClock = 0;
  readonly cmd: AutolandCmd = { wx: 0, wy: 0, wz: 0, throttle: 0, airbrake: false, brake: false, steer: 0, gearDown: true };

  /** Flying the jet this step (engaged with a runway). */
  get active(): boolean {
    return this.engaged && this.runway !== null && this.phase !== 'searching';
  }

  /** One line for the HUD. */
  get status(): string {
    const rw = this.runway?.name ? ` · ${this.runway.name}` : '';
    switch (this.phase) {
      case 'searching': return 'Autoland · finding a runway';
      case 'approach': return `Autoland · approach${rw}`;
      case 'final': return `Autoland · final${rw}`;
      case 'flare': return 'Autoland · flare';
      case 'rollout': return 'Autoland · roll-out';
      default: return 'Autoland';
    }
  }

  engage(throttle: number): void {
    this.engaged = true;
    this.phase = 'searching';
    this.runway = null;
    this.chosen = this.established = false;
    this.thrI = throttle;
    this.aheadClock = 0;
  }

  disengage(): void {
    this.engaged = false;
    this.phase = 'off';
    this.runway = null;
  }

  /** The approach speed for this weight and air, m/s. */
  approachSpeed(j: Jet): number {
    const w = j.data.wing;
    const cl = w.cl0 + w.clAlpha * APPROACH_AOA;
    return Math.sqrt((2 * j.mass() * G) / (j.env.density(j.pos.y) * w.area * cl));
  }

  /** Commands for this step, or null when not flying the jet. */
  update(j: Jet, dt: number): AutolandCmd | null {
    if (!this.engaged) return null;
    if (j.destroyed || j.engine !== 'running') {
      this.disengage();
      return null;
    }
    const r = this.runway;
    if (!r) {
      this.phase = 'searching';
      return null;
    }
    const V = Math.max(j.tel.airspeed, 1);
    const vel = j.vel, pos = j.pos;
    const gs = Math.hypot(vel.x, vel.z);
    const track = gs > 5 ? Math.atan2(vel.x, -vel.z) : j.att.heading;
    if (!this.chosen) this.choose(j, r, track);
    const H = this.H, sH = Math.sin(H), cH = Math.cos(H);
    const [ax, az, yA] = aimPoint(r, H, j.restHeight);
    // Along the landing direction from the aim point (negative before it), and right of the centre line.
    const s = (pos.x - ax) * sH - (pos.z - az) * cH;
    const c = (pos.x - ax) * cH + (pos.z - az) * sH;
    // Wheels above the runway's own surface once near it (the ground short of it may be a valley or a
    // rise, which would time the flare wrong); radar height elsewhere.
    const wr = (pos.x - r.x) * Math.sin(r.heading) - (pos.z - r.z) * Math.cos(r.heading);
    const overRunway = pos.y - j.restHeight - (r.y + r.grade * clamp(wr, -r.length / 2, r.length / 2));
    const agl = s > -1500 ? Math.min(overRunway, j.tel.radarAlt + 20) : j.tel.radarAlt;
    const Vapp = this.approachSpeed(j);
    const cmd = this.cmd;
    const phi = j.att.roll;

    if (j.tel.onGround && (this.phase === 'final' || this.phase === 'flare' || this.phase === 'rollout')) this.phase = 'rollout';
    if (this.phase === 'rollout') {
      // Stopped (by ground speed: a headwind keeps the airspeed up): park and hand back.
      if (Math.hypot(vel.x, vel.y, vel.z) < 0.5) {
        j.brake = true;
        this.disengage();
        return null;
      }
      // Nose wheel down and kept on the centre line; idle, airbrake out, brakes on.
      const e = wrap(H + clamp(Math.atan2(-c, 250), -8 * DEG, 8 * DEG) - j.att.heading);
      cmd.wx = clamp(-1.5 * j.att.pitch, -5 * DEG, 5 * DEG);
      cmd.wz = clamp(2 * phi, -10 * DEG, 10 * DEG);
      cmd.wy = 0;
      cmd.steer = clamp(e * 3, -0.6, 0.6);
      cmd.throttle = 0;
      cmd.airbrake = true;
      cmd.brake = true;
      cmd.gearDown = true;
      return cmd;
    }

    const fx = ax - sH * FIX, fz = az + cH * FIX;
    const toFix = Math.hypot(fx - pos.x, fz - pos.z);
    const trackErr = Math.abs(wrap(track - H));
    const tg = Math.tan(this.glide);
    const onGlide = yA + Math.max(0, -s) * tg;
    // Inbound, in line and far enough out: on the approach. Off the line or well high close in: go round.
    if (!this.established && s < -CAPTURE && trackErr < 80 * DEG && Math.abs(c) < 0.5 * -s) this.established = true;
    if (this.established && s > -2500 && agl > 3 && (Math.abs(c) > 70 || trackErr > 20 * DEG || (s > -2000 && pos.y - onGlide > 80))) this.established = false;
    // The ground ahead along the track: on final only up to short of the runway, whatever rises past it.
    this.aheadClock -= dt;
    if (this.aheadClock <= 0) {
      this.aheadClock = 0.15;
      const reach = this.established ? Math.min(5000, -s - 1500) : 6000;
      let hi = -Infinity;
      for (let d = 400; d <= reach; d += 400) hi = Math.max(hi, groundAt(j, pos.x + Math.sin(track) * d, pos.z - Math.cos(track) * d));
      this.ahead = hi;
    }
    let want: number, vsd: number, Vt: number;
    if (!this.established) {
      this.phase = 'approach';
      want = Math.atan2(fx - pos.x, -(fz - pos.z));
      const hT = Math.max(yA + FIX * tg, this.envelopeAt(-FIX), this.ahead + CLEAR_EN_ROUTE);
      vsd = clamp(0.08 * (hT - pos.y), -35, 25);
      Vt = Vapp + 30 + clamp((toFix - 6000) / 80, 0, 70);
      cmd.gearDown = j.gearDown;
    } else {
      const sinkGlide = gs * tg;
      const flareH = clamp(sinkGlide * 2.6, FLARE, 45);
      this.phase = agl < flareH && s > -3000 ? 'flare' : 'final';
      const lead = clamp(-s * 0.3, 300, 2500);
      want = H + Math.atan2(-c, lead);
      const hT = Math.max(onGlide, this.envelopeAt(s), this.ahead + clearAt(-s));
      vsd = -sinkGlide + clamp(0.15 * (hT - pos.y), -15, 12);
      if (this.phase === 'flare') vsd = Math.max(vsd, -(1.4 + ((sinkGlide - 1.4) * agl) / flareH));
      Vt = Vapp + clamp((-s - 4000) / 100, 0, 40);
      cmd.gearDown = s > -9000 || j.gearDown;
    }
    // Never sink close to the ground short of the runway.
    if (this.phase !== 'flare' && agl < 220 && s < -2500) vsd = Math.max(vsd, (220 - agl) * 0.15);

    // Lateral: bank toward the wanted track, roll to that bank, yaw to coordinate.
    const e = wrap(want - track);
    const maxBank = (this.phase === 'flare' ? 4 : this.established && s > -5000 ? 20 : 40) * DEG;
    const phiD = clamp(e * 2.4, -maxBank, maxBank);
    cmd.wz = -clamp(2.2 * (phiD - phi), -35 * DEG, 35 * DEG);
    const ph = clamp(phi, -60 * DEG, 60 * DEG);
    cmd.wy = -(G * Math.sin(ph)) / V;
    // Vertical: fly the flight path angle that gives the wanted climb or sink.
    const gam = Math.asin(clamp(vel.y / V, -1, 1));
    const gamD = Math.asin(clamp(vsd / V, -0.35, 0.35));
    const k = this.phase === 'flare' ? 2.6 : 1.6;
    cmd.wx = clamp(k * (gamD - gam), -8 * DEG, 10 * DEG) + (G / V) * Math.tan(ph) * Math.sin(ph);
    // Speed on the throttle, the airbrake when well fast.
    const err = Vt - V;
    this.thrI = clamp(this.thrI + err * 0.012 * dt, 0, 0.94);
    cmd.throttle = this.phase === 'flare' && agl < 7 ? 0 : clamp(this.thrI + 0.04 * err, 0, 0.94);
    cmd.airbrake = err < (this.established ? -8 : -20);
    cmd.brake = false;
    cmd.steer = 0;
    return cmd;
  }

  /** The envelope under the approach at `s` (negative, out from the aim point). */
  private envelopeAt(s: number): number {
    const i = Math.floor((-s - 800) / SURVEY);
    if (i < 0 || this.envelope.length === 0) return -Infinity;
    return this.envelope[Math.min(i, this.envelope.length - 1)];
  }

  /**
   * Land toward whichever end the jet is better placed for (ahead of it, in line with where
   * it is going), unless high ground under that approach makes the other one much easier.
   */
  private choose(j: Jet, r: AutolandRunway, track: number): void {
    let best = -Infinity;
    for (const H of [r.heading, r.heading + Math.PI]) {
      const [ax, az, yA] = aimPoint(r, H, j.restHeight);
      const sH = Math.sin(H), cH = Math.cos(H);
      // Survey the extended centre line out past the fix: the glide that clears it, and the envelope.
      const env: number[] = [];
      let need = 0, hi = -Infinity;
      for (let d = 800; d <= FIX + 3000; d += SURVEY) {
        const g = groundAt(j, ax - sH * d, az + cH * d) + clearAt(d) - j.restHeight;
        hi = Math.max(hi, g);
        env.push(hi + j.restHeight);
        need = Math.max(need, Math.atan2(g - (yA - j.restHeight), d));
      }
      const u = (j.pos.x - r.x) * sH - (j.pos.z - r.z) * cH;
      const score = -u + 4000 * Math.cos(wrap(track - H)) - 250000 * Math.max(0, need - GLIDE);
      if (score > best) {
        best = score;
        this.H = H;
        this.envelope = env;
        this.glide = clamp(need + 0.3 * DEG, GLIDE, MAX_GLIDE);
      }
    }
    this.chosen = true;
  }
}

/** The touchdown aim point landing along H: x, z, and the centre of gravity's height there at rest on the (possibly sloping) runway. */
function aimPoint(r: AutolandRunway, H: number, rest: number): [number, number, number] {
  const ax = r.x + Math.sin(H) * (-r.length / 2 + AIM), az = r.z - Math.cos(H) * (-r.length / 2 + AIM);
  const w = (ax - r.x) * Math.sin(r.heading) - (az - r.z) * Math.cos(r.heading);
  return [ax, az, r.y + r.grade * w + rest];
}
