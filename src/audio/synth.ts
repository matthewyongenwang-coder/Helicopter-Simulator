/**
 * The sounds themselves, worked out sample by sample from how the real thing makes its noise:
 * a pressure wave that jumps and dies away (Friedlander's blast curve), the hiss of gas behind
 * it, its echo off the ground, steel ringing in its own modes, rubble as thousands of small
 * knocks. Pure functions of a sample rate and a seed, run once in a worker (see `synthWorker`),
 * so playing one costs a single buffer source however rich it is.
 */

type Rng = () => number;

function random(seed: number): Rng {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Color = 'white' | 'pink' | 'brown';
type Band = 'low' | 'band' | 'high';

/** A noise generator of roughly equal loudness whatever its colour. */
function noise(color: Color, r: Rng): () => number {
  if (color === 'white') return () => r() * 2 - 1;
  if (color === 'brown') {
    let y = 0;
    return () => (y = (y + 0.045 * (r() * 2 - 1)) / 1.004) * 2.6;
  }
  let a = 0, b = 0, c = 0;
  return () => {
    const w = r() * 2 - 1;
    a = 0.99765 * a + w * 0.099;
    b = 0.963 * b + w * 0.2965;
    c = 0.57 * c + w * 1.0527;
    return (a + b + c + w * 0.1848) * 0.28;
  };
}

interface Layer {
  at?: number;
  level: number;
  color: Color;
  band: Band;
  /** Filter corner at the start and at the end of the decay, Hz. */
  f0: number;
  f1: number;
  attack: number;
  /** Time to fall to about a twentieth, s. */
  decay: number;
  q?: number;
  /** Slow random swelling: how deep (0–1) and how fast, Hz. */
  gust?: [number, number];
}

/** Filtered noise with an attack, an exponential decay and a sweeping corner. */
function layer(out: Float32Array, sr: number, r: Rng, o: Layer): void {
  const i0 = Math.floor((o.at ?? 0) * sr), n = Math.min(out.length - i0, Math.ceil((o.attack + o.decay * 2.4) * sr));
  const src = noise(o.color, r), k = 1 / (o.q ?? 0.7);
  const sweep = Math.log(o.f1 / o.f0);
  let s1 = 0, s2 = 0, g = 0, a1 = 0, a2 = 0, a3 = 0, gust = 1, from = 1, to = 1, gustAt = 0;
  const [depth, hz] = o.gust ?? [0, 1], gustN = Math.max(1, Math.floor(sr / hz));
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if ((i & 31) === 0) {
      const f = o.f0 * Math.exp(sweep * Math.min(1, t / (o.attack + o.decay)));
      g = Math.tan(Math.PI * Math.min(0.45, f / sr));
      a1 = 1 / (1 + g * (g + k));
      a2 = g * a1;
      a3 = g * a2;
      if (depth > 0) {
        if (i >= gustAt) {
          from = to;
          to = 1 - depth + depth * 2 * r() * r();
          gustAt = i + gustN * (0.5 + r());
        }
        gust += ((from + to) / 2 - gust) * Math.min(1, (32 * hz * 4) / sr);
      }
    }
    // A state-variable filter: stable however fast its corner moves.
    const v0 = src(), v3 = v0 - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3;
    s1 = 2 * v1 - s1;
    s2 = 2 * v2 - s2;
    const y = o.band === 'low' ? v2 : o.band === 'band' ? v1 * k : v0 - k * v1 - v2;
    const env = t < o.attack ? t / o.attack : Math.exp((-3 * (t - o.attack)) / o.decay);
    out[i0 + i] += y * env * gust * o.level;
  }
}

/** A blast wave passing: up at once, down through zero in `T` seconds, then a long shallow suck. */
function shock(out: Float32Array, sr: number, at: number, T: number, level: number): void {
  const i0 = Math.floor(at * sr), n = Math.min(out.length - i0, Math.ceil(T * 9 * sr)), rise = Math.max(1, Math.floor(0.00009 * sr));
  for (let i = 0; i < n; i++) {
    const x = i / sr / T;
    out[i0 + i] += level * Math.min(1, i / rise) * (1 - x) * Math.exp(-x * 0.9);
  }
}

/** Something struck: tones that are not in harmony, each dying at its own rate. `body` Hz is the lowest. */
function strike(out: Float32Array, sr: number, r: Rng, at: number, body: number, ring: number, level: number, modes = 9): void {
  const i0 = Math.floor(at * sr);
  for (let m = 0; m < modes; m++) {
    // A free plate's modes crowd together as they climb.
    const f = body * (1 + m * 0.72 + m * m * 0.11) * (0.94 + 0.12 * r());
    if (f > sr * 0.42) break;
    const T = ring / (1 + m * 0.55), a = (level * (0.5 + r())) / (1 + m * 0.65), w = (2 * Math.PI * f) / sr, ph = r() * 6.28;
    const n = Math.min(out.length - i0, Math.ceil(T * 2.2 * sr));
    const kd = Math.exp(-3 / (T * sr));
    let e = a;
    for (let i = 0; i < n; i++) {
      out[i0 + i] += e * Math.sin(w * i + ph) * Math.min(1, i / 12);
      e *= kd;
    }
  }
}

