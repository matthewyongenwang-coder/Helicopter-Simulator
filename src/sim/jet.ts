import type { JetData } from '../data/vehicles';
import type { SpawnOptions } from './body';
import { clamp, DEG, G, smoothstep, Vec3 } from './math';
import { JetAutoland } from './jetAutoland';
import { GunshipOrbit } from './gunshipOrbit';
import { RigidBody } from './rigid';
import { SurfaceKind, type ControlInput, type Environment } from './types';

/**
 * A fly-by-wire fighter. Lift comes from the wing's angle of attack (linear up
 * to the stall, falling away past it), drag from a parabolic polar plus a
 * transonic rise, thrust from the engines with afterburner past the detent.
 * The stick does not move control surfaces directly: like the real jets' flight
 * computers it commands a pitch and roll rate, held within the g limit and the
 * angle-of-attack limiter, and authority fades at low airspeed (not with
 * thrust vectoring). Hands off, the jet holds its attitude.
 *
 * Controls: W/S pitch (nose down/up), A/D roll, Q/E rudder, Space/Shift throttle
 * (afterburner past 95 %), U gear, Z airbrake (wheel brakes on the ground), B parking brake,
 * X autoland (the game hands it the nearest runway), V fly-by-wire off / on (F-22 only: with it off the
 * angle-of-attack limiter is gone and the g ceiling and pitch rate are raised by a gain that grows with
 * engine thrust and fades with speed; autoland turns it back on).
 *
 * There is no takeoff or landing assist: no flare, no tail-strike protection and no limit on how fast the
 * nose can rotate on the runway. The pilot flies the flare and the rotation; a scraped tail dents the jet.
 */
export class Jet extends RigidBody {
  readonly kind = 'jet' as const;
  /** Throttle lever 0–1 and engine spool 0–1. */
  throttle = 0;
  spool = 0;
  gearDown = true;
  /** Gear travel 0 (up) – 1 (down). */
  gearPos = 1;
  airbrakeOut = 0;
  /** Angle of attack and sideslip, rad; Mach number. */
  alpha = 0;
  beta = 0;
  mach = 0;
  afterburner = false;
  /** Flight control limiters (g clamp, alpha limiter) active. Only the F-22 can turn them off. */
  fbwOn = true;
  /** Nose-authority gain of fly-by-wire off over fly-by-wire on (1 when on). */
  fbwGain = 1;
  /**
   * A tiltrotor between shapes (sim/transformer.ts): how much of its weight the nozzles may hold (0–1),
   * so it neither falls nor stalls before the wings carry it, and how hard they brake it (0–1).
   */
  vtol = 0;
  vtolBrake = 0;
  /** What the nozzles are holding now, as a share of the weight (for drawing them). */
  vtolLift = 0;
  /** How far behind the CG the main wheels are, m (the weight pitches the nose down about them). */
  private readonly mainArm: number;
  /** Total drag coefficient this frame (for telemetry and tests). */
  cd = 0;
  /** Gear leg compression per wheel, m. */
  readonly gearCompression: number[];
  private readonly k: number;
  private readonly c: number;
  private readonly rest: number;
  private readonly wind = new Vec3();
  private readonly va = new Vec3();
  private readonly vb = new Vec3();
  private readonly v = new Vec3();
  private readonly r = new Vec3();
  private readonly ld = new Vec3();
  private startClock = 0;
  /**
   * The stick as the flight computer sees it. Keys are all-or-nothing, so roll eases in
   * over about a third of a second (and out a little faster) instead of snapping to full
   * rate; pitch and yaw ease in quickly so they stay crisp.
   */
  private stickRoll = 0;
  private stickPitch = 0;
  private stickYaw = 0;
  readonly autoland = new JetAutoland();
  /** A gunship's pylon-turn autopilot round a locked point (the game engages it). */
  readonly orbit = new GunshipOrbit();
  /** What the wheels and brakes see this step: the pilot's input, or the autoland's. */
  private readonly ctl: ControlInput = { pitch: 0, roll: 0, yaw: 0, collective: 0, engineToggle: false, autohoverToggle: false, brakeToggle: false, gearToggle: false, airbrake: false };

