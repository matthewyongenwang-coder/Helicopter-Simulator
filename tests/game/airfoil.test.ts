import { describe, expect, it } from 'vitest';
import { airfoilGeo, mirrorX } from '../../src/render/b52Model';

describe('wing panels', () => {
  it('face outward: the top is lit from above, on both sides', () => {
    const wing = airfoilGeo([{ x: 0, y: 0, le: 0, c: 3, t: 0.15 }, { x: 4, y: 0, le: 0, c: 3, t: 0.15 }], 16);
    for (const g of [wing, mirrorX(wing)]) {
      const p = g.attributes.position, n = g.attributes.normal;
      for (let i = 0; i < 64; i++) {
        const z = p.getZ(i), y = p.getY(i);
        // Away from the edges, where the faces turn.
        if (z < 0.5 || z > 2.5 || Math.abs(y) < 0.05) continue;
        expect(Math.sign(n.getY(i))).toBe(Math.sign(y));
      }
    }
  });
});
