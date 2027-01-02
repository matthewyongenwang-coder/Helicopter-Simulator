import { describe, expect, it } from 'vitest';
import { DynamicResolution } from '../../src/render/dynamicResolution';

/** Run for `seconds` with a frame time that depends on the scale. */
function run(d: DynamicResolution, seconds: number, ms: (scale: number) => number): number[] {
  const seen: number[] = [];
  for (let t = 0; t < seconds; ) {
    const dt = Math.max(1000 / 60, ms(d.scale)) / 1000;
    if (d.frame(dt)) seen.push(d.scale);
    t += dt;
  }
  return seen;
}

describe('dynamic resolution', () => {
  it('drops until frames are on time, and settles there', () => {
    const d = new DynamicResolution(0.8, 0.5, 1);
    const gpu = (s: number) => 6 + 30 * s * s;
    run(d, 16, gpu);
    expect(gpu(d.scale)).toBeLessThan(19);
    expect(d.scale).toBeGreaterThan(0.5);
    // No hunting: hardly a change over the next while.
    expect(run(d, 15, gpu).length).toBeLessThan(3);
  });
  it('sharpens up to the limit when there is room', () => {
    const d = new DynamicResolution(0.8, 0.5, 1);
    run(d, 30, () => 8);
    expect(d.scale).toBe(1);
  });
  it('gives the sharpness back when the processor is what is slow', () => {
    const d = new DynamicResolution(0.8, 0.4, 1);
    run(d, 8, () => 30);
    expect(d.scale).toBe(0.8);
  });
  it('ignores a pause', () => {
    const d = new DynamicResolution(0.8, 0.5, 1);
    for (let i = 0; i < 50; i++) d.frame(3);
    expect(d.scale).toBe(0.8);
  });

  /** As on a screen that waits for its refresh: 20 ms of work shows as 33. */
  const shown = (work: number) => Math.ceil(work / (1000 / 60) - 1e-6) * (1000 / 60);

  it('sheds effects on a graphics chip that is late even at the smallest picture', () => {
    // Work left after each step of relief; on time only after the second.
    const work = (d: DynamicResolution) => (8 + 50 * d.scale * d.scale) * [1, 0.85, 0.6, 0.45][d.relief];
    const late = (d: DynamicResolution) => { let n = 0; for (let t = 0; t < 25; ) { const ms = shown(work(d)); d.frame(ms / 1000, 4); t += ms / 1000; n += +(t > 15 && ms > 17); } return n; };
    const before = new DynamicResolution(0.8, 0.55, 1), after = new DynamicResolution(0.8, 0.55, 1, 3);
    expect(late(before)).toBeGreaterThan(200);
    expect(late(after)).toBeLessThan(5);
    expect(after.relief).toBeGreaterThan(0);
  });
  it('sheds only what also saves the processor when that is what is slow', () => {
    const d = new DynamicResolution(0.8, 0.55, 1, 3);
    let most = 0;
    for (let t = 0; t < 20; t += 0.03) {
      d.frame(d.relief ? 0.024 : 0.03, 21);
      most = Math.max(most, d.relief);
    }
    expect(most).toBe(1);
    expect(d.relief).toBe(1);
  });
  it('gives everything back when shedding changed nothing (a 30 fps battery saver)', () => {
    const d = new DynamicResolution(0.8, 0.55, 1, 3);
    for (let t = 0; t < 15; t += 1 / 30) d.frame(1 / 30, 4);
    expect([d.relief, d.scale]).toEqual([0, 0.8]);
    for (let t = 0; t < 120; t += 1 / 30) { d.frame(1 / 30, 4); expect(d.relief).toBe(0); }
  });
  it('gives effects back after a passing slow spell, and sheds nothing on time', () => {
    const d = new DynamicResolution(0.8, 0.55, 1, 3);
    for (let t = 0; t < 30; t += 1 / 60) d.frame(1 / 60, 4);
    expect(d.relief).toBe(0);
    for (let t = 0; t < 8; t += 0.05) d.frame([0.05, 0.045, 0.04, 0.035][d.relief], 4);
    expect(d.relief).toBe(3);
    for (let t = 0; t < 400; t += 1 / 60) d.frame(1 / 60, 4);
    expect(d.relief).toBe(0);
    expect(d.scale).toBe(1);
  });
  it('sheds nothing where no relief is allowed (Macs)', () => {
    const d = new DynamicResolution(0.8, 0.55, 1);
    for (let t = 0; t < 20; t += 0.05) d.frame(0.05, 4);
    expect(d.relief).toBe(0);
  });
});
