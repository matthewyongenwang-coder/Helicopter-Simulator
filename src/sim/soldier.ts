import type { SoldierData } from '../data/soldiers';
import type { SpawnOptions } from './body';
import { G, type Vec3 } from './math';
import { RigidBody } from './rigid';
import { SurfaceKind, type ControlInput, type Environment } from './types';

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

/** How a soldier moves. Speeds are in the soldier's data; these are the same for everyone. */
export const FOOT = {
  /** How quickly the feet reach the speed asked for (1/s), on the ground and in the air. */
  grip: 11,
  airGrip: 1.6,
  /** Landing faster than this hurts; at `deadly` it kills, m/s (about 4 m and 14 m of fall). */
  hurt: 9,
  deadly: 16.5,
  /** Slopes steeper than this cannot be climbed (normal's y), only slid down. */
  steep: 0.62,
  /** How far the feet follow the ground down without leaving it, m (kerbs, stairs, hillsides). */
  stick: 0.55,
  /** Swimming: how deep the feet hang below the water, and the speed. */
  swimDepth: 1.25,
  swim: 1.7,
  /** Going down a rope, m/s. */
  rope: 5.5,
  /** Sprint: seconds from full to empty, from empty to full, and how full it must be to start again once spent. */
  tire: 11,
  rest: 7,
  again: 0.25,
  /** Kneeling down or standing up takes this long, s. */
  kneelTime: 0.22,
  /** Step sounds: metres between footfalls, walking and sprinting. */
  stride: 0.78,
  sprintStride: 1.15,
};

/**
 * A player on foot. Not a rigid body that tips over but an upright figure that walks where the
 * view points: two spheres (legs and chest) keep it out of walls, the feet follow the ground,
 * stairs and roofs, and gravity does the rest.
 */
export class Soldier extends RigidBody {
  readonly kind = 'foot' as const;
  readonly fuelCapacity = 0;
  readonly restHeight: number;
  /** Which way they look: the game sets it from the camera (clockwise from north, up positive). */
  lookYaw = 0;
  lookPitch = 0;
  /** Sights up: slower, and no sprint. The game sets it. */
  aiming = false;
  /** Asked to kneel, and how far down they are (0 standing, 1 kneeling). */
  kneeling = false;
  kneel = 0;
  stamina = 1;
  sprinting = false;
  swimming = false;
  /** Sliding down a rope: straight down at a set speed until the feet touch. */
  roped = false;
  /** Riding in someone else's vehicle: where it is and how it moves (the game keeps it up to date). */
  carried: { x: number; y: number; z: number; vx: number; vy: number; vz: number } | null = null;
  /** Where the stride is (radians, for the drawn legs) and footfalls so far (for the sound). */
  gait = 0;
  steps = 0;
  private stepAcc = 0;
  private spent = false;
  private grounded = true;
  private wet = 0;

  constructor(readonly data: SoldierData, env: Environment) {
    super(env, 0, data.mass.empty);
    this.restHeight = data.move.centre;
    this.brake = false;
  }

  mass(): number {
    return this.data.mass.empty;
  }

  /** Height of the feet. */
  get feet(): number {
    return this.pos.y - this.restHeight;
  }

  /** Height of the eyes now. */
  get eye(): number {
    const m = this.data.move;
    return this.feet + m.eye + (m.kneelEye - m.eye) * this.kneel;
  }

  /** How tall they stand now. */
  get height(): number {
    const m = this.data.move;
    return m.height + (m.kneelHeight - m.height) * this.kneel;
  }

  override spawn(o: SpawnOptions): void {
    super.spawn(o);
    this.brake = false;
    this.pos.y = o.y + this.restHeight;
    this.lookYaw = o.heading ?? 0;
    this.lookPitch = 0;
    this.kneeling = this.sprinting = this.swimming = this.spent = this.aiming = false;
    this.kneel = 0;
    this.stamina = 1;
    this.wet = 0;
    this.carried = null;
    this.roped = !!o.airborne;
    this.grounded = !this.roped;
    this.tel.onGround = this.grounded;
    this.tel.gearLoad = this.grounded ? 1 : 0;
  }

  protected forces(): void {}

