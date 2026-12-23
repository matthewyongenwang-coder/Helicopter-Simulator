import { describe, expect, it } from 'vitest';
import { RESCUE, SQUAD, TRANSPORT } from '../../src/data/squads';
import { Rescues, type Rescuer } from '../../src/game/rescue';
import { Resupply } from '../../src/game/resupply';
import { count } from '../../src/game/squadFight';
import type { Squad } from '../../src/game/squads';
import type { TransportEvent } from '../../src/game/transport';
import { compoundsNear } from '../../src/world/compounds';
import { PROPS } from '../../src/data/world';
import { buildForestCell, TREE_STRIDE } from '../../src/world/forest';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';
import { SEEDS, squadWorld } from './navHelp';

const DT = 0.1;

function scene(seed: number) {
  const world = new World(seed), { sim, nav } = squadWorld(world), supply = new Resupply(world);
  const R = new Rescues(sim, world, (x, z, r) => supply.near(x, z, r), rng(seed + 3));
  const aboard: Squad[] = [], said: TransportEvent[] = [];
  const p: Rescuer & { can: boolean; served: boolean } = { x: 0, z: 0, can: true, aboard, served: false };
  const run = (seconds: number, until?: () => boolean) => {
    let t = 0;
    for (; t < seconds && !until?.(); t += DT) {
      R.update(DT, p, supply.near(p.x, p.z, 9000));
      sim.update(DT);
      said.push(...R.takeEvents());
    }
    return t;
  };
  const call = () => {
    run(RESCUE.next + 60, () => !!sim.squads.length);
    return sim.squads[0];
  };
  return { world, sim, nav, supply, R, p, aboard, said, run, call };
}

const kinds = (e: TransportEvent[]) => e.map((k) => k.type);

describe('a stranded squad', () => {
  it.each(SEEDS)('world %i: turns up in reach, in the open, away from trouble, with room to land', (seed) => {
    const s = scene(seed), q = s.call();
    expect(q).toBeTruthy();
    const d = Math.hypot(q.x, q.z);
    expect(d).toBeGreaterThan(RESCUE.near - 1);
    expect(d).toBeLessThan(RESCUE.far + 1);
    expect(count(q.alive)).toBeGreaterThanOrEqual(RESCUE.least);
    expect(count(q.alive)).toBeLessThanOrEqual(RESCUE.most);
    expect(compoundsNear(s.world, q.x, q.z, RESCUE.compoundClear)).toHaveLength(0);
    for (let a = 0; a < 6.2; a += 0.4) for (const r of [6, 14, 20]) {
      const x = q.x + Math.sin(a) * r, z = q.z + Math.cos(a) * r;
      expect(s.nav.open(Math.floor(x / 4), Math.floor(z / 4))).toBe(1);
      expect(Math.abs(s.world.height(x, z) - q.y)).toBeLessThan(RESCUE.relief + 0.5);
    }
    // Open to the sky as well: no tree of the real forest, and no power line along a road.
    const F = PROPS.forestCell;
    let nearest = Infinity;
    for (let cx = Math.floor((q.x - 60) / F); cx <= Math.floor((q.x + 60) / F); cx++) for (let cz = Math.floor((q.z - 60) / F); cz <= Math.floor((q.z + 60) / F); cz++) {
      const c = buildForestCell(s.world, cx, cz);
      for (let o = 0; o < c.trees.length; o += TREE_STRIDE) nearest = Math.min(nearest, Math.hypot(c.x0 + c.trees[o] - q.x, c.z0 + c.trees[o + 2] - q.z));
    }
    expect(nearest).toBeGreaterThanOrEqual(RESCUE.sky);
    expect(s.world.roadAt(q.x, q.z)?.d ?? Infinity).toBeGreaterThanOrEqual(RESCUE.sky);
    expect(s.said[0]).toMatchObject({ type: 'stranded', men: count(q.alive) });
  });

  it('picked up and taken to a supply point, it is over, and they are ready to fight', () => {
    const s = scene(1000), q = s.call();
    s.run(1);
    expect(s.R.status.call).toMatchObject({ x: q.x, z: q.z, aboard: false });
    s.sim.takeAway(q);
    s.aboard.push(q);
    s.run(1);
    expect(q.stranded).toBe(false);
    expect(s.R.status.call?.aboard).toBe(true);
    s.p.served = true;
    s.run(1);
    expect(kinds(s.said)).toEqual(['stranded', 'rescued', 'delivered']);
    expect(s.R.done).toBe(1);
    expect(s.R.status.call).toBeNull();
    // The next call comes after a while, not at once.
    s.run(RESCUE.next - 10);
    expect(kinds(s.said).filter((k) => k === 'stranded')).toHaveLength(1);
    s.run(80, () => kinds(s.said).filter((k) => k === 'stranded').length > 1);
    expect(kinds(s.said).at(-1)).toBe('stranded');
  });

  it('let out short of one, they still need bringing in', () => {
    const s = scene(1000), q = s.call();
    s.sim.takeAway(q);
    s.aboard.push(q);
    s.run(1);
    s.aboard.length = 0;
    // (They stand where they are put: walking is another test's.)
    s.sim.update = () => {};
    s.sim.squads.push(q);
    q.inside = 0;
    s.run(5);
    expect(kinds(s.said)).toEqual(['stranded', 'rescued']);
    expect(s.R.status.call?.aboard).toBe(false);
    const at = s.supply.near(0, 0, 9000)[0];
    s.sim.remove(q.id);
    Object.assign(q, { x: at.x, z: at.z });
    s.sim.squads.push(q);
    s.run(1);
    expect(kinds(s.said).at(-1)).toBe('delivered');
  });

  it('lost with the helicopter, the call ends', () => {
    const s = scene(1000), q = s.call();
    s.sim.takeAway(q);
    s.aboard.push(q);
    s.run(1);
    s.aboard.length = 0;
    s.run(1);
    expect(kinds(s.said).at(-1)).toBe('strandedLost');
    expect(s.R.status.call).toBeNull();
  });

  it('nobody calls a jet or a tank, and one far behind is given up for a nearer one', () => {
    const s = scene(1000);
    s.p.can = false;
    s.run(RESCUE.first + 30);
    expect(s.sim.squads).toHaveLength(0);
    s.p.can = true;
    const q = s.call();
    s.p.x = q.x + RESCUE.giveUp + 500;
    s.run(60, () => s.sim.squads.length > 0 && s.sim.squads[0] !== q);
    expect(s.sim.squads).not.toContain(q);
    expect(kinds(s.said)).not.toContain('strandedLost');
  });
});

it('squads at a supply point get their lost soldiers back; squads in the field do not', () => {
  const s = scene(1000), at = s.supply.near(0, 0, 9000)[0];
  s.p.can = false;
  const near = s.sim.add(0, at.x + 5, at.z, 0), field = s.sim.add(0, at.x + 400, at.z, 0), foe = s.sim.add(1, at.x - 5, at.z, 0);
  for (const q of [near, field, foe]) q.alive = 0b010010;
  s.run(TRANSPORT.mend * 4 + 0.5);
  expect(count(near.alive)).toBe(SQUAD.size);
  expect(count(field.alive)).toBe(2);
  expect(count(foe.alive)).toBe(2);
});
