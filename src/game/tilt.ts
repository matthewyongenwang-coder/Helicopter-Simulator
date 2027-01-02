import { clamp } from '../sim/math';

const DEG = Math.PI / 180;

/** Steering by tilting the phone or tablet. Angles in degrees. */
export const TILT = {
  /** Hands shake: this much either side of level counts as level. */
  dead: 3.5,
  /** Tilt for full deflection: rolling it like a wheel, and tipping it forward or back. */
  roll: 26,
  pitch: 20,
  /** Smoothing, s. */
  tau: 0.07,
  /** After a turn of the screen or a new start, wait this long for the hands to settle, s. */
  settle: 0.5,
  /** No reading for this long and the joystick is back, s. */
  stale: 1,
  /** How far a helicopter leans at full tilt, and how far a jet banks. */
  lean: 38,
  bank: 75,
};

/**
 * Where "up" points, in the screen's own axes (right, top, out towards the player), from the angles a
 * browser reports (`beta`, `gamma`, degrees) and how far the screen's picture is turned (0, 90, 180, 270:
 * 90 is the device turned a quarter to the left). Unlike the angles themselves it has no jumps.
 */
export function screenUp(beta: number, gamma: number, turned: number): [number, number, number] {
  const b = beta * DEG, g = gamma * DEG, t = turned * DEG;
  const x = -Math.cos(b) * Math.sin(g), y = Math.sin(b), z = Math.cos(b) * Math.cos(g);
  return [x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t), z];
}

/** Degrees of tilt to −1…1, with the level band taken out. */
function deflect(deg: number, full: number): number {
  const over = Math.abs(deg) - TILT.dead;
  return over <= 0 ? 0 : Math.sign(deg) * Math.min(1, over / (full - TILT.dead));
}

/** The tilt of the device against how the player was holding it when the flight began (or when they last pressed Level). */
export class Tilt {
  private up: [number, number, number] | null = null;
  private at = -Infinity;
  private turned = 0;
  private level: { roll: number; pitch: number } | null = null;
  private settled = -Infinity;

  /** A reading, at time `now` (s). */
  sample(beta: number | null, gamma: number | null, turned: number, now: number): void {
    if (beta === null || gamma === null || !Number.isFinite(beta) || !Number.isFinite(gamma)) return;
    const up = screenUp(beta, gamma, turned);
    if (!this.up || turned !== this.turned || now - this.at > TILT.stale) {
      this.up = up;
      this.centre(now);
    } else {
      const k = 1 - Math.exp(-Math.max(0, now - this.at) / TILT.tau);
      for (let i = 0; i < 3; i++) this.up[i] += (up[i] - this.up[i]) * k;
    }
    this.turned = turned;
    this.at = now;
  }

  /** However the device is held now is level. */
  centre(now: number): void {
    this.level = null;
    this.settled = now + TILT.settle;
  }

  /** Readings are coming in. */
  live(now: number): boolean {
    return now - this.at < TILT.stale;
  }

  /** −1…1: right edge down is +roll, top edge away from the player is +pitch (nose down). Null without readings. */
  read(now: number): { roll: number; pitch: number } | null {
    if (!this.up || !this.live(now)) return null;
    const [x, y, z] = this.up;
    const roll = Math.asin(clamp(-x, -1, 1)) / DEG, pitch = Math.atan2(y, z) / DEG;
    if (!this.level) {
      if (now >= this.settled) this.level = { roll, pitch };
      return { roll: 0, pitch: 0 };
    }
    const back = ((pitch - this.level.pitch + 540) % 360) - 180;
    return { roll: deflect(roll - this.level.roll, TILT.roll), pitch: deflect(-back, TILT.pitch) };
  }
}

/**
 * Tilt as stick input. The sticks command how fast an aircraft rolls; a tilted phone should instead say how
 * far: it leans as the phone leans, and levels when the phone is level. `att` is the attitude now (radians,
 * nose up and right wing down positive). With the phone level and the aircraft nearly so, exactly nothing:
 * then the hover assist has the controls. A jet's nose goes by rate, so that it can pull through a turn.
 */
export function tiltStick(t: { roll: number; pitch: number }, att: { roll: number; pitch: number }, jet: boolean): { roll: number; pitch: number } {
  const to = (want: number, now: number, asked: number): number => {
    const off = want - now;
    return !asked && Math.abs(off) < 2.5 * DEG ? 0 : clamp(off / (jet ? 0.7 : 0.6), -1, 1);
  };
  const roll = to(t.roll * (jet ? TILT.bank : TILT.lean) * DEG, att.roll, t.roll);
  return { roll, pitch: jet ? t.pitch : to(t.pitch * TILT.lean * DEG, -att.pitch, t.pitch) };
}

/**
 * iPhones and iPads hand out the motion sensors only when asked, and only from a tap.
 * True when they may be read (elsewhere there is nothing to ask).
 */
export async function askMotion(): Promise<boolean> {
  const D = (globalThis as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
  if (!D) return false;
  if (typeof D.requestPermission !== 'function') return true;
  try {
    return (await D.requestPermission()) === 'granted';
  } catch {
    return false;
  }
}

/** How far the screen's picture is turned, 0, 90, 180 or 270. */
export function screenTurned(): number {
  const a = (window as { orientation?: number }).orientation ?? screen.orientation?.angle ?? 0;
  return ((a % 360) + 360) % 360;
}