  constructor(readonly data: JetData, env: Environment) {
    super(env, data.fuel.capacity, data.mass.empty + data.mass.crew + data.mass.payloadStd);
    const d = data, m = this.mass();
    const n = d.gear.points.length;
    this.k = (m * G) / (n * d.gear.stroke * 0.5);
    this.c = 2 * 0.5 * Math.sqrt(this.k * (m / n));
    this.gearCompression = d.gear.points.map(() => 0);
    const mains = d.gear.points.filter((pt) => pt[2] > 0);
    this.mainArm = mains.length ? mains.reduce((a, pt) => a + pt[2], 0) / mains.length : 0.3;
    this.rest = -Math.min(...d.gear.points.map((p) => p[1])) - d.gear.stroke * 0.5;
    // Mass sits in the fuselage: smaller radii of gyration than a uniform box.
    this.boxInertia(m, d.body.length, d.body.width, d.body.height * 0.6, 0.6);
    const L = d.body.length, span = d.wing.span;
    this.hull = d.hull ? d.hull.map(([x, y, z, r]) => ({ x, y, z, r })) : [
      { x: 0, y: -0.6, z: -L * 0.42, r: 0.45 },
      { x: 0, y: -0.7, z: -L * 0.1, r: 0.6 },
      { x: 0, y: -0.2, z: L * 0.3, r: 0.45 },
      { x: 0, y: 0.5, z: L * 0.42, r: 0.4 },
      { x: -span * 0.47, y: -0.2, z: L * 0.12, r: 0.3 },
      { x: span * 0.47, y: -0.2, z: L * 0.12, r: 0.3 },
      { x: 0, y: 1.6, z: L * 0.4, r: 0.4 },
    ];
  }

  get fuelCapacity(): number {
    return this.data.fuel.capacity;
  }

  get restHeight(): number {
    return this.rest;
  }

  mass(): number {
    const d = this.data;
    return d.mass.empty + d.mass.crew + d.mass.payloadStd + this.fuel;
  }

  override spawn(o: SpawnOptions): void {
    super.spawn(o);
    this.airbrakeOut = 0;
    this.stickRoll = this.stickPitch = this.stickYaw = 0;
    this.fbwOn = true;
    this.fbwGain = 1;
    this.autoland.disengage();
    this.orbit.disengage();
    this.vtol = this.vtolBrake = this.vtolLift = 0;
    this.autohover.engaged = this.autohover.active = false;
    if (o.airborne) {
      this.pos.set(o.x, o.y, o.z);
      this.gearDown = false;
      this.gearPos = 0;
      this.engine = 'running';
      this.spool = this.throttle = 0.85;
      this.brake = false;
      const sp = o.speed ?? 220;
      this.q.rotate(this.t1.set(0, 0, -sp), this.vel);
    } else {
      this.gearDown = true;
      this.gearPos = 1;
      this.engine = 'off';
      this.spool = this.throttle = 0;
      this.brake = true;
    }
    this.gearCompression.fill(this.data.gear.stroke * 0.5);
    this.refreshAttitude();
  }

  /** Carry on from another shape of the same vehicle (sim/transformer.ts), whose place and motion it already has: full throttle, wheels coming up. */
  takeOver(running: boolean): void {
    this.airbrakeOut = 0;
    this.stickRoll = this.stickPitch = this.stickYaw = 0;
    this.fbwOn = true;
    this.fbwGain = 1;
    this.autoland.disengage();
    this.orbit.disengage();
    this.autohover.engaged = this.autohover.active = false;
    this.engine = running ? 'running' : 'off';
    this.throttle = 1;
    this.spool = running ? 0.85 : 0;
    this.gearDown = false;
    this.gearPos = 1;
    this.brake = false;
    this.vtol = 1;
    this.vtolBrake = 0;
    this.refreshAttitude();
  }

