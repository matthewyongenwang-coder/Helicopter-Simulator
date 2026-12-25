import { describe, expect, it } from 'vitest';
import { BlastLog } from '../src/audio/blasts';
import { Drivetrain } from '../src/audio/drivetrain';
import { BANK, engine, explosion, gunBurst, gunReport, rotor, tracks, tyres } from '../src/audio/synth';
import { motorOf, type DieselSound } from '../src/data/motorSounds';
import { GROUND } from '../src/data/vehicles';

const SR = 22050;
const rms = (d: Float32Array, a: number, b: number) => {
  let s = 0;
  for (let i = Math.floor(a * SR); i < Math.floor(b * SR); i++) s += d[i] * d[i];
  return Math.sqrt(s / ((b - a) * SR));
};
/** How bright a sound is, Hz: its slope against its level. */
const pitch = (d: Float32Array, a: number, b: number) => {
  let e = 0, s = 0;
  for (let i = Math.floor(a * SR) + 1; i < Math.floor(b * SR); i++) {
    e += d[i] * d[i];
    s += (d[i] - d[i - 1]) ** 2;
  }
  return (Math.sqrt(s / e) * SR) / (2 * Math.PI);
};

describe('baked sounds', () => {
  it('are finite, audible and never over full scale', () => {
    for (const [name, [, make]] of Object.entries(BANK)) {
      const d = make(SR, 0);
      let peak = 0, bad = 0;
      for (const v of d) {
        if (!Number.isFinite(v)) bad++;
        peak = Math.max(peak, Math.abs(v));
      }
      expect(bad, name).toBe(0);
      expect(peak, name).toBeGreaterThan(0.4);
      expect(peak, name).toBeLessThanOrEqual(1);
    }
  });

  it('start with the bang: a report or a blast is loudest at once, then dies away', () => {
    for (const [d, t] of [[gunReport(SR, 20, 1), 0.3], [explosion(SR, 1.2, 1), 1.2]] as const) {
      expect(rms(d, 0, 0.05)).toBeGreaterThan(3 * rms(d, t, t + 0.1));
      expect(Math.abs(d[d.length - 1])).toBeLessThan(0.01);
    }
  });

  it('sound deeper the bigger the gun and the blast', () => {
    expect(pitch(gunReport(SR, 30, 1), 0, 0.1)).toBeLessThan(pitch(gunReport(SR, 7.62, 1), 0, 0.1));
    expect(pitch(explosion(SR, 3.4, 1), 0.05, 1)).toBeLessThan(pitch(explosion(SR, 0.45, 1), 0.05, 1));
  });

  it('loop without a click', () => {
    for (const d of [gunBurst(SR, 20, 100, 6, 1), rotor(SR, 2, 11, false, 1), engine(SR, 8, 1.85, 750, 1), engine(SR, 8, 0.81, 3400, 1), tracks(SR, 80, 0), tyres(SR, 0)]) {
      let step = 0;
      for (let i = 1; i < d.length; i++) step = Math.max(step, Math.abs(d[i] - d[i - 1]));
      expect(Math.abs(d[0] - d[d.length - 1])).toBeLessThanOrEqual(step);
    }
  });
});

/** Moments a second when the treble leaps to over three times what it is around them: what the ear calls ticking. */
function ticks(d: Float32Array): number {
  const W = Math.round(SR * 0.002), k = Math.exp((-2 * Math.PI * 1500) / SR), env: number[] = [];
  let a = 0, b = 0, acc = 0, sum = 0, n = 0;
  for (let i = 0; i < d.length; i++) {
    sum += d[i] * d[i];
    a += (1 - k) * (d[i] - a);
    const h = d[i] - a;
    b += (1 - k) * (h - b);
    acc += (h - b) ** 2;
    if (i % W === W - 1) {
      env.push(Math.sqrt(acc / W));
      acc = 0;
    }
  }
  const rms = Math.sqrt(sum / d.length);
  for (let i = 25; i < env.length - 25; i++) {
    if (env[i] < env[i - 1] || env[i] <= env[i + 1] || env[i] < rms * 0.06) continue;
    if (env[i] > 3 * env.slice(i - 25, i + 26).sort((p, q) => p - q)[25]) n++;
  }
  return n / (d.length / SR);
}

const DIESELS = Object.values(GROUND).map((d) => [d.id, motorOf(d)] as const).filter((m): m is readonly [string, DieselSound] => m[1].kind === 'diesel');

describe('ground vehicles', () => {
  it('never tick: no engine, track or tyre is made of sharp knocks', () => {
    for (const [id, m] of DIESELS) for (const rpm of [m.idle, m.top]) expect(ticks(engine(SR, m.cylinders, m.litres, rpm, 1)), `${id} at ${rpm}`).toBeLessThan(3);
    for (const d of [tracks(SR, 18, 0), tracks(SR, 80, 0), tyres(SR, 0)]) expect(ticks(d)).toBeLessThan(3);
    // The measure does hear ticking: a burst of gunfire is full of it.
    expect(ticks(gunBurst(SR, 25, 55, 4, 1))).toBeGreaterThan(10);
  });

  it('sound like their own engines, not one shared by all', () => {
    const keys = DIESELS.map(([, m]) => `${m.cylinders}x${m.litres}@${m.idle}-${m.top}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const d of Object.values(GROUND)) if (d.class === 'mbt') expect(motorOf(d).kind).toBe('turbine');
  });

  it('climb through the gears, drop their revs at each change and idle at rest', () => {
    for (const [id, m] of DIESELS) {
      const t = new Drivetrain(m);
      for (let i = 0; i < 120; i++) t.update(1 / 60, 0, 0, 1);
      expect(t.rpm, id).toBeCloseTo(m.idle, -1);
      let drops = 0, high = 0, gear = 0;
      for (let i = 0; i < 1200; i++) {
        t.update(1 / 60, i / 1200, 1, 1);
        if (t.gear > gear) {
          gear = t.gear;
          high = t.rpm;
        } else if (high && t.rpm < high * 0.85) {
          drops++;
          high = 0;
        }
        expect(t.rpm).toBeLessThan(m.top * 1.05);
      }
      expect(t.gear, id).toBe(m.gears.length - 1);
      expect(drops, id).toBeGreaterThanOrEqual(m.gears.length - 2);
      // Braking to a stop brings it back down to first, and switching off stops it.
      for (let i = 0; i < 600; i++) t.update(1 / 60, Math.max(0, 1 - i / 300), 0, 1);
      expect(t.gear, id).toBe(0);
      for (let i = 0; i < 300; i++) t.update(1 / 60, 0, 0, 0);
      expect(t.rpm, id).toBeLessThan(1);
    }
  });
});

describe('one bang for one bang', () => {
  const at = (x: number, size: number) => ({ x, y: 0, z: 0, size });
  it('plays the biggest of several blasts in one place, and all that are apart in place or time', () => {
    const log = new BlastLog();
    expect(log.heard(0, [at(0, 1), at(3, 1.6), at(5, 0.35)]).map((b) => b.size)).toEqual([1.6]);
    expect(log.heard(0.05, [at(2, 1)])).toEqual([]);
    expect(log.heard(0.05, [at(400, 1)])).toHaveLength(1);
    expect(log.heard(0.5, [at(0, 1)])).toHaveLength(1);
  });

  it('lets a much bigger blast through on top of a small one', () => {
    const log = new BlastLog();
    log.heard(0, [at(0, 0.5)]);
    expect(log.heard(0.03, [at(0, 3)])).toHaveLength(1);
  });
});