/** Many small knocks scattered over `spread` seconds, thickest early: stones, brick, scrap landing. */
function grains(out: Float32Array, sr: number, r: Rng, at: number, spread: number, count: number, level: number, lo: number, hi: number, metal = 0): void {
  for (let k = 0; k < count; k++) {
    const u = r(), t = at + spread * u * u, f = lo * Math.pow(hi / lo, r()), a = level * (0.25 + 0.75 * r() * r()) * (1 - 0.55 * u);
    if (t * sr > out.length - 64) continue;
    if (r() < metal) strike(out, sr, r, t, f, 0.05 + 0.09 * r(), a * 0.5, 4);
    else layer(out, sr, r, { at: t, level: a * 1.4, color: 'white', band: 'band', f0: f, f1: f * 0.7, attack: 0.0008, decay: 0.008 + 0.03 * r(), q: 1.2 });
  }
}

/** Bring the peak to one, press it into the ceiling a little, and fade the ends. */
function finish(out: Float32Array, sr: number, drive = 1.5, fade = 0.05): Float32Array {
  let mean = 0, peak = 1e-6;
  for (let i = 0; i < out.length; i++) mean += out[i];
  mean /= out.length;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs((out[i] -= mean)));
  const norm = Math.tanh(drive), nf = Math.min(out.length, Math.floor(fade * sr));
  for (let i = 0; i < out.length; i++) out[i] = (Math.tanh((out[i] / peak) * drive) / norm) * 0.95;
  for (let i = 0; i < nf; i++) out[out.length - 1 - i] *= i / nf;
  return out;
}

/** Make a buffer run round without a seam, by fading its last `x` seconds into its first. */
function loop(out: Float32Array, sr: number, x = 0.15): Float32Array {
  const n = Math.floor(x * sr), len = out.length - n;
  for (let i = 0; i < n; i++) {
    const u = i / n;
    out[i] = out[i] * Math.sqrt(u) + out[len + i] * Math.sqrt(1 - u);
  }
  return out.slice(0, len);
}

/**
 * One round from a gun of `mm` calibre, heard from beside it: the muzzle wave and its bounce off
 * the ground, burning gas rushing out, the action slamming, and the report running off over the land.
 */
export function gunReport(sr: number, mm: number, seed: number): Float32Array {
  const r = random(seed + mm * 7), k = Math.pow(mm / 12.7, 0.62);
  const out = new Float32Array(Math.ceil(sr * Math.min(2.6, 0.55 + 0.32 * k)));
  const T = 0.00042 * k;
  shock(out, sr, 0.001, T, 1.25);
  shock(out, sr, 0.001 + 0.0034 * (0.85 + 0.3 * r()), T * 1.25, 0.6);
  // Weight: bigger bores push a slower wave the chest feels.
  shock(out, sr, 0.0016, 0.0034 * k, 0.55 * Math.min(1.5, k));
  layer(out, sr, r, { at: 0.001, level: 0.95, color: 'white', band: 'low', f0: 11000 / Math.pow(k, 0.35), f1: 900 / k, attack: 0.0006, decay: 0.03 + 0.028 * k, q: 0.6 });
  layer(out, sr, r, { at: 0.002, level: 0.75, color: 'pink', band: 'low', f0: 1500 / Math.pow(k, 0.4), f1: 130, attack: 0.002, decay: 0.09 + 0.07 * k, q: 0.8 });
  // The bolt going home, or a chain gun's feed: a heavy slide under the report, not a tick after it.
  layer(out, sr, r, { at: 0.021 + 0.004 * r(), level: 0.14, color: 'pink', band: 'band', f0: 900 / Math.pow(k, 0.45), f1: 520 / Math.pow(k, 0.45), attack: 0.003, decay: 0.035, q: 1.1 });
  // Slap-back from whatever is standing about, then the tail.
  for (let i = 0; i < 4; i++) layer(out, sr, r, { at: 0.05 + 0.05 * i + 0.05 * r(), level: 0.16 / (1 + i * 0.5), color: 'pink', band: 'low', f0: 2400 - i * 420, f1: 260, attack: 0.004, decay: 0.09 });
  layer(out, sr, r, { at: 0.03, level: 0.15 * Math.min(1.6, k), color: 'pink', band: 'low', f0: 1300, f1: 150, attack: 0.03, decay: 0.25 + 0.2 * k, gust: [0.5, 18] });
  return finish(out, sr, 1.9);
}

/** A rotary gun held down: `rate` rounds a second from `barrels` barrels, no two quite alike, running round without a seam. */
export function gunBurst(sr: number, mm: number, rate: number, barrels: number, seed: number): Float32Array {
  const r = random(seed + rate), turns = Math.max(3, Math.round((rate * 0.7) / barrels)), shots = turns * barrels;
  const N = Math.round((shots / rate) * sr), out = new Float32Array(N), k = Math.pow(mm / 12.7, 0.62);
  const barrel = Array.from({ length: barrels }, () => 0.72 + 0.5 * r());
  const one = new Float32Array(Math.ceil(sr * 0.12));
  for (let s = 0; s < shots; s++) {
    one.fill(0);
    shock(one, sr, 0, 0.00045 * k, 1.1);
    shock(one, sr, 0.0006, 0.0021 * k, 0.8);
    layer(one, sr, r, { level: 0.75, color: 'white', band: 'low', f0: 7500, f1: 700, attack: 0.0005, decay: 0.022, q: 0.6 });
    layer(one, sr, r, { level: 0.5, color: 'pink', band: 'low', f0: 900, f1: 160, attack: 0.002, decay: 0.05 });
    const at = Math.round((s / shots) * N + (r() - 0.5) * 0.0011 * sr) + N, a = barrel[s % barrels] * (0.9 + 0.2 * r());
    for (let i = 0; i < one.length; i++) out[(at + i) % N] += one[i] * a;
  }
  return finish(out, sr, 1.7, 0);
}