  protected forces(dt: number, input: ControlInput): void {
    const d = this.data, w = d.wing, h = d.handling;
    const m = this.mass();
    // Autoland: X engages it (the game finds the runway); any stick or throttle input takes over again.
    const al = this.autoland;
    if (input.fbwToggle && h.fbwToggle && !this.destroyed) this.fbwOn = !this.fbwOn;
    const orb = this.orbit;
    if (input.autohoverToggle && !this.destroyed) {
      // A gunship in its orbit: X breaks the orbit (a second press starts the autoland).
      if (orb.engaged) orb.disengage();
      else if (al.engaged) al.disengage();
      else if (!this.tel.onGround && this.engine === 'running') al.engage(this.throttle);
    }
    const handsOn = input.pitch !== 0 || input.roll !== 0 || input.collective !== 0;
    if (al.engaged && handsOn) al.disengage();
    if (orb.engaged && (handsOn || al.engaged)) orb.disengage();
    // The landing computer flies through the limiters: engaging it (or any V press while it flies) puts them back on.
    if (al.engaged) this.fbwOn = true;
    const ap = al.update(this, dt) ?? orb.update(this, dt);
    this.autohover.engaged = al.engaged || orb.engaged;
    this.autohover.active = ap !== null;
    if (input.brakeToggle) this.brake = !this.brake;
    // Never up with weight on the wheels: checked now, not from the last tick (a fresh jet has had none).
    if (input.gearToggle && !this.destroyed && !(this.gearDown && (this.tel.onGround || this.wheelsTouching()))) this.gearDown = !this.gearDown;
    if (ap?.gearDown) this.gearDown = true;
    this.gearPos = clamp(this.gearPos + (this.gearDown ? dt : -dt) / 4, 0, 1);
    const ctl = this.ctl;
    ctl.pitch = input.pitch;
    ctl.roll = input.roll;
    ctl.yaw = ap ? ap.steer : input.yaw;
    ctl.airbrake = ap ? ap.airbrake : input.airbrake;
    if (ap?.brake) this.brake = true;
    this.airbrakeOut = clamp(this.airbrakeOut + (ctl.airbrake ? dt : -dt) * 1.5, 0, 1);

    // Engine: J starts it, or advancing the throttle does; a few seconds to light and spool.
    if (input.engineToggle) {
      if (this.engine === 'running' || this.engine === 'starting') this.engine = 'off';
      else if (this.fuel > 0 && !this.destroyed) {
        this.engine = 'starting';
        this.startClock = 0;
      }
    }
    if (this.engine === 'off' && input.collective > 0 && this.fuel > 0 && !this.destroyed) {
      this.engine = 'starting';
      this.startClock = 0;
    }
    if (this.engine === 'starting') {
      this.startClock += dt;
      if (this.startClock > 3.5) this.engine = 'running';
    }
    const running = this.engine === 'running' && !this.destroyed;
    this.throttle = ap ? ap.throttle : clamp(this.throttle + input.collective * dt * 0.55, 0, 1);
    const target = running ? Math.max(0.12, this.throttle) : this.engine === 'starting' ? 0.12 * (this.startClock / 3.5) : 0;
    this.spool += (target - this.spool) * Math.min(1, dt / (target > this.spool ? d.engine.spool : d.engine.spool * 0.6));
    this.afterburner = running && !h.heavy && d.engine.abKN > d.engine.dryKN && this.throttle > 0.95 && this.spool > 0.9;
    this.rotorN = this.spool;

    // Air data.
    this.env.wind(this.pos.x, this.pos.y, this.pos.z, this.time, this.wind);
    const va = this.va.copy(this.vel).sub(this.wind);
    const V = va.len();
    const rho = this.env.density(this.pos.y);
    const qd = 0.5 * rho * V * V;
    const vb = this.q.rotateInv(va, this.vb);
    this.alpha = V > 1 ? Math.atan2(-vb.y, -vb.z) : 0;
    this.beta = V > 1 ? Math.asin(clamp(vb.x / V, -1, 1)) : 0;
    const sound = 340 - 0.004 * Math.max(0, this.pos.y);
    this.mach = V / sound;

    // Lift: linear to the stall, then falling away.
    const a = this.alpha, aDeg = Math.abs(a) / DEG;
    let cl = w.cl0 + w.clAlpha * a;
    const stall = smoothstep(w.alphaStall - 2, w.alphaStall + 14, aDeg);
    cl = clamp(cl, -w.clMax, w.clMax) * (1 - 0.55 * stall);
    // Past 90° (flying backwards) there is no useful lift.
    if (aDeg > 80) cl *= Math.max(0, 1 - (aDeg - 80) / 10);
    // A wreck has lost most of its wing: it falls, and the air tears at it.
    if (this.destroyed) cl *= 0.15;
    const lift = qd * w.area * cl;
    const wave = 0.028 * smoothstep(0.82, 1.05, this.mach) - 0.01 * smoothstep(1.2, 1.8, this.mach);
    // Form drag of the airframe at high alpha: small while the wing still flies, large once it stalls,
    // so a hard pull (a loop, a break turn) keeps enough energy to come round.
    const bluff = 0.9 * Math.sin(Math.min(Math.PI / 2, Math.abs(a))) ** 2 * (0.2 + 0.8 * stall);
    // Per-aircraft form drag with angle of attack (the F-22's big airframe and vectoring nozzles).
    const aoaDrag = (w.cdAlpha ?? 0) * Math.sin(Math.min(Math.PI / 2, Math.abs(a))) ** 2;
    const cd = w.cd0 + w.k * cl * cl + wave + w.gearDrag * this.gearPos + w.brakeDrag * this.airbrakeOut + bluff + aoaDrag + (this.destroyed ? 0.12 : 0);
    this.cd = cd;
    const drag = qd * w.area * cd;
    if (V > 1) {
      const vx = va.x / V, vy = va.y / V, vz = va.z / V;
      // Lift is square to the airflow, in the plane of the body's up axis.
      const ld = this.ld.cross(this.right, this.t1.set(vx, vy, vz));
      const ll = ld.len();
      if (ll > 1e-6) this.F.addScaled(ld, lift / ll);
      this.F.addScaled(this.t1, -drag);
      // Side force from sideslip.
      this.F.addScaled(this.right, -qd * w.area * 0.35 * this.beta);
    }
    // Thrust, thinning with altitude.
    const prop = d.engine.prop;
    const lapse = Math.pow(rho / 1.225, 0.75) * (prop ? 1 : 1 + 0.25 * Math.min(1.2, this.mach));
    let T = 0;
    if (running || this.engine === 'starting') {
      if (prop) {
        // Turboprops: shaft power through the propellers, so thrust falls away as speed builds.
        const P = prop.kw * 1000 * this.spool * lapse;
        T = Math.min(prop.staticKN * 1000 * this.spool * lapse, (prop.efficiency * P) / Math.max(V, 1));
      } else T = (this.afterburner ? d.engine.abKN : d.engine.dryKN * this.spool) * 1000 * lapse;
    }
    this.F.addScaled(this.fwd, T);
    this.vtolLift = 0;
    if (this.vtol > 0 && running) {
      // Nozzles turned down: whatever the wings do not yet lift, along the way the nose points and no further down.
      const along = Math.min(0, this.fwd.y * Math.max(0, this.vel.dot(this.fwd)));
      const need = clamp(-this.F.y + m * 1.6 * (along - this.vel.y), 0, m * G * 1.8) * this.vtol;
      this.F.y += need;
      this.vtolLift = need / (m * G);
      this.F.addScaled(this.right, -this.vel.dot(this.right) * m * 0.7 * this.vtol);
    }
    if (this.vtolBrake > 0 && V > 1) this.F.addScaled(va, (-m * Math.min(24, V * 0.35) * this.vtolBrake) / V);

    // Flight control system: rate commands, held inside the g and alpha limits.
    const auth = this.destroyed ? 0.01 : h.vectoring ? clamp(0.55 + V / (h.controlSpeed * 2), 0.55, 1) : clamp((V - 15) / h.controlSpeed, 0.04, 1);
    const air = !this.tel.onGround || V > GROUND_CONTROL_SPEED;
    // Pitch control comes in smoothly on the runway: none at a standstill, full at GROUND_CONTROL_SPEED.
    const pitchGate = this.tel.onGround ? smoothstep(0, GROUND_CONTROL_SPEED, V) : 1;
    this.stickRoll = ease(this.stickRoll, input.roll, dt, 2.8, 4.5);
    this.stickPitch = ease(this.stickPitch, input.pitch, dt, 7, 9);
    this.stickYaw = ease(this.stickYaw, input.yaw, dt, 6, 8);
    // Fly-by-wire off: the pitch rate and g ceiling are raised by a gain that comes from the engines' actual
    // thrust (spool, afterburner, altitude) and shrinks with speed. Slow, pitch authority is lost sooner.
    const tf = clamp(T / (d.engine.abKN * 1000), 0, 1);
    const adv = this.fbwOn ? 1 : fbwOffGain(tf, V, h.controlSpeed);
    this.fbwGain = adv;
    let authP = auth; // pitch control power; roll and yaw keep `auth`
    if (!this.fbwOn) {
      const slow = smoothstep(0, h.controlSpeed * FBW_SLOW_SPEED, V);
      authP *= slow + (1 - slow) * FBW_SLOW_HOLD * tf;
    }
    let qc = ap ? ap.wx : -this.stickPitch * h.pitchRate * DEG * adv;
    // The command may ask past the g limit; the wing's lift (and the alpha limiter) caps what it gets.
    // With fly-by-wire off (F-22) the g ceiling is raised by the same gain, and the alpha limiter below is gone.
    const gMax = (h.gLimit * 1.5 * G) / Math.max(V, 30);
    qc = clamp(qc, -gMax * 0.5 * adv, gMax * adv);
    // The limiter eases the pull off as alpha nears its limit. At flying speeds that is just short of
    // the stall, where the wing turns hardest; only a vectoring jet, slow, may point its nose past it.
    const highAlpha = h.vectoring ? smoothstep(h.controlSpeed * 2.2, h.controlSpeed * 1.2, V) : 0;
    const lim = (Math.min(w.aoaLimit, w.alphaStall - 3) + Math.max(0, w.aoaLimit - w.alphaStall + 3) * highAlpha) * DEG;
    if (this.fbwOn) {
      if (qc > 0) qc *= clamp((lim - a) / (6 * DEG), 0, 1);
      if (qc < 0) qc *= clamp((lim + a + 10 * DEG) / (6 * DEG), 0, 1);
    }
    // On its nozzles with the stick let go, it levels itself.
    const level = !ap && this.vtol > 0.05 && input.pitch === 0 && input.roll === 0 && !this.destroyed;
    if (level) qc = clamp(1.8 * (0.05 - this.att.pitch), -0.7, 0.7);
    const pc = ap ? ap.wz : level ? clamp(2.2 * this.att.roll, -1.6, 1.6) : -this.stickRoll * h.rollRate * DEG * clamp(V / (h.controlSpeed * 1.6), 0.08, 1);
    const yc = ap ? ap.wy : -this.stickYaw * h.yawRate * DEG;
    const om = this.omega;
    // Roll is held softer than pitch, so the wings come round smoothly rather than snapping.
    const kq = 11 * authP, kr = 7 * auth, ky = 6 * auth;
    let Mctl = this.Ixx * kq * pitchGate * (qc - om.x);
    {
      const vRot = h.rotateKmh / 3.6;
      const hold = 1 - smoothstep(1, 15, this.tel.radarAlt - this.rest); // 1 on the runway, 0 once climbing
      if (hold > 0.001) {
        const cap = (ROT_MARGIN * m * G * this.mainArm * (V / vRot) ** 2) / hold;
        Mctl = clamp(Mctl, -cap, cap);
      }
    }
    this.M.x += Mctl;
    // The tail and body align the nose with the flight path in pitch; with no control power left (very slow)
    // the nose drops toward the airflow.
    {
      const alignFadeP = this.destroyed ? 0.05 : 1 - smoothstep(0, w.alphaStall * ALIGN_FADE_END, aDeg);
      this.M.x += pitchGate * (-a * qd * w.area * w.span * ALIGN_PITCH * alignFadeP - a * qd * w.area * 1.2 * (1 - authP));
    }
    if (air) {
      this.M.z += this.Izz * kr * (pc - om.z);
      this.M.y += this.Iyy * ky * (yc - om.y);
      // Alignment with the flight path, weaker as angle of attack grows (zero past 60% of the stall angle).
      const alignFade = this.destroyed ? 0.05 : 1 - smoothstep(0, w.alphaStall * ALIGN_FADE_END, aDeg);
      // Weathervane: the fin turns the nose into the airflow.
      this.M.y += -this.beta * qd * w.area * w.span * 0.09 * alignFade;
    }
    this.cmd.wx = qc;
    this.cmd.wz = pc;

    touching(this, dt, ctl, m, running, V);
    this.tel.vibration = 0.35 * stall * Math.min(1, qd / 20000) + (this.afterburner ? 0.06 : 0);
    const t = this.tel;
    t.airspeed = V;
    t.thrust = T;
    t.torque = prop ? this.spool : T / (d.engine.abKN * 1000);
    t.collective = this.throttle;
    t.rotorRpm = this.spool;
    t.power = T * V;
    const lf = this.F.dot(this.up) / (m * G) + 1;
    t.gLoad += (lf - t.gLoad) * Math.min(1, dt * 10);
    const burn = (d.fuel.burnRated / 3600) * (this.afterburner ? 3.2 : d.fuel.idleFraction + (1 - d.fuel.idleFraction) * this.spool);
    t.fuelFlow = running ? burn : 0;
    this.fuel = Math.max(0, this.fuel - t.fuelFlow * dt);
    if (this.fuel <= 0 && running) this.engine = 'off';
    t.warnings = 0;
  }

