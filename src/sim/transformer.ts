import { FORM_RULES, OSPREY, OSPREY_GROUND, OSPREY_HELI, OSPREY_JET, type OspreyForm } from '../data/osprey';
import type { Body, SpawnOptions } from './body';
import { deriveAircraft } from './derive';
import { GroundVehicle } from './ground';
import { Helicopter } from './helicopter';
import { Jet } from './jet';
import { clamp, smoothstep, Vec3 } from './math';
import { OspreyJoints } from './ospreyJoints';
import { SurfaceKind, type ControlInput, type Environment, type SphereContact } from './types';

/**
 * A vehicle that changes shape: three bodies, one of them flying (or driving) at a time, and the
 * joints that take it from one to the next. Pressing for a shape starts the parts moving; the
 * bodies change over at the moment the parts could really carry it:
 *
 *   helicopter to jet     at once. The nozzles hold it up while the rotors fold and it gathers speed.
 *   jet to helicopter     the nozzles brake it and hold it up until the rotors are turning again.
 *   helicopter to ground  it settles, and changes over when its six wheels take the weight.
 *   ground to helicopter  it stands on its wheels until the rotors are up to speed.
 *
 * A new press at any point turns it round from wherever it has got to.
 */
export class Transformer {
  readonly bodies: { heli: Helicopter; jet: Jet; ground: GroundVehicle };
  readonly joints = new OspreyJoints('heli');
  /** The shape it is heading for, and the one that is flying or driving now. */
  form: OspreyForm = 'heli';
  bodyForm: OspreyForm = 'heli';
  /** Counts body changes, so the game can follow them. */
  swaps = 0;
  /** Share of the jet's weight the nozzles are allowed to hold, easing on and off. */
  private lift = 0;
  private slow = 0;
  private at = new Vec3();
  private hit: SphereContact = { depth: 0, nx: 0, ny: 0, nz: 0 };

  constructor(private env: Environment, seed = 1) {
    this.bodies = {
      heli: new Helicopter(deriveAircraft(OSPREY_HELI), env, seed),
      jet: new Jet(OSPREY_JET, env),
      ground: new GroundVehicle(OSPREY_GROUND, env),
    };
  }

  get body(): Body {
    return this.bodies[this.bodyForm];
  }

  /** On its way to a shape it has not reached. */
  get busy(): boolean {
    return this.bodyForm !== this.form || !this.joints.arrived(this.form);
  }

  spawn(o: SpawnOptions): void {
    this.form = this.bodyForm = 'heli';
    this.joints.snap('heli');
    this.lift = this.slow = 0;
    this.bodies.heli.spawn(o);
  }

  /** Ask for a shape. Returns why not, or null when it has begun. */
  request(form: OspreyForm): string | null {
    const b = this.body, t = b.tel;
    if (b.destroyed || form === this.form) return null;
    if (form === 'jet' && this.bodyForm !== 'jet') {
      if (this.bodyForm === 'ground') return 'Take off as a helicopter first';
      if (t.onGround || t.radarAlt < 1) return 'Lift off first, then go to jet';
    }
    if (form === 'ground' && this.bodyForm !== 'ground') {
      if (this.bodyForm === 'jet' && !t.onGround) return 'Go to helicopter first, then land';
      if (t.surfaceKind === SurfaceKind.Water) return 'No ground under you to drive on';
      if (t.radarAlt > FORM_RULES.groundAgl) return `Get below ${FORM_RULES.groundAgl} m to drop the wheels`;
      if (t.groundSpeed > FORM_RULES.groundSpeed) return 'Slow down to drop the wheels';
    }
    if (form === 'heli' && this.bodyForm === 'ground' && !this.rotorRoom()) return 'No room here for the rotors';
    this.form = form;
    return null;
  }