/** A tank gun or howitzer from close by: a crack that hits like a door, then a long roll. */
export function cannon(sr: number, mm: number, seed: number): Float32Array {
  const r = random(seed + mm), out = new Float32Array(Math.ceil(sr * 4.2));
  shock(out, sr, 0.001, 0.0021, 1.1);
  shock(out, sr, 0.0072, 0.0026, 0.7);
  shock(out, sr, 0.002, 0.0125, 1.35);
  layer(out, sr, r, { at: 0.001, level: 1.1, color: 'white', band: 'low', f0: 9000, f1: 260, attack: 0.0008, decay: 0.16, q: 0.6 });
  layer(out, sr, r, { at: 0.004, level: 1.1, color: 'pink', band: 'low', f0: 1400, f1: 90, attack: 0.006, decay: 0.5, gust: [0.4, 30] });
  layer(out, sr, r, { at: 0.02, level: 0.62, color: 'brown', band: 'low', f0: 260, f1: 48, attack: 0.03, decay: 1.1, gust: [0.4, 9] });
  echoes(out, sr, r, 6, 0.32);
  layer(out, sr, r, { at: 0.12, level: 0.42, color: 'brown', band: 'low', f0: 420, f1: 60, attack: 0.18, decay: 1.7, gust: [0.7, 4] });
  return finish(out, sr, 2.1, 0.6);
}

/** The report coming back off hills and tree lines, later, duller and quieter each time. */
function echoes(out: Float32Array, sr: number, r: Rng, count: number, level: number): void {
  let t = 0.14;
  for (let i = 0; i < count; i++) {
    t += 0.1 + 0.22 * r();
    const a = level * (0.5 + 0.7 * r()) * Math.exp(-t * 0.75);
    shock(out, sr, t, 0.007 + 0.004 * i, a * 0.55);
    layer(out, sr, r, { at: t, level: a, color: 'pink', band: 'low', f0: 1300 / (1 + i * 0.4), f1: 110, attack: 0.012 + 0.008 * i, decay: 0.3 });
  }
}

/**
 * An explosion of `size` (1 ≈ a missile warhead): the shock and its bounce, a roar of burning
 * gas that boils rather than fades evenly, rumble rolling round the hills, and what went up coming down.
 */
export function explosion(sr: number, size: number, seed: number): Float32Array {
  const r = random(seed + Math.round(size * 100)), c = Math.cbrt(size), out = new Float32Array(Math.ceil(sr * (2.2 + 1.9 * c)));
  shock(out, sr, 0.001, 0.0024 * c, 0.9);
  shock(out, sr, 0.001 + 0.0055 * c, 0.003 * c, 0.6);
  shock(out, sr, 0.003, 0.0165 * c, 1.5);
  layer(out, sr, r, { at: 0.001, level: 1.0, color: 'white', band: 'low', f0: 7000 / c, f1: 200 / c, attack: 0.001, decay: 0.14 * Math.sqrt(c), q: 0.6 });
  layer(out, sr, r, { at: 0.006, level: 0.9, color: 'pink', band: 'low', f0: 1550 / c, f1: 95 / c, attack: 0.012, decay: 0.75 * c, gust: [0.6, 26] });
  layer(out, sr, r, { at: 0.02, level: 0.8, color: 'brown', band: 'low', f0: 300, f1: 42, attack: 0.05, decay: 1.5 * c, gust: [0.5, 8] });
  echoes(out, sr, r, 5 + Math.round(2 * c), 0.24);
  layer(out, sr, r, { at: 0.35, level: 0.4, color: 'brown', band: 'low', f0: 210, f1: 45, attack: 0.4, decay: 2 * c, gust: [0.8, 3] });
  grains(out, sr, r, 0.35, 1.6 * c, Math.round(50 + 26 * size), 0.09, 260 / c, 3000 / c);
  return finish(out, sr, 2.2, 0.8);
}

/** The same blast heard from kilometres off: no crack left, only a long uneven roll. */
export function farBlast(sr: number, seed: number): Float32Array {
  const r = random(seed + 900), out = new Float32Array(Math.ceil(sr * 6));
  shock(out, sr, 0.01, 0.024, 1);
  layer(out, sr, r, { at: 0.01, level: 1.1, color: 'brown', band: 'low', f0: 260, f1: 50, attack: 0.03, decay: 1.4, gust: [0.6, 7] });
  for (let i = 0; i < 7; i++) layer(out, sr, r, { at: 0.25 + i * 0.38 + 0.3 * r(), level: 0.6 * Math.exp(-i * 0.32) * (0.5 + r()), color: 'brown', band: 'low', f0: 230 - i * 18, f1: 45, attack: 0.12, decay: 0.9, gust: [0.7, 5] });
  return finish(out, sr, 1.6, 1.2);
}

/**
 * The shock of a nuclear burst going over: two fronts a breath apart (the blast, and its echo off
 * the ground), each a wall rather than a crack; a hurricane behind them full of what it has torn
 * loose; then the pull back toward the fire, and a roll that will not stop.
 */