  override step(dt: number, input: ControlInput): void {
    this.time += dt;
    this.impact = 0;
    if (this.destroyed) {
      this.fall(dt);
      this.afterStep(dt);
      return;
    }
    if (this.carried) {
      const c = this.carried;
      this.pos.set(c.x, c.y, c.z);
      this.vel.set(c.vx, c.vy, c.vz);
      this.q.setFromHPR(this.lookYaw, 0, 0);
      this.omega.set(0, 0, 0);
      this.kneeling = this.sprinting = this.grounded = this.roped = false;
      this.kneel = 0;
      this.afterStep(dt);
      return;
    }
    const m = this.data.move, v = this.vel;
    if (input.autohoverToggle && !this.roped) this.kneeling = !this.kneeling;
    if (this.swimming) this.kneeling = false;
    this.kneel += clamp((this.kneeling ? 1 : 0) - this.kneel, -dt / FOOT.kneelTime, dt / FOOT.kneelTime);

    // Where the keys ask to go, turned to where the view points.
    let f = input.pitch, r = input.roll;
    const ask = Math.hypot(f, r);
    if (ask > 1) {
      f /= ask;
      r /= ask;
    }
    const wantsRun = input.collective < 0 && f > 0.3 && !this.aiming && !this.swimming;
    if (this.stamina <= 0) this.spent = true;
    else if (this.stamina >= FOOT.again) this.spent = false;
    this.sprinting = wantsRun && !this.spent && this.stamina > 0;
    if (this.sprinting) this.kneeling = false;
    this.stamina = clamp(this.stamina + (this.sprinting ? -dt / FOOT.tire : dt / FOOT.rest), 0, 1);
    let speed = this.swimming ? FOOT.swim : this.sprinting ? m.sprint : m.walk + (m.kneelSpeed - m.walk) * this.kneel;
    if (this.aiming && !this.swimming) speed *= m.aimSpeed;
    // Sideways and backwards are slower than forwards.
    if (!this.swimming) speed *= f < 0 ? 0.72 : 1 - 0.14 * Math.abs(r) * (1 - Math.max(0, f));
    const s = Math.sin(this.lookYaw), c = Math.cos(this.lookYaw);
    const wx = (s * f + c * r) * speed, wz = (-c * f + s * r) * speed;

    if (this.roped) {
      const k = 1 - Math.exp(-3 * dt);
      v.x += (0 - v.x) * k;
      v.z += (0 - v.z) * k;
      v.y += (-FOOT.rope - v.y) * Math.min(1, dt * 6);
    } else {
      const k = 1 - Math.exp(-(this.grounded || this.swimming ? FOOT.grip : FOOT.airGrip) * dt);
      v.x += (wx - v.x) * k;
      v.z += (wz - v.z) * k;
      if (this.grounded && input.collective > 0 && this.kneel < 0.5 && !this.swimming) {
        v.y = m.jump;
        this.grounded = false;
        this.pos.y += 0.02;
      } else if (this.grounded && input.collective > 0 && this.kneeling) this.kneeling = false;
    }

    this.move(dt, v);
    // Facing the way they look, with the stride keeping time with the ground covered.
    this.q.setFromHPR(this.lookYaw, 0, 0);
    this.omega.set(0, 0, 0);
    const over = Math.hypot(v.x, v.z);
    if (this.grounded && over > 0.4) {
      const stride = this.sprinting ? FOOT.sprintStride : FOOT.stride;
      this.gait += (over * dt * Math.PI) / stride;
      this.stepAcc += over * dt;
      if (this.stepAcc >= stride) {
        this.stepAcc -= stride;
        this.steps++;
      }
    } else this.stepAcc = 0;
    this.afterStep(dt);
  }

