/**
 * The B53: a 9 megaton bomb the B-52 really carried, and what one does to the country under it.
 * Everything here is a plain function of distance and time, so the flight model, the scenery
 * shaders, the sound and every player's game agree without sending each other any of it.
 *
 * Distances are for 9 Mt burst at the surface, from the published overpressure curves: the
 * fireball reaches 2.2 km, reinforced concrete goes down out to 6.5 km (20 psi), every ordinary
 * building out to 14.5 km (5 psi), and it burns people and starts fires out to 28 km.
 */
export const NUKE = {
  name: 'B53',
  yieldMt: 9,
  /** Everything inside is gone the instant it bursts, m. */
  fireball: 2200,
  /** Even concrete is down to its footings, m. */
  heavy: 6500,
  /** Nothing in reach of the shock survives inside this, on the ground or flying, m. */
  kill: 14500,
  /** Windows, light damage and burns reach this far, m. */
  reach: 28000,
  crater: { r: 420, depth: 62, lip: 13, edge: 1.9 },
  fall: {
    /** The main parachute opens this high above the ground, and never sooner than `chuteMin` s after release. */
    chuteAgl: 1100,
    chuteMin: 2.5,
    /** How long the canopies take to fill, s. */
    fill: 2.6,
    /** Speed under the full canopies, and in free fall, m/s. */
    sink: 26,
    terminal: 330,
    /** Hardest the canopies may brake it, m/s². */
    jerk: 55,
    /** It never bursts sooner than this after release: on the ground already, it lies there and waits, s. */
    fuze: 40,
  },
  /** Size of what others have to hit, and how much of a beating it takes before it fails, in weapon damage. */
  target: { radius: 2.4, hp: 900 },
  /** Seconds after one bursts before a match allows another, and in the open world. */
  cooldown: 180,
  openCooldown: 20,
  /** What bursting one is worth to the side that dropped it, by mode (each kill counts as usual on top). */
  bonus: { tdm: 5, koth: 60, ctf: 1, dom: 80 } as Record<string, number>,
} as const;

/** Peak overpressure at `r` metres, psi. */
export const overpressure = (r: number): number => 5 * Math.pow(NUKE.kill / Math.max(60, r), 1.73);

/** How far the shock has travelled `t` seconds after the burst, m: far faster than sound at first, then at its speed. */
export const shockRadius = (t: number): number => (t <= 0 ? 0 : 343 * t + 2900 * (1 - Math.exp(-t / 2.5)));

/** When the shock reaches `r` metres, s. */
export function shockTime(r: number): number {
  let lo = 0, hi = r / 343 + 1;
  for (let k = 0; k < 40; k++) {
    const m = (lo + hi) / 2;
    if (shockRadius(m) < r) lo = m;
    else hi = m;
  }
  return hi;
}

/** Damage the shock does to a vehicle or a person at `r` metres: 1 is a whole vehicle's worth, over 1 leaves nothing. */
export function shockHarm(r: number): number {
  const p = overpressure(r);
  if (r <= NUKE.kill) return 3;
  return p <= 1.6 ? 0 : (0.6 * (p - 1.6)) / 3.4;
}

/** How much of a building's height is left at the edges of each zone: none in the fireball, a heap further out. */
export const HEAPS = { fireball: 0.02, heavy: 0.12, kill: 0.24, past: 7500 } as const;

/** How much of a building's height is left standing at `r` metres (0–1), once the shock is past. */
export function standing(r: number): number {
  const H = HEAPS, ease = (k: number) => k * k * (3 - 2 * k), at = (a: number, b: number) => Math.min(1, Math.max(0, (r - a) / (b - a)));
  if (r <= NUKE.heavy) return H.fireball + (H.heavy - H.fireball) * at(NUKE.fireball, NUKE.heavy);
  if (r <= NUKE.kill) return H.heavy + (H.kill - H.heavy) * at(NUKE.heavy, NUKE.kill);
  return H.kill + (1 - H.kill) * ease(at(NUKE.kill, NUKE.kill + H.past));
}

/** Trees are blown flat out to here, m; past it they keep standing. */
export const TREES_DOWN = 20000;

/** The crater: how far the ground moves at `d` metres from the middle of one. */
export function craterDelta(d: number): number {
  const { r, depth, lip, edge } = NUKE.crater;
  if (d >= r * edge) return 0;
  if (d <= r) return -depth + (depth + lip) * (d / r) * (d / r);
  const k = 1 - (d - r) / (r * (edge - 1));
  return lip * k * k;
}

/** A falling bomb's motion: position, velocity, how long it has fallen and how far its canopies are open. */
export interface NukeFall {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  /** 0 packed, 1 full. */
  chute: number;
  landed: boolean;
}

const G = 9.81;

/** Advance a falling bomb by `dt` seconds. `ground(x, z)` is the surface it lands on. */
export function stepFall(n: NukeFall, dt: number, ground: (x: number, z: number) => number): void {
  const F = NUKE.fall;
  n.age += dt;
  if (n.landed) return;
  const agl = n.y - ground(n.x, n.z);
  if (n.chute > 0 || (n.age >= F.chuteMin && agl < F.chuteAgl)) n.chute = Math.min(1, n.chute + dt / F.fill);
  const v = Math.hypot(n.vx, n.vy, n.vz) || 1e-6;
  // Drag as a share of gravity at its terminal speed: the bare case, then the canopies filling.
  const area = n.chute * n.chute;
  let drag = G * (v * v) * ((1 - area) / (F.terminal * F.terminal) + area / (F.sink * F.sink));
  drag = Math.min(drag, F.jerk, v / Math.max(1e-3, dt) * 0.5);
  n.vx -= (n.vx / v) * drag * dt;
  n.vy -= (n.vy / v) * drag * dt + G * dt;
  n.vz -= (n.vz / v) * drag * dt;
  n.x += n.vx * dt;
  n.y += n.vy * dt;
  n.z += n.vz * dt;
  const g = ground(n.x, n.z);
  if (n.y <= g) {
    n.y = g;
    n.vx = n.vy = n.vz = 0;
    n.landed = true;
  }
}

/** Step a fall may be taken in without losing its shape: short while it is fast, longer once it hangs. */
const stride = (n: NukeFall) => (n.chute >= 1 && Math.abs(n.vy) < 40 ? 0.4 : 0.1);

/** Where a bomb let go like this comes down, and when it bursts (s after now). */
export function nukeImpact(from: NukeFall, ground: (x: number, z: number) => number): { x: number; y: number; z: number; t: number } {
  const n = { ...from };
  const t0 = n.age;
  for (let k = 0; k < 4000 && !n.landed; k++) stepFall(n, stride(n), ground);
  return { x: n.x, y: n.y, z: n.z, t: Math.max(n.age, NUKE.fall.fuze) - t0 };
}
