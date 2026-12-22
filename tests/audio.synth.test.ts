import { describe, expect, it } from 'vitest';
import { BANK, explosion, gunBurst, gunReport, rotor } from '../src/audio/synth';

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
    for (const d of [gunBurst(SR, 20, 100, 6, 1), rotor(SR, 2, 11, false, 1)]) {
      let step = 0;
      for (let i = 1; i < d.length; i++) step = Math.max(step, Math.abs(d[i] - d[i - 1]));
      expect(Math.abs(d[0] - d[d.length - 1])).toBeLessThanOrEqual(step);
    }
  });
});