export function nuclearShock(sr: number, seed: number): Float32Array {
  const r = random(seed + 1377), out = new Float32Array(Math.ceil(sr * 15));
  shock(out, sr, 0.002, 0.012, 1.1);
  shock(out, sr, 0.004, 0.085, 1.9);
  shock(out, sr, 0.46, 0.02, 0.8);
  shock(out, sr, 0.465, 0.11, 1.5);
  for (const at of [0.001, 0.46]) {
    layer(out, sr, r, { at, level: 1.1, color: 'white', band: 'low', f0: 5200, f1: 130, attack: 0.002, decay: 0.5, q: 0.6 });
    layer(out, sr, r, { at, level: 1.2, color: 'pink', band: 'low', f0: 900, f1: 60, attack: 0.02, decay: 2.2, gust: [0.6, 18] });
  }
  // The wind behind the front, and the grit in it.
  layer(out, sr, r, { at: 0.3, level: 1.1, color: 'pink', band: 'low', f0: 2100, f1: 330, attack: 0.5, decay: 4.6, gust: [0.7, 6] });
  layer(out, sr, r, { at: 0.5, level: 0.45, color: 'white', band: 'band', f0: 2600, f1: 900, attack: 0.6, decay: 3.4, q: 0.7, gust: [0.8, 11] });
  layer(out, sr, r, { at: 0.02, level: 1.5, color: 'brown', band: 'low', f0: 190, f1: 34, attack: 0.05, decay: 6, gust: [0.5, 5] });
  // It turns round and blows the other way, up into the cloud.
  layer(out, sr, r, { at: 5.2, level: 0.55, color: 'pink', band: 'low', f0: 500, f1: 1500, attack: 2.4, decay: 3.4, gust: [0.7, 3] });
  grains(out, sr, r, 0.25, 7, 620, 0.2, 180, 3200, 0.04);
  echoes(out, sr, r, 9, 0.3);
  layer(out, sr, r, { at: 1, level: 0.9, color: 'brown', band: 'low', f0: 150, f1: 38, attack: 1.4, decay: 9, gust: [0.8, 2] });
  return finish(out, sr, 2.4, 2.5);
}

/** The same from tens of kilometres: a door slammed under the horizon, and thunder that goes on and on. */
export function nuclearRoll(sr: number, seed: number): Float32Array {
  const r = random(seed + 1477), out = new Float32Array(Math.ceil(sr * 16));
  shock(out, sr, 0.02, 0.11, 1.5);
  shock(out, sr, 0.75, 0.13, 1.1);
  layer(out, sr, r, { at: 0.01, level: 1.3, color: 'brown', band: 'low', f0: 210, f1: 36, attack: 0.09, decay: 4.5, gust: [0.6, 4] });
  for (let i = 0; i < 13; i++) layer(out, sr, r, { at: 0.9 + i * 0.85 + 0.6 * r(), level: 0.85 * Math.exp(-i * 0.17) * (0.5 + r()), color: 'brown', band: 'low', f0: 190 - i * 8, f1: 36, attack: 0.25, decay: 1.7, gust: [0.7, 3] });
  return finish(out, sr, 1.9, 2.5);
}

/** Armour or airframe hit hard: a crack, then plate ringing for a moment, dulled by all that is bolted to it. */
export function steelHit(sr: number, weight: number, seed: number): Float32Array {
  const r = random(seed + 77), out = new Float32Array(Math.ceil(sr * (0.45 + 0.9 * weight)));
  shock(out, sr, 0.0005, 0.0006 + 0.002 * weight, 0.9);
  layer(out, sr, r, { level: 0.8, color: 'white', band: 'low', f0: 9000, f1: 700, attack: 0.0006, decay: 0.03 + 0.05 * weight });
  strike(out, sr, r, 0.0008, 620 - 420 * weight, 0.16 + 0.42 * weight, 0.42, 12);
  layer(out, sr, r, { at: 0.002, level: 0.6 * weight, color: 'brown', band: 'low', f0: 500, f1: 70, attack: 0.003, decay: 0.3 });
  grains(out, sr, r, 0.05, 0.25 + 0.5 * weight, Math.round(8 + 22 * weight), 0.09, 900, 5200, 0.6);
  return finish(out, sr, 1.5);
}

/** A shell or a heavy lump going into the ground: a thud with no ring at all, and soil pattering. */
export function dirtHit(sr: number, seed: number): Float32Array {
  const r = random(seed + 177), out = new Float32Array(Math.ceil(sr * 1.5));
  shock(out, sr, 0.001, 0.0085, 1.2);
  layer(out, sr, r, { level: 0.8, color: 'pink', band: 'low', f0: 2600, f1: 110, attack: 0.002, decay: 0.16 });
  layer(out, sr, r, { at: 0.004, level: 0.8, color: 'brown', band: 'low', f0: 260, f1: 50, attack: 0.006, decay: 0.35 });
  grains(out, sr, r, 0.09, 1.1, 60, 0.2, 300, 3000);
  return finish(out, sr, 1.6);
}

/** An airframe crumpling: thin skin buckling in bursts, frames snapping, glass. */
export function crunch(sr: number, weight: number, seed: number): Float32Array {
  const r = random(seed + 277), dur = 0.7 + 1.5 * weight, out = new Float32Array(Math.ceil(sr * (dur + 0.6)));
  shock(out, sr, 0.001, 0.004 + 0.011 * weight, 1.3);
  layer(out, sr, r, { level: 0.9, color: 'pink', band: 'low', f0: 3200, f1: 130, attack: 0.003, decay: 0.24 + 0.3 * weight, gust: [0.6, 40] });
  layer(out, sr, r, { at: 0.01, level: 0.8 * weight, color: 'brown', band: 'low', f0: 260, f1: 50, attack: 0.02, decay: 0.7, gust: [0.5, 12] });
  let t = 0.02;
  while (t < dur) {
    // Each buckle: a dull bang with a short rattle of skin.
    const a = 0.5 * (1 - (0.75 * t) / dur) * (0.4 + r());
    strike(out, sr, r, t, 130 + 330 * r(), 0.07 + 0.12 * r(), a * 0.6, 8);
    layer(out, sr, r, { at: t, level: a * 0.8, color: 'pink', band: 'band', f0: 500 + 1500 * r(), f1: 300, attack: 0.002, decay: 0.05 + 0.08 * r(), q: 0.8 });
    t += 0.03 + 0.16 * r() * (1 + t);
  }
  grains(out, sr, r, 0.04, dur, Math.round(60 + 120 * weight), 0.16, 1100, 7000, 0.5);
  return finish(out, sr, 1.7);
}

