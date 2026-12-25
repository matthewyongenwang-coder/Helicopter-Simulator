import { ColliderSet } from '../../src/game/colliders';
import { NukeWar, type NukeBlast } from '../../src/game/nuke';

/** The nuclear side of a game over flat ground at height `h`, with a note of what it asked of the world. */
export function flatNukes(h = 10, colliders = new ColliderSet()) {
  const sweeps: { q: NukeBlast; from: number; to: number }[] = [];
  let dug = 0;
  const war = new NukeWar({ ground: () => h, safe: () => false, colliders, sweep: (q, from, to) => sweeps.push({ q, from, to }), dug: () => dug++ });
  return { war, sweeps, colliders, dug: () => dug };
}
