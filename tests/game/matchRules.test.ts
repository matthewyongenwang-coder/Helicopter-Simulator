import { describe, expect, it } from 'vitest';
import { LOADOUTS, MATCH_RULES, matchLoadout } from '../../src/data/weapons';
import { Combat } from '../../src/game/combat';
import { Arena } from '../../src/world/arena';
import { CraterField } from '../../src/world/craters';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';

describe('match rules', () => {
  it('cap seeker reach at 1.5 km, 2 km for the SAM truck and jets', () => {
    for (const id of ['scout', 'medium', 'attack', 'gunship']) expect(matchLoadout(id, LOADOUTS[id]).missile!.lockRange).toBe(1500);
    for (const id of ['samtruck', 'f16', 'f22', 'f35']) expect(matchLoadout(id, LOADOUTS[id]).missile!.lockRange).toBe(2000);
    // The open world keeps its reach.
    expect(LOADOUTS.f22.missile!.lockRange).toBe(12000);
    expect(LOADOUTS.samtruck.missile!.lockRange).toBe(9000);
  });

  it('keep rocket artillery short of the other base', () => {
    const A = matchLoadout('rocket', LOADOUTS.rocket).artillery!;
    expect(A.rocket.maxRange).toBe(MATCH_RULES.artillery.rocket.maxRange);
    expect(A.heavy.minRange).toBeLessThan(A.heavy.maxRange);
    const arena = new Arena(1234);
    const [w, e] = arena.bases;
    expect(Math.hypot(w.x - e.x, w.z - e.z)).toBeGreaterThan(Math.max(A.rocket.maxRange, A.heavy.maxRange));
    expect(LOADOUTS.rocket.artillery!.rocket.maxRange).toBe(9000);
  });

  it('apply in Combat only when it is a match', () => {
    const c = new Combat(new World(7), { hit: () => {} }, rng(1));
    c.arm('attack');
    expect(c.loadout.missile!.lockRange).toBe(5000);
    c.matchRules = true;
    c.arm('attack');
    expect(c.loadout.missile!.lockRange).toBe(1500);
  });
});

describe('spawn-zone craters', () => {
  it('fill in at the bases after a while, but stay elsewhere', () => {
    const arena = new Arena(99);
    const b = arena.bases[0];
    expect(arena.inSpawnZone(b.x, b.z)).toBe(true);
    expect(arena.inSpawnZone(b.runway.x, b.runway.z - 100)).toBe(true);
    expect(arena.inSpawnZone(0, 0)).toBe(false);
    const f = new CraterField();
    f.add(b.x, b.z, 3, 1, 1);
    f.add(0, 0, 3, 1, 1);
    expect(f.delta(b.x, b.z)).toBeLessThan(0);
    const life = MATCH_RULES.spawnCraterLife;
    const old = (c: { x: number; z: number; born?: number }) => f.clock - (c.born ?? 0) > life && arena.inSpawnZone(c.x, c.z);
    f.clock = life - 1;
    expect(f.removeWhere(old)).toBe(0);
    f.clock = life + 1;
    expect(f.removeWhere(old)).toBe(1);
    expect(f.delta(b.x, b.z)).toBe(0);
    expect(f.delta(0, 0)).toBeLessThan(0);
    expect(f.craters.length).toBe(1);
  });
});
