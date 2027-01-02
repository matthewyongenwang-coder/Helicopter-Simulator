import { DEFAULT_BINDINGS, type Action, type FlightAction } from '../data/controls';
import { TOUCH_AXIS, type TouchInput } from './touchInput';
import type { ControlInput } from './types';

export type Bindings = Record<Action, string[]>;

/**
 * Tracks which actions are held and which one-shot actions fired, from raw key
 * codes and a binding table. Pure: the DOM layer and the tests both feed it.
 */
export class ActionState {
  private bindings: Bindings;
  private codeToActions = new Map<string, Action[]>();
  private heldCodes = new Set<string>();
  private held = new Map<Action, number>();
  private pressed: Action[] = [];
  /** Fingers on the screen, on a phone or tablet. */
  touch: TouchInput | null = null;

  constructor(bindings: Bindings = DEFAULT_BINDINGS) {
    this.bindings = bindings;
    this.rebuild();
  }

  setBindings(bindings: Bindings): void {
    this.bindings = bindings;
    this.rebuild();
    this.releaseAll();
  }

  private rebuild(): void {
    this.codeToActions.clear();
    for (const action of Object.keys(this.bindings) as Action[]) {
      for (const code of this.bindings[action]) {
        const list = this.codeToActions.get(code);
        if (list) list.push(action);
        else this.codeToActions.set(code, [action]);
      }
    }
  }

  /** Returns true if the key is bound to something. */
  keyDown(code: string): boolean {
    const actions = this.codeToActions.get(code);
    if (!actions) return false;
    if (this.heldCodes.has(code)) return true; // auto-repeat
    this.heldCodes.add(code);
    for (const a of actions) {
      this.held.set(a, (this.held.get(a) ?? 0) + 1);
      this.pressed.push(a);
    }
    return true;
  }

  /** A press that no key made. */
  tap(a: Action): void {
    this.pressed.push(a);
  }

  keyUp(code: string): boolean {
    const actions = this.codeToActions.get(code);
    if (!actions) return false;
    if (!this.heldCodes.delete(code)) return true;
    for (const a of actions) {
      const n = (this.held.get(a) ?? 1) - 1;
      if (n <= 0) this.held.delete(a);
      else this.held.set(a, n);
    }
    return true;
  }

  releaseAll(): void {
    this.heldCodes.clear();
    this.held.clear();
    this.pressed.length = 0;
  }

  isHeld(action: Action): boolean {
    return this.held.has(action) || !!this.touch?.held.has(action);
  }

  /** Actions pressed since the last call. Clears the queue. */
  takePressed(): Action[] {
    if (this.pressed.length === 0) return EMPTY;
    const out = this.pressed;
    this.pressed = [];
    return out;
  }

  /** Fill the continuous axes of a ControlInput from the held flight actions. */
  readAxes(out: ControlInput): void {
    out.pitch = this.axis('pitchDown', 'pitchUp');
    out.roll = this.axis('rollRight', 'rollLeft');
    out.yaw = this.axis('yawRight', 'yawLeft');
    out.collective = this.axis('collectiveUp', 'collectiveDown');
  }

  /** A pair of keys as one axis, −1 to 1. With neither down, the touch stick's. */
  axis(pos: FlightAction, neg: FlightAction): number {
    const keys = (this.isHeld(pos) ? 1 : 0) - (this.isHeld(neg) ? 1 : 0), stick = TOUCH_AXIS[pos];
    return keys || !this.touch || !stick ? keys : this.touch[stick];
  }
}

const EMPTY: Action[] = [];
