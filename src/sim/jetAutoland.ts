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

export type AutolandPhase = 'off' | 'searching' | 'approach' | 'circuit' | 'orbit' | 'final' | 'flare' | 'rollout';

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
const FIX = 4500;
/** Inbound and in line by this far out, or it goes round again. */
const CAPTURE = 2000;
/** Already pointed at the runway from at least this far out: straight in from where it is. */
const STRAIGHT_IN = 1200;
/** Steepest glide a straight-in may start on (idle and airbrake hold approach speed on it). */
const MAX_STRAIGHT_GLIDE = 7 * DEG;
/** How much steeper than that it can dive early on to get down onto it. */
const DIVE = 12 * DEG;
/** How hard the wheel brakes stop it on the runway, m/s², with a margin. */
const BRAKING = 8;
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
 * Is it pointed at the runway to go straight in from here? `s` is along the centre line from the aim point
 * (negative before it), `c` right of it, `te` the track's error from the landing direction.
 */
function pointedIn(s: number, c: number, te: number): boolean {
  if (s > -STRAIGHT_IN || Math.abs(te) > (s < -3500 ? 60 : s < -2500 ? 35 : 20) * DEG) return false;
  // Closing on the line: near enough it by 2 km out, holding this track (and no more than a shallow join).
  if (c * Math.sin(te) < 0) {
    const cAt = Math.abs(c) - 0.7 * Math.tan(Math.abs(te)) * Math.max(0, -s - 2000);
    return cAt < 60 + 0.12 * Math.min(-s, 2000) && Math.abs(c) < -0.5 * s;
  }
  // Else near it, or running nearly parallel to it.
  return Math.abs(te) < 30 * DEG && Math.abs(c) < 60 - 0.12 * s && (Math.abs(c) < 100 || Math.abs(te) < 5 * DEG);
}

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
  /** Pointed at the runway but too high close in: a descending turn on the spot, this way (1 right), and how far round so far. */
  private orbit = false;
  private orbitDir = 1;
  private orbitTurn = 0;
  private lastTrack = 0;
  private thrI = 0;
  /** Distance to the touchdown point, m, for the HUD. */
  distance = 0;
  /** Glide angle for the chosen approach (steepened for a straight-in from high), and the one the ground under it needs. */
  private glide = GLIDE;
  private baseGlide = GLIDE;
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
      case 'orbit': return `Autoland · too high or fast: descending turn${rw}${km}`;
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
    this.chosen = this.established = this.circuit = this.orbit = false;
    this.thrI = throttle;
    this.aheadClock = 0;
  }

  disengage(): void {
    this.engaged = false;
    this.phase = 'off';
    this.runway = null;
  }

  /** Onto final straight from here, on a glide steep enough to reach the aim point (but no shallower than the ground needs). */
  private goStraightIn(angle: number): void {
    this.established = true;
    this.circuit = this.orbit = false;
    this.glide = Math.max(this.baseGlide, Math.min(angle, MAX_STRAIGHT_GLIDE));
  }

  /** A descending turn on the spot, turning toward the centre line first. */
  private startOrbit(c: number): void {
    this.orbit = true;
    this.circuit = false;
    this.orbitDir = c > 0 ? -1 : 1;
    this.orbitTurn = 0;
  }

  /**
   * Can it go straight in from here? (`s`, `c`, `te` as for pointedIn; `above` is height over the aim point,
   * `V` airspeed, `L` the runway's length.) 0: not pointed at the runway; 1: pointed at it, but too high or too
   * fast to get down and slow enough to stop on the runway from here; 2: straight in.
   */
  private straightIn(j: Jet, s: number, c: number, te: number, above: number, V: number, L: number): 0 | 1 | 2 {
    if (!pointedIn(s, c, te)) return 0;
    if (above > Math.tan(MAX_STRAIGHT_GLIDE) * Math.min(-s, 1500) + Math.tan(DIVE) * Math.max(0, -s - 1500)) return 1;
    // Its speed at touchdown, slowing at idle with the gear and airbrake out, against gravity's pull down the
    // glide; slow enough then for the brakes to stop it on what is left of the runway?
    const Vapp = this.approachSpeed(j);
    const vMax = Math.min(Vapp + 40, Math.sqrt(2 * BRAKING * (L - AIM - 60)));
    const w = j.data.wing, m = j.mass(), rho = j.env.density(j.pos.y);
    const cdx = w.cd0 + w.gearDrag + w.brakeDrag;
    const idle = j.data.engine.dryKN * 1000 * 0.12;
    const pull = G * Math.sin(clamp(Math.atan2(above, -s), GLIDE, MAX_STRAIGHT_GLIDE));
    let v2 = V * V;
    for (let d = Math.max(0, -s - 300); d > 0 && v2 > Vapp * Vapp; d -= 100) {
      const q = 0.5 * rho * v2 * w.area;
      const cl = (m * G) / q;
      v2 -= 2 * Math.min(d, 100) * ((q * (cdx + w.k * cl * cl) - idle) / m - pull);
    }
    return v2 > vMax * vMax ? 1 : 2;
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
    // (A steep glide floats further in the flare: aim it that much shorter, at most at the threshold.)
    const short = (AIM - 20) * clamp((this.glide - GLIDE) / (MAX_STRAIGHT_GLIDE - GLIDE), 0, 1);
    const onGlide = yA + Math.max(0, -s - short) * tg;
    const hFix = Math.max(yA + FIX * tg, this.envelopeAt(-FIX));
    const high = pos.y - hFix;
    this.distance = Math.hypot(ax - pos.x, az - pos.z);
    // On final once inbound, in line and low enough; off the line or well high close in: round the circuit again.
    // Straight in once heading for the centre line and a turn's width from it (any angle up to well past square),
    // with room to settle before the runway; arriving at the fix any other way, join the circuit.
    const closing = trackErr < 20 * DEG || c * Math.sin(wrap(track - H)) < 0;
    // Pointed at the runway and able to get down from here, whatever it was doing: straight in. Pointed at it
    // but too high close in: a descending turn on the spot, then straight in.
    if (!this.established) {
      if (this.orbit) {
        // Past halfway round, it rolls out onto the heading that intercepts the centre line.
        this.orbitTurn += this.orbitDir * wrap(track - this.lastTrack);
        const intercept = H + Math.atan2(-c, clamp(-0.4 * s, 600, 2500));
        if (this.orbitTurn > Math.PI && this.orbitDir * wrap(intercept - track) < 10 * DEG) {
          this.orbit = false;
          const si = this.straightIn(j, s, c, wrap(track - H), pos.y - yA, V, r.length);
          if (si === 0) {
            this.circuit = true;
            this.side = c >= 0 ? 1 : -1;
          }
        }
      }
      if (!this.orbit) {
        const si = this.straightIn(j, s, c, wrap(track - H), pos.y - yA, V, r.length);
        if (si === 2) this.goStraightIn(Math.atan2(pos.y - yA, -s));
        else if (si === 1 && s > -(FIX + 3000)) this.startOrbit(c);
      }
    }
    this.lastTrack = track;
    const turnOn = (V * V) / (G * Math.tan(CIRCUIT_BANK));
    // Crossing the line at a wide angle, the turn on (at 45°) must roll out on it short of CAPTURE.
    const Rt = (V * V) / G;
    const rollOut = s + (Math.abs(c) - Rt * (1 - Math.cos(trackErr))) / Math.tan(Math.max(trackErr, 30 * DEG)) + Rt * Math.sin(trackErr);
    if (!this.established && !this.circuit && !this.orbit && high < HIGH && s < -CAPTURE - 1500 && trackErr < 110 * DEG && closing && (trackErr < 30 * DEG || rollOut < -CAPTURE - 500) && Math.abs(c) < 1.1 * turnOn * (1 - Math.cos(trackErr)) + 0.3 * (-s - CAPTURE) + 200) this.established = true;
    if (!this.established && !this.circuit && !this.orbit && toFix < 1.2 * R) {
      this.circuit = true;
      this.side = c >= 0 ? 1 : -1;
    }
    // Downwind and on the leg, the turn in starts a turn radius short of the fix (the turn carries it out that far).
    // (Kept high by high ground under the downwind leg, it turns in anyway once well out, and gets down on final.)
    if (!this.established && this.circuit && s < -FIX + R && (high < HIGH || s < -FIX - 2500) && Math.abs(c - this.side * DW) < 500 && trackErr > 140 * DEG) this.established = true;
    // Go round only when the landing can no longer be made: too far off the line or too high for the distance left.
    if (this.established && s > -2500 && agl > 3 && (Math.abs(c) > 60 - 0.15 * s || trackErr > (s < -1500 ? 40 : 25) * DEG || (s > -2000 && pos.y - Math.max(onGlide, this.envelopeAt(s)) > 60 - 0.06 * s))) {
      this.established = false;
      this.circuit = true;
      this.side = c >= 0 ? 1 : -1;
      this.glide = this.baseGlide;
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
      if (this.orbit) {
        // Round at circuit speed, idle and airbrake, down toward the glide path's height here.
        this.phase = 'orbit';
        want = track + this.orbitDir * 60 * DEG;
        toGo = 0;
      } else if (this.circuit) {
        // Downwind: a line beside the runway, flown the other way, out past the fix; then the turn in.
        this.phase = 'circuit';
        want = H + Math.PI + Math.atan2(c - this.side * DW, 1500);
        toGo = Math.max(0, s + FIX - R) + Math.abs(c - this.side * DW);
      } else {
        this.phase = 'approach';
        // Join the centre line at 45° (that point stays put as the jet flies toward it), and no closer in than a turn short of the fix.
        const si = Math.min(s + Math.max(Math.abs(c), 1000), -(FIX + R));
        const ix = ax + sH * si, iz = az - cH * si;
        want = Math.atan2(ix - pos.x, -(iz - pos.z));
        toGo = Math.hypot(ix - pos.x, iz - pos.z);
      }
      const hT = Math.max(this.orbit ? onGlide : hFix, this.ahead + CLEAR_EN_ROUTE);
      vsd = clamp(0.1 * (hT - pos.y), this.orbit ? -30 : -45, pos.y < this.ahead + CLEAR_EN_ROUTE ? 45 : 25);
      // Fast until the last few kilometres before the turn on, then circuit speed.
      Vt = Vapp + 10 + clamp((toGo - 3000) / 60, 0, 130);
      // Slower for a big turn, so it does not take kilometres to come round.
      if (Math.abs(wrap(want - track)) > 60 * DEG) Vt = Math.min(Vt, Vapp + 50);
      // In the descending turn, well fast: ease the descent, so the turn bleeds the speed off and stays tight.
      if (this.orbit) vsd = Math.max(vsd, Math.min(0, -30 + 1.2 * (V - Vt - 10)));
      cmd.gearDown = j.gearDown;
    } else {
      const sinkGlide = gs * tg;
      const flareH = clamp(sinkGlide * 2.6, FLARE, 45);
      this.phase = agl < flareH && s > -3000 ? 'flare' : 'final';
      // Intercept: aim at the centre line about ten seconds ahead, so the turn on stays gentle at any range.
      // (Tighter close in, so a late straight-in still lines up before the wheels touch.)
      const lead = clamp(Math.min(gs * 10, 300 - 0.4 * s), 300, 2500);
      want = H + Math.atan2(-c, lead);
      // Down the glide; high, dive more steeply while far enough out to settle again; below it, hold height
      // (no climbing up to meet it) unless the ground needs it.
      const hGround = Math.max(this.envelopeAt(s), this.ahead + clearAt(-s));
      const hT = Math.max(onGlide, hGround);
      vsd = -sinkGlide + clamp(0.15 * (hT - pos.y), -15 - 15 * clamp((-s - 2000) / 1500, 0, 1), 12);
      if (pos.y > hGround && onGlide >= hGround) vsd = Math.min(vsd, 0);
      // Ground rising ahead faster than the glide's gentle correction climbs: climb as hard as it needs.
      if (pos.y < hGround) vsd = Math.max(vsd, Math.min(40, 0.2 * (hGround - pos.y)));
      // The flare sinks relative to the runway, which may itself fall or rise along the way (else a downhill strip floats it off the end).
      const surfRate = r.grade * (vel.x * Math.sin(r.heading) - vel.z * Math.cos(r.heading));
      // Fast, it puts the wheels down a little firmer rather than floating down the runway.
      const sinkTD = 1.8 + clamp((V - Vapp - 5) * 0.05, 0, 1.2);
      if (this.phase === 'flare') vsd = Math.max(vsd, surfRate - (sinkTD + ((sinkGlide - sinkTD) * agl) / flareH));
      // Circuit speed while still turning on; then a little fast while far out, slowing to approach speed by 1.5 km
      // (no faster than it can slow again on the glide).
      Vt = trackErr > 25 * DEG ? Vapp + 10 : Vapp + clamp((-s - 1500) / 100, 0, 50);
      // Never speeds up on final only to slow again: below the schedule, it holds what it has.
      Vt = Math.min(Vt, Math.max(V, Vapp + 5));
      cmd.gearDown = true;
    }
    // Never sink close to the ground short of the runway.
    // (A steep approach over high ground keeps less: as the envelope does, plus a margin.)
    const floor = clearAt(-s) + 60 + 70 * clamp((-s - 4000) / 2000, 0, 1);
    if (this.phase !== 'flare' && agl < floor && s < -2500) vsd = Math.max(vsd, (floor - agl) * 0.15);

    // Lateral: bank toward the wanted track, roll to that bank, yaw to coordinate.
    const e = wrap(want - track);
    // (Steeper turns while fast and far from final: at 45° a fast jet turns kilometres wide.)
    const maxBank = (this.phase === 'flare' ? 4 : this.established && s > -4000 && trackErr < 15 * DEG ? 25 : !this.established && V > Vapp + 40 ? 60 : 45) * DEG;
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
    cmd.airbrake = err < (this.established ? -5 : -20) || (this.orbit && pos.y > onGlide + 100);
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
      const side = c >= 0 ? 1 : -1;
      const R = this.turnRadius(this.approachSpeed(j)), DW = 2 * R + 150;
      // Out in front of the runway, near enough the line to join it at 45° or so before the fix, or well out past it.
      const direct = s < -FIX + 500 && (s + 0.5 * Math.abs(c) < -FIX || s < -FIX - R);
      // Already pointed at this end from in front of it: straight in from here (no flying out to the fix and
      // back), after a descending turn on the spot if too high close in.
      const si = this.straightIn(j, s, c, wrap(track - H), j.pos.y - yA, Math.max(j.tel.airspeed, 1), r.length);
      const orbit = si === 1 && s > -(FIX + 3000);
      let trip: number;
      if (si === 2) {
        trip = -s + Math.abs(c);
      } else if (orbit) {
        trip = -s + Math.abs(c) + 2 * Math.PI * R;
      } else if (direct) {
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
        this.glide = this.baseGlide = clamp(need + 0.3 * DEG, GLIDE, MAX_GLIDE);
        this.circuit = !direct && si === 0;
        this.established = this.orbit = false;
        this.side = side;
        if (si === 2) this.goStraightIn(Math.atan2(j.pos.y - yA, -s));
        else if (orbit) this.startOrbit(c);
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
