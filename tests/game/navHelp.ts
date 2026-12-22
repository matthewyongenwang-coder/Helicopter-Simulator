import { SquadNav } from '../../src/game/squadNav';
import { SquadSim, type Squad } from '../../src/game/squads';
import { buildNavTile, NavSource } from '../../src/world/navTile';
import type { World } from '../../src/world/world';

export const SEEDS = Array.from({ length: 20 }, (_, k) => 1000 + k * 7919);

/** Squads in a world, with their ground built on the spot rather than in a worker. */
export function squadWorld(world: World) {
  const src = new NavSource(world);
  const nav = new SquadNav((tx, tz, done) => done(buildNavTile(src, tx, tz)));
  const sim = new SquadSim(nav, (x, z) => world.height(x, z));
  return { nav, sim };
}

/**
 * Run a squad until it stands still again and everyone is in place (or time is up). Counts the
 * moments any soldier was inside something solid or in the water, and how far from the
 * squad's middle any of them ever got.
 */
export function march(world: World, nav: SquadNav, sim: SquadSim, q: Squad, seconds: number, dt = 0.05, each?: () => void) {
  let inside = 0, wet = 0, t = 0, settled = 0, walked = 0, far = 0;
  for (; t < seconds && settled < 6; t += dt) {
    const px = q.x, pz = q.z;
    sim.update(dt);
    each?.();
    walked += Math.hypot(q.x - px, q.z - pz);
    settled = nav.pending === 0 && q.state === 'hold' ? settled + dt : 0;
    for (const m of q.soldiers) {
      if (nav.solid(m.x, m.z, m.y, 0.15)) inside++;
      if (m.y < 0.05) wet++;
      far = Math.max(far, Math.hypot(m.x - q.x, m.z - q.z));
    }
  }
  return { inside, wet, t, walked, far, arrived: settled >= 6 };
}
