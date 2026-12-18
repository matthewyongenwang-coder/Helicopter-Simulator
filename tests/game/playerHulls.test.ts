import { describe, expect, it } from 'vitest';
import { ColliderSet, newSolidHit } from '../../src/game/colliders';

describe('other players as moving hulls', () => {
  it('a sphere bumps a moving box along its turned length, and clearMoving takes it away', () => {
    const c = new ColliderSet();
    // A tank 10 m long, 3.6 m wide, facing east (heading π/2): its length runs along x.
    c.addMoving(100, 2, 50, 1.8, 1.2, 5, Math.PI / 2);
    const out = { depth: 0, nx: 0, ny: 0, nz: 0 };
    expect(c.sphere(105.5, 2, 50, 1, out)).toBe(true);
    expect(out.nx).toBeCloseTo(1, 5);
    expect(out.depth).toBeCloseTo(0.5, 5);
    // Beside it, past its half width but well inside its half length: clear.
    expect(c.sphere(100, 2, 53.5, 1, out)).toBe(false);
    c.clearMoving();
    expect(c.sphere(105.5, 2, 50, 1, out)).toBe(false);
  });

  it('rounds and floors never see a moving box', () => {
    const c = new ColliderSet();
    c.addMoving(0, 2, 0, 2, 1.5, 5, 0);
    expect(c.segment(-20, 2, 0, 20, 2, 0, newSolidHit())).toBe(false);
    expect(c.topAt(0, 0, 100)).toBe(-Infinity);
  });
});
