import { describe, expect, it } from 'vitest';
import { NAV, SQUAD } from '../../src/data/squads';
import { SquadNav } from '../../src/game/squadNav';
import { SquadSim } from '../../src/game/squads';
import { NAV_TILE_SIZE, type NavTile } from '../../src/world/navTile';

const N = NAV.tileCells;

/** Flat ground, with closed cells where `shut` says. Tiles arrive only when `deliver` is called, if `late`. */
function flat(shut: (x: number, z: number) => boolean = () => false, late = false) {
  const waiting: (() => void)[] = [];
  let asked = 0;
  const nav = new SquadNav((tx, tz, done) => {
    asked++;
    const y = new Float32Array(N * N).fill(10), open = new Uint8Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) open[j * N + i] = shut(tx * NAV_TILE_SIZE + (i + 0.5) * NAV.cell, tz * NAV_TILE_SIZE + (j + 0.5) * NAV.cell) ? 0 : 1;
    const t: NavTile = { tx, tz, y, open, boxes: new Float32Array(0) };
    if (late) waiting.push(() => done(t));
    else done(t);
  });
  const sim = new SquadSim(nav, () => 10);
  const run = (seconds: number, dt = 1 / 60) => {
    for (let t = 0; t < seconds; t += dt) sim.update(dt);
  };
  return { nav, sim, run, asked: () => asked, deliver: () => waiting.splice(0).forEach((f) => f()) };
}

describe('squads', () => {
  it('stand in a ring, facing outward', () => {
    const { sim, run } = flat();
    const q = sim.add(0, 100, 100, 0);
    run(5);
    expect(q.soldiers).toHaveLength(SQUAD.size);
    for (const m of q.soldiers) {
      const d = Math.hypot(m.x - q.x, m.z - q.z);
      expect(d).toBeGreaterThan(2.5);
      expect(d).toBeLessThan(6);
      expect(m.speed).toBe(0);
      // Looking away from the middle.
      expect(Math.sin(m.heading) * (m.x - q.x) - Math.cos(m.heading) * (m.z - q.z)).toBeGreaterThan(0);
    }
  });

  it('walk at walking pace and run at running pace, in file', () => {
    for (const [running, pace] of [[false, SQUAD.walk], [true, SQUAD.run]] as const) {
      const { sim, run } = flat();
      const q = sim.add(0, 10, 10, 0);
      sim.order(q.id, 310, 10, running);
      run(20);
      const x = q.x;
      run(10);
      expect((q.x - x) / 10).toBeCloseTo(pace, 1);
      // One behind the other along the way they came.
      const back = q.soldiers.map((m) => q.x - m.x);
      for (let k = 1; k < back.length; k++) expect(back[k] - back[k - 1]).toBeCloseTo(SQUAD.spacing, 0);
      for (const m of q.soldiers) expect(m.speed).toBeCloseTo(pace, 0);
    }
  });

  it('arrive exactly where they were sent, and spread out again', () => {
    const { sim, run } = flat();
    const q = sim.add(1, 0, 0, 0);
    sim.order(q.id, 61, -47);
    run(70);
    expect(q.state).toBe('hold');
    expect(q.x).toBeCloseTo(61, 3);
    expect(q.z).toBeCloseTo(-47, 3);
    for (const m of q.soldiers) {
      expect(m.filed).toBe(false);
      expect(Math.hypot(m.x - q.x, m.z - q.z)).toBeLessThan(6);
    }
  });

  it('nobody jumps, whatever orders come and go', () => {
    const { sim } = flat((x, z) => Math.abs(x - 80) < 8 && z > -60);
    const q = sim.add(0, 0, 0, 0);
    const dt = 1 / 30;
    let worst = 0;
    const was = q.soldiers.map((m) => ({ x: m.x, z: m.z }));
    for (let i = 0; i < 6000; i++) {
      if (i === 100) sim.order(q.id, 160, 0, true);
      if (i === 700) sim.order(q.id, 0, 100, true);
      if (i === 1500) sim.halt(q.id);
      if (i === 1530) sim.order(q.id, 160, 0, false);
      if (i === 2500) q.alive &= ~0b000101;
      sim.update(dt);
      q.soldiers.forEach((m, k) => {
        worst = Math.max(worst, Math.hypot(m.x - was[k].x, m.z - was[k].z) / dt);
        was[k] = { x: m.x, z: m.z };
      });
    }
    expect(worst).toBeLessThanOrEqual(SQUAD.run * SQUAD.catchUp + 1e-6);
    expect(Math.hypot(q.x - 160, q.z)).toBeLessThan(1);
  });

  it('wait for ground that is still on its way, then set off', () => {
    const { sim, run, deliver, nav } = flat(undefined, true);
    const q = sim.add(0, 10, 10, 0);
    sim.order(q.id, 400, 10, true);
    run(2);
    expect(nav.pending).toBe(1);
    expect(q.x).toBe(10);
    for (let k = 0; k < 40; k++) {
      deliver();
      run(0.1);
    }
    expect(q.state).toBe('move');
    run(110);
    expect(q.x).toBeCloseTo(400, 1);
  });

  it('go as near as they can when there is no way, and say so', () => {
    // A closed ring round the target, too big to count as a yard.
    const { sim, run } = flat((x, z) => Math.abs(Math.hypot(x - 300, z) - 90) < 8 || Math.hypot(x, z) > 700);
    const q = sim.add(0, 0, 0, 0);
    sim.order(q.id, 300, 0, true);
    run(200);
    expect(q.blocked).toBe(true);
    expect(q.state).toBe('hold');
    expect(Math.hypot(q.x - 300, q.z)).toBeLessThan(110);
  });

  it('a target in a closed yard, or in a wall, moves to open ground nearby', () => {
    const { sim, run } = flat((x, z) => Math.abs(Math.hypot(x - 100, z) - 22) < 6);
    const q = sim.add(0, 0, 0, 0);
    sim.order(q.id, 100, 0, true);
    run(60);
    expect(q.blocked).toBe(false);
    expect(q.state).toBe('hold');
    const d = Math.hypot(q.x - 100, q.z);
    expect(d).toBeGreaterThan(26);
    expect(d).toBeLessThan(40);
  });

  it('patrol round their points', () => {
    const { sim, run } = flat();
    const q = sim.add(0, 0, 0, 0);
    sim.patrol(q.id, [{ x: 40, z: 0 }, { x: 0, z: 0 }], 2);
    let turns = 0, side = 0;
    for (let t = 0; t < 120; t++) {
      run(1);
      const now = q.x > 35 ? 1 : q.x < 5 ? -1 : side;
      if (now !== side) turns++;
      side = now;
    }
    expect(turns).toBeGreaterThan(3);
  });

  it('never spend more than the set number of steps in a frame', () => {
    const { sim, nav } = flat((x, z) => (Math.floor(x / 40) + Math.floor(z / 40)) % 3 === 0);
    for (let k = 0; k < 8; k++) sim.order(sim.add(0, k * 30 + 10, 10, 0).id, 900, 900);
    let worst = 0;
    const step = nav.step.bind(nav);
    let n = 0;
    nav.step = (a, b, c) => (n++, step(a, b, c));
    // The first frames also check for closed yards round each target: bounded, but not counted here.
    for (let i = 0; i < 40; i++) sim.update(1 / 60);
    for (let i = 0; i < 400; i++) {
      n = 0;
      sim.update(1 / 60);
      worst = Math.max(worst, n);
    }
    expect(worst).toBeLessThan((NAV.stepsPerFrame + 400) * 8 * 2);
  });
});