  /** Shot down: it rolls over and drops a wing. */
  protected override tumble(): void {
    if (this.tel.onGround) return;
    const k = Math.sin(this.time * 91.7) > 0 ? 1 : -1;
    this.omega.x -= 0.35;
    this.omega.y += k * 0.5;
    this.omega.z += k * 1.8;
  }

  /** Any wheel on (or within a hand's breadth of) the ground at this moment. */
  private wheelsTouching(): boolean {
    const d = this.data;
    return d.gear.points.some((p) => {
      const r = this.toWorld(p[0], p[1], p[2], this.r).sub(this.pos);
      const wy = this.pos.y + r.y;
      this.env.surface(this.pos.x + r.x, this.pos.z + r.z, wy + 0.5, this.hit);
      return this.hit.height - (wy - d.gear.stroke * 0.5) > -0.3;
    });
  }

  /** Landing gear and hull against the ground. */
  contacts(dt: number, input: ControlInput, m: number, V: number): number {
    const d = this.data;
    let n = 0, load = 0;
    if (this.gearPos > 0.95) {
      d.gear.points.forEach((p, i) => {
        const r = this.toWorld(p[0], p[1], p[2], this.r).sub(this.pos);
        const wx = this.pos.x + r.x, wy = this.pos.y + r.y, wz = this.pos.z + r.z;
        this.env.surface(wx, wz, wy + 0.5, this.hit);
        const x = this.hit.height - (wy - d.gear.stroke * 0.5);
        if (x <= 0) {
          this.gearCompression[i] = Math.max(0, this.gearCompression[i] - dt);
          return;
        }
        n++;
        this.gearCompression[i] = Math.min(d.gear.stroke, x);
        const nrm = this.t2.set(this.hit.nx, this.hit.ny, this.hit.nz);
        this.pointVel(r, this.v);
        const vn = this.v.dot(nrm);
        if (-vn > this.impact) this.impact = -vn;
        let fn = this.k * Math.min(x, d.gear.stroke) - this.c * vn;
        if (x > d.gear.stroke) fn += this.k * 10 * (x - d.gear.stroke);
        fn = Math.max(0, fn);
        load += fn;
        // The nose wheel steers with the rudder at taxi speeds.
        let fx = this.fwd.x, fz = this.fwd.z;
        if (i === 0) {
          const st = -input.yaw * 0.6 * clamp(1 - V / 45, 0.05, 1);
          const c = Math.cos(st), s = Math.sin(st);
          fx = this.fwd.x * c - this.right.x * s;
          fz = this.fwd.z * c - this.right.z * s;
        }
        const wf = this.t1.set(fx, 0, fz).normalize();
        const vl = this.v.x * wf.x + this.v.z * wf.z;
        const vs = this.v.x * -wf.z + this.v.z * wf.x;
        // Every wheel brakes (anti-skid, short strips): a jet stops in well under a kilometre.
        const braking = this.brake || (input.airbrake && this.throttle < 0.3);
        const roll = -Math.tanh(vl / 0.5) * (braking ? 0.85 : 0.02) * fn;
        const lat = -Math.tanh(vs / 0.3) * 0.8 * fn;
        this.applyAt(nrm.x * fn + wf.x * roll - wf.z * lat, nrm.y * fn, nrm.z * fn + wf.z * roll + wf.x * lat, r);
      });
    }
    const hullTouch = this.hullContacts(m);
    if (hullTouch > 0 && !this.destroyed) {
      // A belly landing on a runway can be survived slowly; anything else at speed cannot.
      // A scrape (a tail strike, a belly slide) wears the airframe; hitting hard destroys it.
      // With the gear down a scrape is a tail strike: it dents the jet, it does not wreck it.
      const gear = this.gearPos > 0.95;
      if (this.impact > d.damage.crash || (V > 60 && this.impact > 3 && !gear)) this.destroy('Crashed');
      else this.takeHit(0.0006 * V * dt * 60 * (gear ? 0.1 : 1), gear ? 'Tail strike' : 'Crashed');
    }
    if (n > 0) {
      if (this.impact > d.damage.crash) this.destroy('Crashed');
      else if (this.impact > d.damage.hardLanding) this.takeHit(((this.impact - d.damage.hardLanding) / (d.damage.crash - d.damage.hardLanding)) * 0.5, 'Hard landing');
      if (this.impact > 0.5) this.noteImpact(this.impact);
    }
    if (this.hit.kind === SurfaceKind.Water && this.pos.y < 1) this.destroy('Ditched');
    this.tel.gearLoad = load / (m * G);
    return n + hullTouch;
  }
}

