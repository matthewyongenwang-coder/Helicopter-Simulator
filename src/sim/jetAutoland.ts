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

export type AutolandPhase = 'off' | 'searching' | 'approach' | 'circuit' | 'final' | 'flare' | 'rollout';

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
/** The final approach fix, this far out on the extended centre line. */
const FIX = 7000;
/** Inbound and in line by this far out, or it goes round again. */
const CAPTURE = 3500;
/** Bank the circuit's turns are sized for. */
const CIRCUIT_BANK = 40 * DEG;
/** Too high by more than this to start down final: keep descending in the circuit or round the fix first. */
const HIGH = 250;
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
 * Autoland for the jets: lands on the runway the game hands it (the nearest), at
 * whichever end makes the shorter trip. Out in front of the runway it flies straight
 * to the final approach fix; anywhere else it joins a circuit, a downwind leg beside
 * the runway, and turns in onto final. It intercepts the centre line and a 3° glide
 * path, slows to approach speed with the gear down, flares, and brakes to a stop on
 * the centre line. Too high, it keeps descending along the downwind leg before turning in.
 * It surveys the ground under each approach and picks the clearer one, steepening the
 * glide over high ground, and never lets down below the ground it is flying toward.
 * Off the line or too high close in, it goes round the circuit again. It flies through the same flight control system as the stick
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
  /** Not yet on final: straight to the fix, or round the circuit on this side (1 right of the centre line, −1 left). */
  private circuit = false;
  private side = 1;
  private thrI = 0;
  /** Distance to the touchdown point, m, for the HUD. */
  distance = 0;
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
    const km = ` · ${(this.distance / 1000).toFixed(this.distance < 10000 ? 1 : 0)} km`;
    switch (this.phase) {
      case 'searching': return 'Autoland · finding the nearest runway';
      case 'approach': return `Autoland · to final${rw}${km}`;
      case 'circuit': return `Autoland · circuit${rw}${km}`;
      case 'final': return `Autoland · final${rw}${km}`;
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

  /** Turn radius at circuit speed and bank, m. */
  private turnRadius(Vapp: number): number {
    return (Vapp + 10) ** 2 / (G * Math.tan(CIRCUIT_BANK));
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
    // The circuit is sized to this jet's turn at circuit speed: downwind two turn radii out, so the turn in rolls out on the line.
    const R = this.turnRadius(Vapp);
    const DW = 2 * R + 150;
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
    const hFix = Math.max(yA + FIX * tg, this.envelopeAt(-FIX));
    const high = pos.y - hFix;
    this.distance = Math.hypot(ax - pos.x, az - pos.z);
    // On final once inbound, in line and low enough; off the line or well high close in: round the circuit again.
    // Straight in once heading for the centre line and a turn's width from it (any angle up to well past square),
    // with room to settle before the runway; arriving at the fix any other way, join the circuit.
    const closing = trackErr < 20 * DEG || c * Math.sin(wrap(track - H)) < 0;
    const turnOn = (V * V) / (G * Math.tan(CIRCUIT_BANK));
    if (!this.established && !this.circuit && high < HIGH && s < -CAPTURE - 1500 && trackErr < 110 * DEG && closing && Math.abs(c) < 1.1 * turnOn * (1 - Math.cos(trackErr)) + 0.3 * (-s - CAPTURE) + 200) this.established = true;
    if (!this.established && !this.circuit && toFix < 1.2 * R) {
      this.circuit = true;
      this.side = c >= 0 ? 1 : -1;
    }
    // Downwind and on the leg, the turn in starts a turn radius short of the fix (the turn carries it out that far).
    if (!this.established && this.circuit && s < -FIX + R && high < HIGH && Math.abs(c - this.side * DW) < 500 && trackErr > 140 * DEG) this.established = true;
    if (this.established && s > -2500 && agl > 3 && (Math.abs(c) > 40 - 0.04 * s || trackErr > 20 * DEG || (s > -2000 && pos.y - Math.max(onGlide, this.envelopeAt(s)) > 80))) {
      this.established = false;
      this.circuit = true;
      this.side = c >= 0 ? 1 : -1;
    }
    // The ground ahead along the track: on final only up to short of the runway, whatever rises past it.
    this.aheadClock -= dt;
    if (this.aheadClock <= 0) {
      this.aheadClock = 0.15;
      // Off final, a fan either side of the track as well (the path curves in turns), finely enough to catch ridges.
      const reach = this.established ? Math.min(5000, -s - 1500) : 6000;
      const fan = this.established ? [0] : [0, -0.35, 0.35, -0.7, 0.7];
      let hi = this.established ? -Infinity : groundAt(j, pos.x, pos.z);
      for (const off of fan) {
        const sx = Math.sin(track + off), sz = -Math.cos(track + off);
        const far = off === 0 ? reach : reach * 0.6;
        for (let d = 150; d <= far; d += 150) hi = Math.max(hi, groundAt(j, pos.x + sx * d, pos.z + sz * d));
      }
      this.ahead = hi;
    }
    let want: number, vsd: number, Vt: number;
    if (!this.established) {
      let toGo: number;
      if (this.circuit) {
        // Downwind: a line beside the runway, flown the other way, out past the fix; then the turn in.
        this.phase = 'circuit';
        want = H + Math.PI + Math.atan2(c - this.side * DW, 1500);
        toGo = Math.max(0, s + FIX - R) + Math.abs(c - this.side * DW);
      } else {
        this.phase = 'approach';
        // Join the centre line at 45° (that point stays put as the jet flies toward it), and no closer in than a turn short of the fix.
        const si = Math.min(s + Math.abs(c), -(FIX + R));
        const ix = ax + sH * si, iz = az - cH * si;
        want = Math.atan2(ix - pos.x, -(iz - pos.z));
        toGo = Math.hypot(ix - pos.x, iz - pos.z);
      }
      const hT = Math.max(hFix, this.ahead + CLEAR_EN_ROUTE);
      vsd = clamp(0.1 * (hT - pos.y), -45, pos.y < this.ahead + CLEAR_EN_ROUTE ? 45 : 25);
      // Fast until the last few kilometres before the turn on, then circuit speed.
      Vt = Vapp + 10 + clamp((toGo - 3000) / 50, 0, 90);
      cmd.gearDown = j.gearDown;
    } else {
      const sinkGlide = gs * tg;
      const flareH = clamp(sinkGlide * 2.6, FLARE, 45);
      this.phase = agl < flareH && s > -3000 ? 'flare' : 'final';
      // Intercept: aim at the centre line about ten seconds ahead, so the turn on stays gentle at any range.
      const lead = clamp(gs * 10, 600, 2500);
      want = H + Math.atan2(-c, lead);
      const hT = Math.max(onGlide, this.envelopeAt(s), this.ahead + clearAt(-s));
      vsd = -sinkGlide + clamp(0.15 * (hT - pos.y), -15, 12);
      // The flare sinks relative to the runway, which may itself fall or rise along the way (else a downhill strip floats it off the end).
      const surfRate = r.grade * (vel.x * Math.sin(r.heading) - vel.z * Math.cos(r.heading));
      if (this.phase === 'flare') vsd = Math.max(vsd, surfRate - (1.4 + ((sinkGlide - 1.4) * agl) / flareH));
      // Circuit speed while still turning on; then fast while far out, slowing to approach speed by 4 km.
      Vt = trackErr > 25 * DEG ? Vapp + 10 : Vapp + clamp((-s - 4000) / 60, 0, 100);
      cmd.gearDown = true;
    }
    // Never sink close to the ground short of the runway.
    // (A steep approach over high ground keeps less: as the envelope does, plus a margin.)
    const floor = clearAt(-s) + 60 + 70 * clamp((-s - 4000) / 2000, 0, 1);
    if (this.phase !== 'flare' && agl < floor && s < -2500) vsd = Math.max(vsd, (floor - agl) * 0.15);

    // Lateral: bank toward the wanted track, roll to that bank, yaw to coordinate.
    const e = wrap(want - track);
    const maxBank = (this.phase === 'flare' ? 4 : this.established && s > -4000 && trackErr < 15 * DEG ? 25 : 45) * DEG;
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
   * Land at whichever end makes the shorter trip, unless high ground under that approach
   * makes the other one much easier; and decide how to get there (straight to final, or
   * round the circuit on the side the jet is on).
   */
  private choose(j: Jet, r: AutolandRunway, track: number): void {
    let best = Infinity;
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
      // The trip: straight to the fix from out in front, else downwind and round.
      const s = (j.pos.x - ax) * sH - (j.pos.z - az) * cH, c = (j.pos.x - ax) * cH + (j.pos.z - az) * sH;
      const fx = ax - sH * FIX, fz = az + cH * FIX;
      const direct = s < -FIX + 500;
      const side = c >= 0 ? 1 : -1;
      const R = this.turnRadius(this.approachSpeed(j)), DW = 2 * R + 150;
      let trip: number;
      if (direct) {
        const brg = Math.atan2(fx - j.pos.x, -(fz - j.pos.z));
        trip = Math.hypot(fx - j.pos.x, fz - j.pos.z) + R * (Math.abs(wrap(brg - track)) + Math.abs(wrap(H - brg)));
      } else {
        trip = R * Math.abs(wrap(H + Math.PI - track)) + Math.abs(c - side * DW) + (s + FIX) + Math.PI * R + FIX;
      }
      const cost = trip + 250000 * Math.max(0, need - GLIDE);
      if (cost < best) {
        best = cost;
        this.H = H;
        this.envelope = env;
        this.glide = clamp(need + 0.3 * DEG, GLIDE, MAX_GLIDE);
        this.circuit = !direct;
        this.side = side;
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