/** Masonry coming down: a groan and a crack as it lets go, then a landslide of brick and slab that thickens and thins. */
export function collapse(sr: number, seed: number): Float32Array {
  const r = random(seed + 377), out = new Float32Array(Math.ceil(sr * 6.2));
  for (let i = 0; i < 5; i++) shock(out, sr, 0.05 + 0.17 * i * r() + 0.05 * i, 0.003 + 0.006 * r(), 0.4 + 0.3 * r());
  layer(out, sr, r, { at: 0.1, level: 1.0, color: 'brown', band: 'low', f0: 330, f1: 55, attack: 0.9, decay: 3.2, gust: [0.7, 7] });
  layer(out, sr, r, { at: 0.2, level: 0.6, color: 'pink', band: 'low', f0: 1600, f1: 260, attack: 0.8, decay: 2.6, gust: [0.8, 14] });
  for (let i = 0; i < 26; i++) {
    const t = 0.3 + 2.6 * Math.pow(r(), 0.8);
    shock(out, sr, t, 0.005 + 0.012 * r(), 0.6 * r());
    layer(out, sr, r, { at: t, level: 0.45 * r(), color: 'pink', band: 'low', f0: 900 + 1200 * r(), f1: 120, attack: 0.003, decay: 0.14 });
  }
  grains(out, sr, r, 0.25, 4.6, 460, 0.24, 220, 2600, 0.04);
  return finish(out, sr, 1.8, 1);
}

/** A bullet going past faster than sound: a tiny sonic boom, and its hiss trailing after. */
export function bulletCrack(sr: number, seed: number): Float32Array {
  const r = random(seed + 477), out = new Float32Array(Math.ceil(sr * 0.35));
  shock(out, sr, 0.001, 0.00016, 1.4);
  shock(out, sr, 0.00175, 0.00018, -0.9);
  shock(out, sr, 0.0072 + 0.004 * r(), 0.0003, 0.35);
  layer(out, sr, r, { at: 0.002, level: 0.3, color: 'white', band: 'band', f0: 5200, f1: 1500, attack: 0.002, decay: 0.09, q: 1.4 });
  return finish(out, sr, 1.4);
}

/** A round skipping off: a tumbling whine that falls away. */
export function ricochet(sr: number, seed: number): Float32Array {
  const r = random(seed + 577), dur = 0.55 + 0.35 * r(), out = new Float32Array(Math.ceil(sr * dur));
  strike(out, sr, r, 0.0005, 1500 + 700 * r(), 0.04, 0.5, 6);
  const f0 = 3100 + 1500 * r(), f1 = f0 * 0.42, tumble = 55 + 60 * r();
  let ph = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr, u = t / dur;
    ph += (2 * Math.PI * (f0 * Math.pow(f1 / f0, u) * (1 + 0.02 * Math.sin(t * tumble * 6.28)))) / sr;
    out[i] += Math.sin(ph) * 0.3 * (0.6 + 0.4 * Math.sin(t * tumble * 6.28)) * Math.min(1, t * 60) * Math.pow(1 - u, 1.7);
  }
  layer(out, sr, r, { level: 0.25, color: 'white', band: 'band', f0, f1, attack: 0.01, decay: dur * 0.7, q: 5 });
  return finish(out, sr, 1.2);
}

/** A rocket motor lighting and going: a bang off the rail, tearing thrust, and the sound falling away behind it. */
export function rocket(sr: number, seed: number): Float32Array {
  const r = random(seed + 677), out = new Float32Array(Math.ceil(sr * 3.4));
  shock(out, sr, 0.001, 0.0055, 1);
  layer(out, sr, r, { level: 1.0, color: 'white', band: 'low', f0: 7000, f1: 420, attack: 0.012, decay: 1.5, gust: [0.4, 60], q: 0.6 });
  layer(out, sr, r, { level: 1.2, color: 'pink', band: 'low', f0: 1300, f1: 110, attack: 0.02, decay: 2.1, gust: [0.5, 24] });
  // The tearing crackle of a supersonic jet: sharp one-sided spikes, thick and then sparse.
  for (let i = 0; i < 260; i++) shock(out, sr, 0.02 + 2.2 * Math.pow(r(), 1.7), 0.0005 + 0.0012 * r(), 0.5 * r() * r());
  return finish(out, sr, 1.8, 0.7);
}

/** The breech of a big gun after the shot: the block sliding, latching, and the case stub rattling on the deck. */
export function breech(sr: number, seed: number): Float32Array {
  const r = random(seed + 777), out = new Float32Array(Math.ceil(sr * 1.6));
  strike(out, sr, r, 0.01, 210, 0.16, 0.8);
  layer(out, sr, r, { at: 0.05, level: 0.35, color: 'pink', band: 'band', f0: 1400, f1: 900, attack: 0.04, decay: 0.16, q: 1.5 });
  strike(out, sr, r, 0.21, 340, 0.12, 0.7);
  for (const [t, a] of [[0.62, 0.5], [0.79, 0.32], [0.88, 0.2], [0.94, 0.12]]) strike(out, sr, r, t, 1350, 0.22, a, 7);
  return finish(out, sr, 1.2);
}

/**
 * Four turns of a rotor at full speed, `bpf` blades passing a second. `slap` false: each blade's
 * push of air and the rush of its wake. True: the blade cutting through the last one's vortex,
 * the hard "wop" of a descent. Blades are never matched exactly, which gives a rotor its lope.
 */