/**
 * Nose-authority gain with fly-by-wire off, as a multiple of the computer's pitch rate and g ceiling.
 * thrustFrac is actual thrust over the sea-level afterburner thrust. Always at least 1. At low speed it is
 * FBW_BASE (limiters off) plus up to FBW_POWER more with full thrust; past `controlSpeed`-scaled speeds
 * the whole gain fades toward FBW_FLOOR of itself, so at high speed the advantage is small but never gone.
 */
const FBW_BASE = 0.0;
const FBW_POWER = 0.5;
const FBW_FLOOR = 0.2;
/**
 * Fly-by-wire off, slow: the control surfaces lose their bite sooner as airspeed drops (full only above
 * FBW_SLOW_SPEED × controlSpeed, so about 100 m/s for the F-22), and only engine thrust holds some of the
 * authority back (up to FBW_SLOW_HOLD of it at full thrust).
 */
const FBW_SLOW_SPEED = 2.2;
const FBW_SLOW_HOLD = 0.6;
function fbwOffGain(thrustFrac: number, V: number, controlSpeed: number): number {
  const fade = FBW_FLOOR + (1 - FBW_FLOOR) * (1 - smoothstep(controlSpeed * 3.3, controlSpeed * 10, V));
  return 1 + (FBW_BASE + FBW_POWER * clamp(thrustFrac, 0, 1)) * fade;
}