  /** Whether both rotors would turn clear of walls where it stands: their hubs, and round their rims with a little to spare. */
  private rotorRoom(): boolean {
    const b = this.body, H = OSPREY.hinge, lift = this.bodies.heli.restHeight - b.restHeight;
    for (const side of [-1, 1]) {
      for (let i = 0; i <= 12; i++) {
        const r = i ? OSPREY.rotor + 0.5 : 0, a = (i * Math.PI) / 6;
        b.q.rotate(this.at.set(side * (H.x + OSPREY.wing) + Math.cos(a) * r, H.y + OSPREY.hub + lift, H.z + Math.sin(a) * r), this.at);
        if (this.env.collide?.(b.pos.x + this.at.x, b.pos.y + this.at.y, b.pos.z + this.at.z, 0.4, this.hit)) return false;
      }
    }
    return true;
  }

  /** Before the body's step: ease the controls that a change of shape needs, leaving the rest to the pilot. */
  before(dt: number, input: ControlInput): void {
    const b = this.body;
    if (b instanceof Jet) {
      const airborne = !b.tel.onGround, V = b.tel.airspeed;
      const back = this.form !== 'jet';
      // Held up by the nozzles from the change until the wings carry it, and again on the way back.
      const want = !airborne || b.destroyed ? 0 : back ? 1 : this.lift > 0 ? 1 - smoothstep(FORM_RULES.liftFade[0], FORM_RULES.liftFade[1], V) : 0;
      this.lift = back || want < this.lift ? this.lift + clamp(want - this.lift, -dt * 1.5, dt * 0.8) : want;
      this.slow = clamp(this.slow + (back ? dt : -dt) * 0.9, 0, 1);
      b.vtol = this.lift;
      b.vtolBrake = airborne ? this.slow : 0;
      if (back) {
        b.throttle = Math.max(0, b.throttle - dt * 1.5);
        b.gearDown = true;
        b.autoland.disengage();
        input.collective = 0;
        input.autohoverToggle = false;
        if (!airborne) b.brake = true;
      }
    } else if (b instanceof Helicopter && this.form === 'ground' && !b.destroyed) {
      // Set it down gently while the wheels come out.
      b.brake = true;
      if (b.tel.onGround) input.collective = -1;
      else {
        input.collective = 0;
        b.autohover.engaged = true;
        if (b.autohover.holdAlt !== null) b.autohover.holdAlt -= dt * (0.7 + 0.35 * Math.min(6, b.tel.radarAlt));
      }
    } else if (b instanceof GroundVehicle && this.form !== 'ground') {
      // Stand still for the rotors.
      input.pitch = 0;
      input.collective = 1;
    }
  }

  /** After the body's step: move the parts, and change bodies when they are ready. True when it did. */
  after(dt: number): boolean {
    const b = this.body, t = b.tel, J = this.joints;
    if (b.destroyed) return false;
    J.update(dt, this.form, { speed: t.airspeed, low: t.radarAlt < 9, onWheels: this.bodyForm === 'ground' });
    if (this.form === this.bodyForm) return false;
    if (this.form === 'jet') {
      this.change('jet');
      return true;
    }
    if (this.form === 'heli') {
      const up = J.tilt > 0.93 && J.spread > 0.93 && J.spin > 0.85;
      if (!up || (this.bodyForm === 'jet' ? t.airspeed > FORM_RULES.rotorSpeed + 6 : t.groundSpeed > 2.5)) return false;
      this.change('heli');
      return true;
    }
    if (J.wheels < 0.96 || t.groundSpeed > FORM_RULES.groundSpeed || !(t.onGround || t.radarAlt < 0.3)) return false;
    this.change('ground');
    return true;
  }

  private change(to: OspreyForm): void {
    const a = this.body, b = this.bodies[to] as Body, from = this.bodyForm;
    b.pos.copy(a.pos);
    b.vel.copy(a.vel);
    b.q.copy(a.q);
    b.omega.copy(a.omega);
    b.health = a.health;
    b.fuel = a.fuel;
    b.destroyed = false;
    b.destroyedReason = '';
    b.rotorOk = b.tailRotorOk = true;
    Object.assign(b.att, a.att);
    Object.assign(b.tel, a.tel);
    const run = b.fuel > 0;
    if (b instanceof Helicopter) b.takeOver(run, from === 'jet');
    else if (b instanceof Jet) {
      b.takeOver(run);
      this.lift = 1;
      this.slow = 0;
    } else (b as GroundVehicle).takeOver(run);
    this.bodyForm = to;
    this.swaps++;
  }
}