export function rotor(sr: number, blades: number, bpf: number, slap: boolean, seed: number): Float32Array {
  const r = random(seed + blades), passes = blades * 4, N = Math.round((passes / bpf) * sr), out = new Float32Array(N), P = N / passes;
  const blade = Array.from({ length: blades }, () => [0.86 + 0.28 * r(), (r() - 0.5) * 0.03]);
  const one = new Float32Array(Math.ceil(Math.min(P * 1.6, sr * 0.14)));
  for (let p = 0; p < passes; p++) {
    const [a, late] = blade[p % blades];
    one.fill(0);
    if (slap) {
      shock(one, sr, 0.004, 0.0011, 1);
      shock(one, sr, 0.0072, 0.0016, -0.65);
      shock(one, sr, 0.0045, 0.0052, 0.8);
      layer(one, sr, r, { at: 0.004, level: 0.55, color: 'white', band: 'low', f0: 3600, f1: 380, attack: 0.001, decay: 0.035 });
      layer(one, sr, r, { at: 0.006, level: 0.35, color: 'pink', band: 'low', f0: 900, f1: 220, attack: 0.004, decay: 0.07 });
    } else {
      const s = Math.min(P * 0.13, sr * 0.0075), c = s * 3.2;
      for (let i = 0; i < one.length; i++) {
        const x = (i - c) / s;
        one[i] += -x * Math.exp(0.5 - 0.5 * x * x) * 0.9;
      }
      layer(one, sr, r, { at: 0.004, level: 0.42, color: 'pink', band: 'low', f0: 1700, f1: 320, attack: 0.018, decay: 0.07, q: 0.6 });
    }
    const at = Math.round((p + late) * P) + N, g = a * (0.94 + 0.12 * r());
    for (let i = 0; i < one.length; i++) out[(at + i) % N] += one[i] * g;
  }
  return finish(out, sr, 1.3, 0);
}

// ---- Running gear: loops -----------------------------------------------------------
//
// Nothing here is struck. A beat made of sharp knocks is heard as ticking, however fast it runs;
// real engines and tracks reach the ear through a silencer, rubber and tonnes of steel, which
// round every edge off. So each beat is a soft swell of pressure, and swells the noise around it.

/** A two-pole filter with a fixed corner, fed a sample at a time. */
function pole(sr: number, f: number, q: number, band: 'low' | 'band'): (x: number) => number {
  const g = Math.tan(Math.PI * Math.min(0.45, f / sr)), k = 1 / q, a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
  let s1 = 0, s2 = 0;
  return (x) => {
    const v3 = x - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3;
    s1 = 2 * v1 - s1;
    s2 = 2 * v2 - s2;
    return band === 'low' ? v2 : v1 * k;
  };
}

/** Make a loop from a function of its sample index, run round twice so every filter meets its own tail. */
function around(N: number, make: (i: number) => number): Float32Array {
  const out = new Float32Array(N);
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < N; i++) out[i] = make(i);
  return out;
}

/** Noise that repeats after `N` samples. */
function noiseLoop(N: number, color: Color, r: Rng): Float32Array {
  const src = noise(color, r), x = Math.min(N >> 1, 4096), raw = new Float32Array(N + x);
  for (let i = 0; i < raw.length; i++) raw[i] = src();
  return loop(raw, x, 1);
}

/** Add a soft swell at `at` samples that peaks at `a` after `tau` seconds, wrapping round the loop. */
function swell(out: Float32Array, sr: number, at: number, tau: number, a: number): void {
  const N = out.length, i0 = Math.round(at), n = Math.min(N, Math.ceil(tau * 9 * sr));
  for (let i = 0; i < n; i++) {
    const x = i / sr / tau;
    out[(((i0 + i) % N) + N) % N] += a * x * Math.exp(1 - x);
  }
}

/** Slow uneven rise and fall round 1, repeating with the loop. `depth` 0–1, `hz` its pace. */
function drift(N: number, sr: number, r: Rng, depth: number, hz: number): (i: number) => number {
  const turns = Math.max(1, Math.round((hz * N) / sr)), parts = [turns, turns + 1, turns * 2 + 1].map((n) => [(2 * Math.PI * n) / N, r() * 6.28]);
  return (i) => 1 + (depth / 3) * parts.reduce((s, [w, ph]) => s + Math.sin(w * i + ph), 0);
}

/** Centre a loop, bring it to a level by ear (its RMS, not its peak) and round off what sticks out. */
function settle(out: Float32Array, rms = 0.24): Float32Array {
  let mean = 0, sum = 0;
  for (const v of out) mean += v;
  mean /= out.length;
  for (const v of out) sum += (v - mean) ** 2;
  const k = rms / Math.sqrt(sum / out.length + 1e-12);
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh((out[i] - mean) * k);
  return out;
}

/**
 * A diesel running steadily at `rpm`: each cylinder's push down the exhaust, the pipe and silencer
 * booming at their own pitches whatever the revs, and the rush of combustion swelling with each
 * firing. The loop starts on the first cylinder and holds whole engine cycles, so loops of one
 * engine at different revs stay in step when both are played at the same speed.
 */
