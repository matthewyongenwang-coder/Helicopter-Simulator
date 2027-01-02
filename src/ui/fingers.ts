import type { Action } from '../data/controls';

/** A stick under a thumb: where it was taken hold of and where the thumb is, in pixels. */
interface Grip {
  id: number;
  cx: number;
  cy: number;
  x: number;
  y: number;
}

export type Part = 'stick' | 'lever' | 'look' | { press: Action; aims: boolean };

/** How far a thumb moves from the middle to the edge of a stick, and the share of that which does nothing. */
export const STICK = { reach: 50, dead: 0.14, leverDead: 0.3 };

/**
 * Which finger is on what. Each finger keeps the part it came down on until it lifts, however many others come
 * and go; a finger the system takes away (a call, a swipe, the edge of the screen) lets go like any other.
 */
export class Fingers {
  stick: Grip | null = null;
  lever: Grip | null = null;
  readonly held = new Set<Action>();
  /** When the view was last dragged, or a gun fired by it. */
  private looks = new Map<number, { x: number; y: number }>();
  private presses = new Map<number, Action>();

  /** A finger comes down on a part. True when it took hold of it. */
  down(id: number, part: Part, x: number, y: number, centre?: { x: number; y: number }): boolean {
    this.up(id);
    if (part === 'stick' || part === 'lever') {
      // A second finger on a stick in use is left out.
      if (this[part]) return false;
      this[part] = { id, cx: centre?.x ?? x, cy: centre?.y ?? y, x, y };
      return true;
    }
    if (part === 'look') this.looks.set(id, { x, y });
    else {
      this.presses.set(id, part.press);
      this.held.add(part.press);
      if (part.aims) this.looks.set(id, { x, y });
    }
    return true;
  }

  /** It moved: how far it drags the view, or null when it does not. */
  move(id: number, x: number, y: number): { dx: number; dy: number } | null {
    for (const g of [this.stick, this.lever]) if (g?.id === id) {
      g.x = x;
      g.y = y;
      return null;
    }
    const l = this.looks.get(id);
    if (!l) return null;
    const dx = x - l.x, dy = y - l.y;
    l.x = x;
    l.y = y;
    return { dx, dy };
  }

  up(id: number): void {
    if (this.stick?.id === id) this.stick = null;
    if (this.lever?.id === id) this.lever = null;
    this.looks.delete(id);
    const a = this.presses.get(id);
    this.presses.delete(id);
    if (a && ![...this.presses.values()].includes(a)) this.held.delete(a);
  }

  /** Everything let go at once. */
  clear(): void {
    this.stick = this.lever = null;
    this.looks.clear();
    this.presses.clear();
    this.held.clear();
  }

  get looking(): boolean {
    return this.looks.size > 0;
  }

  /** The left stick, −1 to 1 each way (right, up), with a round dead middle. */
  axes(): { x: number; y: number } {
    const g = this.stick;
    if (!g) return { x: 0, y: 0 };
    const dx = (g.x - g.cx) / STICK.reach, dy = (g.cy - g.y) / STICK.reach, n = Math.hypot(dx, dy);
    if (n <= STICK.dead) return { x: 0, y: 0 };
    const k = Math.min(1, (n - STICK.dead) / (1 - STICK.dead)) / n;
    return { x: dx * k, y: dy * k };
  }

  /** The right stick: each way has its own dead middle, so that climbing straight up does not turn. */
  leverAxes(): { x: number; y: number } {
    const g = this.lever, D = STICK.leverDead;
    if (!g) return { x: 0, y: 0 };
    const one = (d: number) => {
      const n = Math.abs(d) / STICK.reach;
      return n <= D ? 0 : Math.sign(d) * Math.min(1, (n - D) / (1 - D));
    };
    return { x: one(g.x - g.cx), y: one(g.cy - g.y) };
  }
}
