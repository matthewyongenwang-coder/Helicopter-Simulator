import { describe, expect, it } from 'vitest';
import { CraterField, craterProfile } from '../../src/world/craters';

describe('craters', () => {
  it('a blast digs a bowl with a raised rim', () => {
    const f = new CraterField();
    f.add(10, 20, 3, 1.2, 0.9);
    expect(f.delta(10, 20)).toBeCloseTo(-1.2, 2);
    expect(f.delta(10 + 3.2, 20)).toBeGreaterThan(0);
    expect(f.delta(10 + 6, 20)).toBe(0);
    expect(f.takeDirty().length).toBeGreaterThan(0);
  });

  it('a second blast in the same hole digs on from its floor, and the pit widens', () => {
    const f = new CraterField();
    const first = f.blast(10, 20, 5, 1.8, 0.9), after1 = -f.delta(10, 20);
    let last = first;
    for (let i = 0; i < 4; i++) last = f.blast(10, 20, 5, 1.8, 0.9);
    expect(after1).toBeGreaterThan(1.4);
    expect(-f.delta(10, 20)).toBeGreaterThan(4 * after1);
    expect(last.r).toBeGreaterThan(first.r * 1.3);
    // There is a bottom to it.
    for (let i = 0; i < 60; i++) f.blast(10, 20, 5, 1.8, 0.9);
    const floor = f.delta(10, 20);
    f.blast(10, 20, 5, 1.8, 0.9);
    expect(f.delta(10, 20)).toBe(floor);
  });

  it('rounds into one spot keep deepening the same dent', () => {
    const f = new CraterField();
    for (let i = 0; i < 40; i++) f.dent(5, 5);
    expect(f.craters.length).toBe(1);
    expect(f.delta(5, 5)).toBeLessThan(-0.4);
  });

  it('the profile is continuous across the rim', () => {
    const c = { x: 0, z: 0, r: 2, depth: 1, scorch: 0 };
    expect(Math.abs(craterProfile(c, 1.999) - craterProfile(c, 2.001))).toBeLessThan(0.01);
  });
});