export function engine(sr: number, cylinders: number, litres: number, rpm: number, seed: number): Float32Array {
  const own = random(seed + cylinders * 31), r = random(seed + Math.round(rpm)), k = Math.cbrt(litres);
  // No two cylinders pull alike, and they share two manifolds of different lengths: a V8's banks fire
  // in an uneven turn, a straight six's halves alternate. That is the growl under the firing note.
  const banks = cylinders === 8 ? [0, 1, 0, 0, 1, 0, 1, 1] : [0, 1];
  const cyl = Array.from({ length: cylinders }, (_, c) => {
    const far = banks[c % banks.length];
    return [(0.85 + 0.3 * own()) * (far ? 0.62 : 1), (own() - 0.5) * 0.1 + far * 0.14];
  });
  const cycle = 120 / rpm, cycles = Math.max(8, Math.round(2.6 / cycle)), N = Math.round(cycles * cycle * sr), fires = cycles * cylinders, gap = cycle / cylinders;
  const push = new Float32Array(N), heat = new Float32Array(N);
  for (let f = 0; f < fires; f++) {
    const [a, late] = cyl[f % cylinders], at = ((f + late) / fires) * N, g = a * (0.93 + 0.14 * r());
    swell(push, sr, at, Math.min(0.00095 * k, gap * 0.11), g);
    swell(heat, sr, at, Math.min(0.0036 * k, gap * 0.34), g);
  }
  const boom = [[74, 1.1, 0.75], [135, 1.3, 0.9], [240, 1.5, 1], [410, 1.6, 0.85], [690, 1.6, 0.5]].map(([f, q, a]) => [pole(sr, f / k, q, 'band'), a] as const);
  // At low firing rates the rush through the silencer should continue between
  // cylinders. Deep modulation there turns each burst into a separate click.
  const modulation = Math.min(1, (0.020 / gap) ** 2); // Full depth from 50 firings a second.
  const background = 0.4 + 0.12 * (1 - modulation);
  const gas = noiseLoop(N, 'pink', r), works = noiseLoop(N, 'pink', r);
  const roar = pole(sr, 620 / k, 0.5, 'band'), hush = pole(sr, 1700, 0.6, 'low'), gears = pole(sr, 1350, 0.6, 'band');
  return settle(around(N, (i) => {
    let y = push[i] * 0.25;
    for (const [f, a] of boom) y += f(push[i]) * a;
    return y + hush(roar(gas[i] * (background + 0.62 * modulation * heat[i]))) * 1.9 + gears(works[i] * (0.8 + 0.2 * heat[i])) * 0.16;
  }));
}

/**
 * Tracks running at `rate` links a second each side: rubber pads slapping down one after another,
 * road wheels rumbling over them, and loose steel shaking dully behind the skirts.
 */
export function tracks(sr: number, rate: number, seed: number): Float32Array {
  const r = random(seed + Math.round(rate)), links = Math.round(rate * 2.8), N = Math.round((links / rate) * sr);
  const slap = new Float32Array(N), tau = Math.max(0.0028, Math.min(0.0075, 0.16 / rate));
  // The two sides are never quite in step.
  for (const n of [links, links + 1]) {
    const from = r() * N;
    for (let k = 0; k < n; k++) swell(slap, sr, from + ((k + (r() - 0.5) * 0.16) / n) * N, tau, 0.7 + 0.6 * r());
  }
  const steady = Math.min(1, rate / 80);
  const ground = noiseLoop(N, 'brown', r), pads = noiseLoop(N, 'pink', r), loose = noiseLoop(N, 'pink', r);
  const thud = pole(sr, 130, 0.9, 'low'), low = pole(sr, 210, 0.7, 'low'), mid = pole(sr, 380, 0.55, 'band'), high = pole(sr, 980, 0.9, 'band');
  const sway = drift(N, sr, r, 0.45, 1.4), shake = drift(N, sr, r, 0.7, 2.3);
  return settle(around(N, (i) =>
    thud(slap[i]) * 0.5 + low(ground[i]) * 1.1 * sway(i) + mid(pads[i] * (0.25 + 0.35 * steady + 0.75 * slap[i])) * 1.2 + high(loose[i] * (0.5 + 0.3 * slap[i])) * 0.34 * shake(i)));
}

/** Track pins binding as a tank turns: a hoarse, wandering squeal of dry steel. */
export function squeal(sr: number, seed: number): Float32Array {
  const r = random(seed + 1177), N = Math.round(sr * 3.7), rub = noiseLoop(N, 'pink', r);
  const voices = [[610, 1], [1240, 0.5], [1830, 0.2]].map(([f, a]) => ({ f, a, ph: 0, wander: drift(N, sr, r, 0.07, 1.1), breath: drift(N, sr, r, 0.95, 1.7) }));
  const body = pole(sr, 900, 0.6, 'band');
  // Whole turns in the loop, so it closes on itself.
  for (const v of voices) {
    let sum = 0;
    for (let i = 0; i < N; i++) sum += v.wander(i);
    v.f *= Math.round((v.f * sum) / sr) / ((v.f * sum) / sr);
  }
  return settle(around(N, (i) => {
    if (i === 0) for (const v of voices) v.ph = 0;
    let y = body(rub[i]) * 0.5;
    for (const v of voices) {
      v.ph += (2 * Math.PI * v.f * v.wander(i)) / sr;
      y += Math.sin(v.ph) * v.a * Math.max(0, v.breath(i)) * (0.55 + 0.9 * rub[i]);
    }
    return y;
  }), 0.2);
}

