import { describe, expect, it } from 'vitest';
import { SPOT } from '../../src/data/squads';
import { Spotting } from '../../src/game/spotting';
import type { SquadSim } from '../../src/game/squads';

const sq = (id: number, team: number, x: number, alive = 63) => ({ id, team, x, y: 0, z: 0, alive, inside: 0 });
const make = (list: ReturnType<typeof sq>[]) => {
  const c = { side: 0, clear: true, sight: () => c.clear };
  const sim = { squads: list, get: (id: number) => list.find((q) => q.id === id) ?? null } as unknown as SquadSim;
  return { c, S: new Spotting(sim, c as never), ids: (s: Spotting) => s.seen.map((o) => o.q.id) };
};

describe('spotting enemy squads', () => {
  it('marks the other side only, near enough, nearest first', () => {
    const { S, ids } = make([sq(1, 0, 50), sq(2, 1, SPOT.range - 10), sq(3, 1, 100), sq(4, 1, SPOT.range + 50), sq(5, 1, 60, 0)]);
    S.update(0.1, 0, 0, 0, true);
    expect(ids(S)).toEqual([3, 2]);
  });

  it('loses one behind something after a moment, and all of them when shot down', () => {
    const { c, S, ids } = make([sq(1, 1, 80)]);
    S.update(0.1, 0, 0, 0, true);
    c.clear = false;
    S.update(SPOT.keep * 0.8, 0, 0, 0, true);
    expect(ids(S)).toEqual([1]);
    S.update(SPOT.keep * 0.4, 0, 0, 0, true);
    expect(ids(S)).toEqual([]);
    c.clear = true;
    S.update(SPOT.look, 0, 0, 0, true);
    expect(ids(S)).toEqual([1]);
    S.update(0.1, 0, 0, 0, false);
    expect(ids(S)).toEqual([]);
  });
});