  /** Move by the velocity, keeping out of walls and on the ground. */
  private move(dt: number, v: Vec3): void {
    const p = this.pos, R = this.data.move.radius;
    if (!this.grounded && !this.swimming && !this.roped) v.y -= G * dt;
    const ox = p.x, oz = p.z;
    p.x += v.x * dt;
    p.z += v.z * dt;
    if (!this.grounded || this.swimming) p.y += v.y * dt;

    // Walls: the legs' sphere clears anything low enough to step on, the chest's stops the rest.
    if (this.env.collide) {
      const feet = this.feet, top = feet + this.height;
      for (let pass = 0; pass < 2; pass++) {
        let any = false;
        for (const y of [feet + 0.62 + R, Math.max(feet + 0.62 + R, top - R)]) {
          if (!this.env.collide(p.x, y, p.z, R, this.sc)) continue;
          const { nx, ny, nz, depth } = this.sc, h = Math.hypot(nx, nz);
          any = true;
          if (h > 0.25) {
            // Pushed out level, so a wall never lifts them.
            const out = Math.min(0.4, depth);
            p.x += (nx / h) * out;
            p.z += (nz / h) * out;
            const into = (v.x * nx + v.z * nz) / h;
            if (into < 0) {
              if (-into > 9 && pass === 0) this.impact = Math.max(this.impact, -into);
              v.x -= (nx / h) * into;
              v.z -= (nz / h) * into;
            }
          } else if (ny < 0 && v.y > 0) v.y = 0; // a ceiling
        }
        if (!any) break;
      }
    }

    // The ground: probed at the feet, so a ledge up to a step high counts as ground and the roof overhead does not.
    const h = this.hit;
    this.env.surface(p.x, p.z, this.feet, h);
    const water = h.kind === SurfaceKind.Water;
    if (water) {
      this.wet = Math.min(1, this.wet + dt * 1.8);
      this.roped = false;
      const float = h.height - FOOT.swimDepth * this.wet;
      if (!this.swimming && this.feet > float + 0.15) {
        // Still falling toward it: water breaks a fall.
        if (this.grounded) this.grounded = false;
        if (this.feet > h.height - 0.2 && v.y < -1) return;
      }
      if (!this.swimming && v.y < -4) this.impact = 0;
      this.swimming = true;
      this.grounded = false;
      v.y += ((float - this.feet) * 6 - v.y) * Math.min(1, dt * 8);
      return;
    }
    if (this.swimming) {
      // Out of the water: up on to the bank, no higher than a scramble.
      if (h.height > this.feet + 2.2) {
        p.x = ox;
        p.z = oz;
        return;
      }
      this.swimming = false;
      this.wet = 0;
      v.y = 0;
      this.grounded = true;
    }
    this.wet = 0;
    // Too steep to climb: the step is undone and they slide.
    if (this.grounded && h.ny < FOOT.steep && h.kind === SurfaceKind.Terrain && h.height > this.feet + 0.002) {
      p.x = ox;
      p.z = oz;
      v.x = h.nx * 3;
      v.z = h.nz * 3;
      this.env.surface(p.x, p.z, this.feet, h);
    }
    const feet = this.feet;
    if (feet <= h.height + (this.grounded ? FOOT.stick : 0) && (this.grounded || v.y <= 0.01)) {
      if (!this.grounded && !this.roped) this.land(-v.y);
      this.roped = false;
      this.grounded = true;
      v.y = 0;
      // Up steps quickly but not in a jolt; down with the ground.
      const target = h.height + this.restHeight, gap = target - p.y;
      p.y += Math.abs(gap) < 0.02 ? gap : gap * Math.min(1, dt * (gap > 0 ? 22 : 30));
      if (gap > 0.9) p.y = target;
    } else if (this.grounded) this.grounded = false;
    if (this.impact > 0) this.hurt(this.impact, 'Hit a wall');
  }

  private land(speed: number): void {
    this.noteImpact(speed);
    this.hurt(speed, 'Fell');
  }

  private hurt(speed: number, why: string): void {
    if (speed > FOOT.hurt) this.takeHit((speed - FOOT.hurt) / (FOOT.deadly - FOOT.hurt), why);
  }

  /** Dead: they drop where they are. */
  private fall(dt: number): void {
    const v = this.vel, p = this.pos, k = Math.exp(-5 * dt);
    v.x *= k;
    v.z *= k;
    this.env.surface(p.x, p.z, this.feet, this.hit);
    const floor = this.hit.height - (this.hit.kind === SurfaceKind.Water ? FOOT.swimDepth : 0);
    v.y -= G * dt;
    p.x += v.x * dt;
    p.z += v.z * dt;
    p.y = Math.max(floor + this.restHeight, p.y + v.y * dt);
    if (this.feet <= floor + 0.01) v.y = 0;
    this.grounded = this.feet <= floor + 0.05;
  }

  protected override afterStep(dt: number): void {
    super.afterStep(dt);
    const t = this.tel;
    t.onGround = this.grounded;
    t.gearLoad = this.grounded ? 1 : 0;
    t.airspeed = t.groundSpeed;
  }
}
