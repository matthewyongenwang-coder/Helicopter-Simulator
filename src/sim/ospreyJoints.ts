import { FORM_RULES, OSPREY, type OspreyForm } from '../data/osprey';

/** What the joints need to know about the moment: how fast it is going, and how close the ground is. */
export interface JointContext {
  /** Airspeed, m/s. */
  speed: number;
  /** Close enough to the ground that a rotor facing forward would dig in. */
  low: boolean;
  /** Resting on its own six wheels (so the rotors may stop). */
  onWheels: boolean;
}

/** A moving part: it eases toward its target from wherever it is, at whatever speed it has. */
class Joint {
  v = 0;
  target: number;
  /** `pace`: how quickly it follows, 1/s (it arrives in about five divided by this). */
  constructor(public x: number, private readonly pace: number) {
    this.target = x;
  }
  step(dt: number): void {
    const w = this.pace;
    this.v += (w * w * (this.target - this.x) - 2 * w * this.v) * dt;
    this.x += this.v * dt;
  }
  set(x: number): void {
    this.x = this.target = x;
    this.v = 0;
  }
  get settled(): boolean {
    return Math.abs(this.x - this.target) < 0.02 && Math.abs(this.v) < 0.08;
  }
}

const SWEEP_JET = OSPREY.sweepJet / OSPREY.sweepGround;

/** Where every part ends up in each shape. */
const FINAL: Record<OspreyForm, { tilt: number; spread: number; spin: number; sweep: number; wheels: number; guns: number; tail: number; shutter: number; nozzle: number }> = {
  heli: { tilt: 1, spread: 1, spin: 1, sweep: 0, wheels: 0, guns: 0, tail: 0, shutter: 0, nozzle: 0 },
  jet: { tilt: 0, spread: 0, spin: 0, sweep: SWEEP_JET, wheels: 0, guns: 0, tail: -1, shutter: 0, nozzle: 1 },
  ground: { tilt: 0, spread: 0, spin: 0, sweep: 1, wheels: 1, guns: 1, tail: 1, shutter: 1, nozzle: 0 },
};
type JointName = keyof (typeof FINAL)['heli'];
const NAMES = Object.keys(FINAL.heli) as JointName[];

/**
 * The Osprey's moving parts. There is no script or clock: each part waits for the ones that must
 * be out of its way (blades fold only once the rotor has stopped, wings sweep only once the
 * blades are in), so a change of shape can be turned round at any moment and every part simply
 * comes back from where it was. The game that flies it and the games that only watch both run
 * this, from nothing but the shape it is heading for.
 */
export class OspreyJoints {
  readonly joints: Record<JointName, Joint>;

  constructor(form: OspreyForm = 'heli') {
    const f = FINAL[form];
    this.joints = {
      tilt: new Joint(f.tilt, 4.2),
      spread: new Joint(f.spread, 6.5),
      spin: new Joint(f.spin, 3.6),
      sweep: new Joint(f.sweep, 4.2),
      wheels: new Joint(f.wheels, 5),
      guns: new Joint(f.guns, 4.6),
      tail: new Joint(f.tail, 5),
      shutter: new Joint(f.shutter, 6),
      nozzle: new Joint(f.nozzle, 6),
    };
  }

  /** Nacelles: 1 straight up, 0 facing forward. */
  get tilt(): number { return this.joints.tilt.x; }
  /** Blades: 1 spread, 0 folded back along the nacelle. */
  get spread(): number { return this.joints.spread.x; }
  /** Rotor speed, as a share of flying speed. */
  get spin(): number { return Math.max(0, this.joints.spin.x); }
  /** Wings: 0 straight, 1 folded back along the fuselage. */
  get sweep(): number { return this.joints.sweep.x; }
  /** Road wheels: 1 down. */
  get wheels(): number { return this.joints.wheels.x; }
  /** Gun arms: 0 low on the flanks, 1 over the roof. */
  get guns(): number { return this.joints.guns.x; }
  /** Tail fins: 0 upright, −1 canted out, 1 folded in flat. */
  get tail(): number { return this.joints.tail.x; }
  /** Armour over the windscreen: 1 shut. */
  get shutter(): number { return this.joints.shutter.x; }
  /** Jet nozzles: 1 open. */
  get nozzle(): number { return this.joints.nozzle.x; }

  /** How much is moving, 0 (nothing) to 1: how hard its motors are working. */
  get motion(): number {
    let v = 0;
    // The rotors turning up is the rotors' own sound.
    for (const n of NAMES) if (n !== 'spin') v += Math.abs(this.joints[n].v);
    return Math.min(1, v / 3);
  }

  /** Straight to a shape, nothing moving. */
  snap(form: OspreyForm): void {
    for (const n of NAMES) this.joints[n].set(FINAL[form][n]);
  }

  /** How near it is to a shape: 1 when every part has arrived. */
  progress(form: OspreyForm): number {
    let off = 0;
    for (const n of NAMES) off += Math.min(1, Math.abs(this.joints[n].x - FINAL[form][n]));
    return 1 - off / NAMES.length;
  }

  arrived(form: OspreyForm): boolean {
    return NAMES.every((n) => Math.abs(this.joints[n].x - FINAL[form][n]) < 0.03 && Math.abs(this.joints[n].v) < 0.15);
  }

  update(dt: number, form: OspreyForm, c: JointContext): void {
    const J = this.joints, f = FINAL[form];
    const go = (n: JointName, when = true) => {
      if (when) J[n].target = f[n];
    };
    if (form === 'heli') {
      const swept = this.sweep > 0.35;
      go('sweep');
      go('tail');
      go('shutter');
      // The guns swing down past where the front wheels stand.
      go('guns', this.wheels < 0.4);
      if (c.low) {
        // Near the ground the nacelles stand up first: a rotor spread facing forward is taller than the wing.
        go('tilt', !swept);
        go('spread', this.tilt > 0.8);
      } else {
        go('spread', !swept);
        go('tilt', this.spread > 0.6 && c.speed < FORM_RULES.rotorSpeed);
      }
      go('spin', this.spread > 0.85);
      go('nozzle', this.spin > 0.5);
      // It stands on its wheels until the rotors can lift it.
      go('wheels', this.spin > 0.8);
    } else if (form === 'jet') {
      go('tilt');
      go('nozzle', this.tilt < 0.75);
      go('spin', this.tilt < 0.4);
      go('spread', this.tilt < 0.25 && this.spin < 0.3);
      go('sweep', this.spread < 0.5);
      go('tail', this.spread < 0.5);
      go('wheels');
      go('guns');
      go('shutter');
    } else {
      go('guns');
      go('wheels', this.guns > 0.35);
      go('nozzle');
      go('shutter', this.wheels > 0.5);
      go('spin', c.onWheels);
      go('spread', this.spin < 0.2);
      go('tilt', this.spread < 0.35);
      go('sweep', this.tilt < 0.4 && this.spread < 0.5);
      go('tail', this.sweep > 0.25);
    }
    // Short steps, so a slow frame cannot make a part overshoot.
    const n = Math.max(1, Math.ceil(dt * 90)), h = Math.min(dt, 0.25) / n;
    for (let i = 0; i < n; i++) for (const k of NAMES) J[k].step(h);
  }
}