/**
 * Aerodynamic alignment: with the stick still, the airframe slowly swings its nose toward the flight path
 * (pitch from the tail and body, yaw from the fin). The restoring moment is ALIGN_PITCH (or the fin's 0.09)
 * times angle of attack (or sideslip), and fades to nothing as the angle of attack climbs to ALIGN_FADE_END
 * of the stall angle, so it is small and gets weaker the harder the jet is flown. All jets.
 */
const ALIGN_PITCH = 0.025;
const ALIGN_FADE_END = 0.6;
/** On the runway the flight controls bite fully from this speed, m/s; below it pitch control ramps in smoothly. */
const GROUND_CONTROL_SPEED = 40;
/**
 * On the runway the pitch torque the controls can make grows like dynamic pressure (V squared), as control surfaces
 * do: ROT_MARGIN times the weight moment about the main wheels at rotate speed. So the nose comes up as speed builds
 * (about 0.7 x rotate speed for 2.0) instead of the computer's huge torque lifting it at the first nonzero speed.
 * Handed over to the full computer torque over the first 15 m of climb.
 */
const ROT_MARGIN = 2.0;


/** Move a smoothed stick toward the key input, faster when centring than when deflecting. */
function ease(cur: number, want: number, dt: number, up: number, back: number): number {
  const rate = Math.abs(want) > Math.abs(cur) && Math.sign(want) === Math.sign(cur || want) ? up : back;
  return cur + clamp(want - cur, -rate * dt, rate * dt);
}

/** Ground contact, and whether the jet is resting on something. */
function touching(j: Jet, dt: number, input: ControlInput, m: number, running: boolean, V: number): void {
  const n = j.contacts(dt, input, m, V);
  j.tel.onGround = n > 0;
  void running;
}
