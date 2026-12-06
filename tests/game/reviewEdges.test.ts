import { describe, expect, it } from 'vitest';
import { Combat } from '../../src/game/combat';
import { ColliderSet } from '../../src/game/colliders';
import { Match } from '../../src/game/match';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';
import { Arena } from '../../src/world/arena';

const arena = new Arena(0x1234567);

describe('missile bursts and buildings', () => {
  // A box from x 5 to 15 and z 0 to 12, 10 m tall.
  const c = new ColliderSet();
  c.add('0,0', 0, 0, new Float32Array([10, 5, 6, 5, 5, 6, 1, 0, 0]));
  const combat = new Combat(new World(424242), { hit: () => {} }, rng(1));
  combat.solids = { test: (ax, ay, az, bx, by, bz, out) => c.segment(ax, ay, az, bx, by, bz, out), hit() {} };

  it('a target past the corner of the wall the missile struck is in the open', () => {
    // The burst just outside the x = 15 face near its corner; the target beyond the z = 12 edge.
    expect(combat.occluded(15.4, 5.5, 11.8, 14.99, 5.5, 17)).toBe(false);
  });

  it('a target behind the building is shielded', () => {
    expect(combat.occluded(15.4, 5.5, 5, 10, 5.5, 5)).toBe(true);
    expect(combat.occluded(15.4, 5.5, 5, 2, 5.5, 5)).toBe(true);
  });
});

describe('match catch-up across round ends', () => {
  it('time past the end of a round runs on through the restart into the next', () => {
    const m = new Match('tdm', arena);
    m.state.timeLeft = 5;
    m.catchUp(60);
    // 5 s to the end, the restart countdown, and the rest into a fresh round.
    const full = new Match('tdm', arena).state.timeLeft;
    expect(m.state.ended).toBe(false);
    expect(m.state.scores).toEqual([0, 0]);
    expect(m.state.timeLeft).toBeLessThan(full);
    expect(full - m.state.timeLeft).toBeGreaterThan(30);
    expect(full - m.state.timeLeft).toBeLessThan(55);
  });

  it('catch-up that starts during a restart carries on into the next round', () => {
    const m = new Match('tdm', arena);
    m.state.timeLeft = 0;
    m.catchUp(0.01);
    expect(m.state.ended).toBe(true);
    const restart = m.state.restartIn;
    m.catchUp(restart + 10);
    expect(m.state.ended).toBe(false);
    expect(new Match('tdm', arena).state.timeLeft - m.state.timeLeft).toBeCloseTo(10, 3);
  });
});
