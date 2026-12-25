import { canTransform, isFoot, isGround, isJet, type FormKind, type VehicleSpec } from '../data/vehicles';
import type { Body } from './body';
import { GroundVehicle } from './ground';
import { Jet } from './jet';
import { Soldier } from './soldier';
import type { Action } from '../data/controls';
import { TUNING } from '../data/tuning';
import { ActionState, type Bindings } from './controls';
import { deriveAircraft } from './derive';
import { Helicopter, type SpawnOptions } from './helicopter';
import { Transformer } from './transformer';
import { neutralInput, type ControlInput, type Environment } from './types';

export const FIXED_DT = 1 / TUNING.stepHz;

/** The keys that change an Osprey's shape. */
const SHAPES = { formHeli: 'heli', formJet: 'jet', formGround: 'ground' } as const;

/** Keys that mean something only to whoever is at the vehicle's own controls. */
const AT_THE_WHEEL = new Set<Action>(['engineToggle', 'autohoverToggle', 'wheelBrake', 'gearToggle', 'flyByWireToggle', 'cameraNext', 'zoom', 'troops', 'landingLight']);

export interface KeyEvent {
  /** Seconds from the start of the script. */
  t: number;
  press?: string;
  release?: string;
}

/**
 * The flight model on a fixed 120 Hz clock, driven by key codes.
 * The game feeds it real key events and frame times; tests feed it scripts.
 */
export class Simulation {
  /** The vehicle being simulated (for one that changes shape, the shape it has now). */
  body: Body;
  /** The Osprey: its three shapes and the parts that move between them. */
  readonly shape: Transformer | null;
  /** The last change of shape asked for, for the game to take: what, and why not (null: under way). */
  shapeAsk: { form: FormKind; refused: string | null } | null = null;
  readonly actions: ActionState;
  readonly input: ControlInput = neutralInput();
  /** The driver's hands are elsewhere (flying a drone): the vehicle stands on its brakes whatever keys are held. */
  hold = false;
  time = 0;
  /** Fraction of a step left over after the last advance(), for render interpolation. */
  alpha = 0;
  private acc = 0;
  /** One-shot game actions (camera, pause…) collected for the shell. */
  private gameActions: Action[] = [];

  constructor(data: VehicleSpec, env: Environment, spawn: SpawnOptions, bindings?: Bindings, seed = 1) {
    this.shape = canTransform(data.id) ? new Transformer(env, seed) : null;
    this.body = this.shape ? this.shape.body : isJet(data) ? new Jet(data, env) : isGround(data) ? new GroundVehicle(data, env) : isFoot(data) ? new Soldier(data, env) : new Helicopter(deriveAircraft(data), env, seed);
    if (this.shape) this.shape.spawn(spawn);
    else this.body.spawn(spawn);
    this.actions = new ActionState(bindings);
  }

  /** The helicopter, for helicopter-only code and the flight-model tests. */
  get heli(): Helicopter {
    return this.body as Helicopter;
  }

  keyDown(code: string): boolean {
    return this.actions.keyDown(code);
  }
  keyUp(code: string): boolean {
    return this.actions.keyUp(code);
  }

  /** As if the key for a one-shot action had been tapped. */
  press(a: Action): void {
    this.actions.tap(a);
  }

  /** One-shot non-flight actions pressed since the last call. */
  takeGameActions(): Action[] {
    const out = this.gameActions;
    this.gameActions = [];
    return out;
  }

  /** Run exactly one fixed step. */
  tick(): void {
    const input = this.input;
    this.actions.readAxes(input);
    if (this.hold) {
      input.pitch = input.roll = input.yaw = 0;
      input.collective = 1;
    }
    input.engineToggle = input.autohoverToggle = input.brakeToggle = input.gearToggle = input.fbwToggle = false;
    for (const a of this.actions.takePressed()) {
      if (this.hold && AT_THE_WHEEL.has(a)) continue;
      if (a === 'engineToggle') input.engineToggle = true;
      else if (a === 'autohoverToggle') input.autohoverToggle = true;
      else if (a === 'wheelBrake') input.brakeToggle = true;
      else if (a === 'gearToggle') input.gearToggle = true;
      else if (a === 'flyByWireToggle') input.fbwToggle = true;
      else if (this.shape && a in SHAPES) {
        const form = SHAPES[a as keyof typeof SHAPES];
        this.shapeAsk = { form, refused: this.shape.request(form) };
      } else this.gameActions.push(a);
    }
    input.airbrake = this.actions.isHeld('airbrake');
    this.shape?.before(FIXED_DT, input);
    this.body.step(FIXED_DT, input);
    if (this.shape?.after(FIXED_DT)) this.body = this.shape.body;
    this.time += FIXED_DT;
  }

  /** Advance by real elapsed time, running as many fixed steps as fit (capped). */
  advance(dtReal: number, maxSteps = 12): number {
    this.acc += Math.min(dtReal, 0.25);
    let n = 0;
    while (this.acc >= FIXED_DT && n < maxSteps) {
      this.tick();
      this.acc -= FIXED_DT;
      n++;
    }
    if (this.acc > FIXED_DT) this.acc = FIXED_DT; // drop time we could not simulate
    this.alpha = this.acc / FIXED_DT;
    return n;
  }

  /** Run for a number of seconds with the keys as they are. Returns after ticking. */
  run(seconds: number, each?: (sim: Simulation) => void): void {
    const steps = Math.round(seconds * TUNING.stepHz);
    for (let i = 0; i < steps; i++) {
      this.tick();
      if (each) each(this);
    }
  }

  /** Replay a key script, then keep running until `until` seconds. */
  play(script: KeyEvent[], until: number, each?: (sim: Simulation) => void): void {
    const events = [...script].sort((a, b) => a.t - b.t);
    const t0 = this.time;
    let i = 0;
    const steps = Math.round(until * TUNING.stepHz);
    for (let s = 0; s < steps; s++) {
      const t = s * FIXED_DT;
      while (i < events.length && events[i].t <= t + 1e-9) {
        const e = events[i++];
        if (e.press) this.keyDown(e.press);
        if (e.release) this.keyUp(e.release);
      }
      this.tick();
      if (each) each(this);
    }
    void t0;
  }
}
