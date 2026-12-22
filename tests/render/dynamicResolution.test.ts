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
});
