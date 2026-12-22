import { describe, expect, it } from 'vitest';
import { World } from '../../src/world/world';
import { march, SEEDS, squadWorld } from './navHelp';

describe('squads finding their way', () => {
  it.each(SEEDS)('seed %i: from open country to the middle of the city', (seed) => {
    const world = new World(seed, 'arena');
    const { nav, sim } = squadWorld(world);
    const city = world.arena!.settlements[0];
    // Outside the city, on alternating sides, so the river is in the way for some.
    const side = seed & 1 ? -1 : 1;
    const q = sim.add(0, city.x + side * (city.radius + 250), city.z + 120, 0);
    sim.order(q.id, city.x, city.z, true);
    const r = march(world, nav, sim, q, 1500);
    expect(r.arrived, 'arrives').toBe(true);
    expect(q.blocked, 'finds a way').toBe(false);
    expect(Math.hypot(q.x - city.x, q.z - city.z), 'ends up in the middle').toBeLessThan(90);
    expect(r.inside, 'never inside a building').toBe(0);
    expect(r.wet, 'never in the river').toBe(0);
    // Six in file take 12 m, and a corner or two adds a little: nobody is left behind.
    expect(r.far, 'stays together').toBeLessThan(22);
  });
});