/** Big lugged tyres at 15 m/s: a broad rumble with the tread blocks humming in it. */
export function tyres(sr: number, seed: number): Float32Array {
  const r = random(seed + 1277), lugs = 320, N = Math.round((lugs / 115) * sr), hum = new Float32Array(N);
  for (const n of [lugs, lugs + 1, lugs + 3]) {
    const from = r() * N;
    for (let k = 0; k < n; k++) swell(hum, sr, from + ((k + (r() - 0.5) * 0.3) / n) * N, 0.0022, 0.5 + 0.4 * r());
  }
  const road = noiseLoop(N, 'pink', r), under = noiseLoop(N, 'brown', r);
  const mid = pole(sr, 430, 0.5, 'band'), low = pole(sr, 170, 0.7, 'low'), tone = pole(sr, 150, 0.8, 'band'), sway = drift(N, sr, r, 0.3, 1.3);
  return settle(around(N, (i) => mid(road[i] * (0.6 + 0.3 * hum[i])) * 1.3 * sway(i) + low(under[i]) * 0.9 + tone(hum[i]) * 0.16));
}

/** A small gas turbine, its main whistle at 2 kHz: blade tones that never hold quite still, in a rush of air. */
export function turbine(sr: number, seed: number): Float32Array {
  const r = random(seed + 1377), N = Math.round(sr * 3.3), air = noiseLoop(N, 'pink', r), rush = pole(sr, 1100, 0.45, 'band');
  const tones = [[0.5, 0.35], [1, 1], [1.007, 0.6], [1.62, 0.4], [2.31, 0.18]].map(([m, a]) => {
    const f = Math.round((2000 * m * N) / sr), w = (2 * Math.PI * f) / N;
    return { w, a, ph: r() * 6.28, hiss: pole(sr, 2000 * m, 14, 'band'), wander: drift(N, sr, r, 0.6, 3), slide: drift(N, sr, r, 1, 1.3) };
  });
  return settle(around(N, (i) => {
    let y = rush(air[i]) * 1.1;
    // Half of each tone is a narrow band of the rush itself, so it whistles rather than beeps.
    for (const t of tones) y += t.a * (Math.sin(t.w * i + t.ph + 5 * t.slide(i)) * 0.13 * t.wander(i) + t.hiss(air[i]) * 0.9);
    return y;
  }));
}

/** A round or a shell hitting brick or concrete: a dry smack with no ring, and chips falling. */
export function stoneHit(sr: number, seed: number): Float32Array {
  const r = random(seed + 1477), out = new Float32Array(Math.ceil(sr * 0.9));
  shock(out, sr, 0.001, 0.0028, 1);
  layer(out, sr, r, { level: 0.9, color: 'pink', band: 'low', f0: 5200, f1: 420, attack: 0.0012, decay: 0.07 });
  layer(out, sr, r, { at: 0.003, level: 0.5, color: 'brown', band: 'low', f0: 420, f1: 90, attack: 0.004, decay: 0.16 });
  grains(out, sr, r, 0.05, 0.6, 26, 0.12, 700, 3600);
  return finish(out, sr, 1.5, 0.2);
}

/** A jet in full afterburner: a tearing low roar with shock crackle through it, as a loop. */
export function afterburner(sr: number, seed: number): Float32Array {
  const r = random(seed + 1077), dur = 3.2, out = new Float32Array(Math.ceil(sr * dur));
  layer(out, sr, r, { level: 1.3, color: 'brown', band: 'low', f0: 420, f1: 420, attack: 0.001, decay: 400, gust: [0.45, 14] });
  layer(out, sr, r, { level: 0.75, color: 'pink', band: 'low', f0: 1500, f1: 1500, attack: 0.001, decay: 400, gust: [0.5, 45] });
  for (let i = 0; i < 900; i++) shock(out, sr, r() * (dur - 0.02), 0.0006 + 0.0022 * r(), 0.8 * Math.pow(r(), 3));
  return loop(finish(out, sr, 1.5, 0), sr);
}

/** Everything baked at start, by name, each with a few takes so no two in a row sound the same. */
export const BANK: Record<string, [takes: number, make: (sr: number, seed: number) => Float32Array]> = {
  gun7: [4, (sr, s) => gunReport(sr, 7.62, s)],
  gun12: [4, (sr, s) => gunReport(sr, 12.7, s)],
  gun20: [4, (sr, s) => gunReport(sr, 20, s)],
  gun30: [4, (sr, s) => gunReport(sr, 30, s)],
  gun40: [3, (sr, s) => gunReport(sr, 60, s)],
  burst50: [1, (sr, s) => gunBurst(sr, 20, 50, 6, s)],
  burst55: [1, (sr, s) => gunBurst(sr, 25, 55, 4, s)],
  burst100: [1, (sr, s) => gunBurst(sr, 20, 100, 6, s)],
  cannon: [2, (sr, s) => cannon(sr, 120, s)],
  blast1: [3, (sr, s) => explosion(sr, 0.45, s)],
  blast2: [3, (sr, s) => explosion(sr, 1.2, s)],
  blast3: [2, (sr, s) => explosion(sr, 3.4, s)],
  far: [2, farBlast],
  nuke: [1, nuclearShock],
  nukeFar: [1, nuclearRoll],
  steel: [4, (sr, s) => steelHit(sr, 0.2 + 0.25 * s, s)],
  dirt: [3, dirtHit],
  crunch: [3, (sr, s) => crunch(sr, 0.25 + 0.35 * s, s)],
  collapse: [2, collapse],
  crack: [4, bulletCrack],
  ricochet: [4, ricochet],
  rocket: [2, rocket],
  breech: [1, breech],
  stone: [3, stoneHit],
  tracksSlow: [1, (sr, s) => tracks(sr, 18, s)],
  tracksFast: [1, (sr, s) => tracks(sr, 80, s)],
  squeal: [1, squeal],
  tyres: [1, tyres],
  turbine: [1, turbine],
  // Last: the running engine is rebuilt once this lands, with every loop above it ready.
  burner: [1, afterburner],
};
