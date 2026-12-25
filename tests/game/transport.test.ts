import { describe, expect, it } from 'vitest';
import { perkEffects } from '../../src/data/perks';
import { NAV, ROPE, SQUAD, TRANSPORT } from '../../src/data/squads';
import { VEHICLES } from '../../src/data/vehicles';
import { count } from '../../src/game/squadFight';
import { SquadNav } from '../../src/game/squadNav';
import { present, SquadSim } from '../../src/game/squads';
import { Transport, type TransportEvent } from '../../src/game/transport';
import { FlatEnvironment } from '../../src/sim/environment';
import { Simulation } from '../../src/sim/simulation';
import { NAV_TILE_SIZE, type NavTile } from '../../src/world/navTile';

const N = NAV.tileCells, Y = 10, DT = 1 / 60;
const FULL = (1 << SQUAD.size) - 1;

/** A vehicle standing at (100, 100) on flat ground, `up` metres above where soldiers walk, and closed cells where `shut` says. */
function rig(id: string, o: { up?: number; airborne?: boolean; payload?: number; shut?: (x: number, z: number) => boolean } = {}) {
  const spec = VEHICLES[id];
  const env = new FlatEnvironment();
  env.groundHeight = Y + (o.up ?? 0);
  const sim = new Simulation(spec, env, { x: 100, y: Y + (o.up ?? 0) + (o.airborne ? 30 : 0), z: 100, heading: 0.6, airborne: o.airborne, payload: o.payload ?? 0 });
  const nav = new SquadNav((tx, tz, done) => {
    const open = new Uint8Array(N * N).fill(1);
    if (o.shut) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) if (o.shut(tx * NAV_TILE_SIZE + (i + 0.5) * NAV.cell, tz * NAV_TILE_SIZE + (j + 0.5) * NAV.cell)) open[j * N + i] = 0;
    done({ tx, tz, y: new Float32Array(N * N).fill(Y), open, boxes: new Float32Array(0) } satisfies NavTile);
  });
  const squads = new SquadSim(nav, () => Y);
  const T = new Transport(squads);
  T.serve(spec);
  const events: TransportEvent[] = [];
  let held = false;
  const run = (seconds: number, until?: () => boolean, each?: () => void) => {
    let t = 0;
    for (; t < seconds && !until?.(); t += DT) {
      if (!o.airborne) sim.advance(DT);
      T.update(DT, sim.body, held, perkEffects(id));
      squads.update(DT);
      each?.();
      events.push(...T.takeEvents());
    }
    return t;
  };
  const press = (hold = 0) => {
    T.press();
    held = true;
    run(Math.max(DT, hold));
    held = false;
    run(DT);
  };
  const had = (type: TransportEvent['type']) => events.some((e) => e.type === type);
  const why = () => events.flatMap((e) => (e.type === 'refused' ? [e.why] : []));
  /** Pick up whoever is nearest. */
  const load = (mask = FULL) => {
    const q = squads.add(0, 100, 118, 0);
    q.alive = mask;
    run(1);
    press();
    run(15, () => T.aboard.includes(q));
    return q;
  };
  return { spec, body: sim.body, sim, squads, T, events, run, press, had, why, load };
}

describe('carrying squads', () => {
  it('only the vehicles meant to have seats have them', () => {
    const seats = Object.fromEntries(Object.entries(VEHICLES).filter(([, v]) => v.squads).map(([id, v]) => [id, v.squads]));
    expect(seats).toEqual({ utility: 1, medium: 1, rescue: 1, heavy: 4, ifv: 1, lav: 1 });
    for (const id of Object.keys(seats)) expect(VEHICLES[id].door, id).toBeDefined();
  });

  it.each(['utility', 'medium', 'rescue', 'heavy', 'ifv', 'lav'])('%s: a squad gets in, and gets out again where it has been flown', (id) => {
    const r = rig(id), q = r.squads.add(0, 100, 120, 0);
    r.run(1);
    expect(r.T.status.press).toBe('in');
    r.press();
    const took = r.run(15, () => r.T.aboard.length === 1);
    expect(took).toBeGreaterThan(2);
    expect(took).toBeLessThan(9);
    expect(r.had('boarded')).toBe(true);
    // Aboard, they are nowhere on the ground.
    expect(r.squads.squads).toHaveLength(0);
    expect(r.T.status.aboard).toEqual([SQUAD.size]);
    r.body.pos.x += 900;
    r.run(1);
    expect(r.T.status.press).toBe('out');
    r.press();
    r.run(12, () => r.had('landed'));
    expect(r.had('landed')).toBe(true);
    expect(r.T.aboard).toHaveLength(0);
    expect(r.squads.squads).toEqual([q]);
    expect(count(present(q))).toBe(SQUAD.size);
    r.run(8);
    expect(Math.hypot(q.x - r.body.pos.x, q.z - r.body.pos.z)).toBeLessThan(TRANSPORT.form[2] + 9);
    for (const m of q.soldiers) expect(Math.hypot(m.x - q.x, m.z - q.z)).toBeLessThan(SQUAD.holdRadius + 2);
    // They can be sent on from there.
    r.squads.order(q.id, q.x + 60, q.z);
    r.run(50);
    expect(Math.hypot(q.x - r.body.pos.x, q.z - r.body.pos.z)).toBeGreaterThan(30);
  });

  it.each(['utility', 'heavy', 'ifv', 'lav'])('%s: nobody walks through it on the way in', (id) => {
    for (const a of [0, 1, 2, 3, 4, 5]) {
      const r = rig(id), w = r.spec.body.width / 2, back = r.spec.door!.z;
      const q = r.squads.add(0, 100 + Math.sin(a) * 20, 100 + Math.cos(a) * 20, 0);
      r.run(1);
      r.press();
      let inside = 0;
      r.run(15, () => r.T.aboard.length === 1, () => {
        const c = Math.cos(r.body.att.heading), s = Math.sin(r.body.att.heading);
        q.soldiers.forEach((m, k) => {
          if (!(present(q) & (1 << k))) return;
          const dx = m.x - r.body.pos.x, dz = m.z - r.body.pos.z, x = dx * c + dz * s, z = -dx * s + dz * c;
          if (Math.abs(x) < w && z > -4 && z < Math.max(back - 0.5, 1)) inside++;
        });
      });
      expect(r.T.aboard, `from ${a}`).toHaveLength(1);
      expect(inside, `from ${a}`).toBe(0);
    }
  });

  it('they are real weight in a helicopter, soldier by soldier, and nothing to the Bradley', () => {
    const r = rig('utility');
    r.run(0.1);
    const before = r.body.tel.mass;
    r.load();
    r.run(0.2);
    expect(r.body.cargo).toBe(SQUAD.size * SQUAD.soldierMass);
    expect(r.body.tel.mass - before).toBeCloseTo(600, -1);
    r.press();
    r.run(12, () => r.had('landed'));
    r.run(0.1);
    expect(r.body.cargo).toBe(0);
    const b = rig('ifv');
    b.run(0.1);
    const m = b.body.tel.mass;
    b.load();
    b.run(0.2);
    expect(Math.abs(b.body.tel.mass - m)).toBeLessThan(5);
  });

  it('a helicopter that would be too heavy refuses, and says by how much', () => {
    const d = VEHICLES.utility.mass, fuel = VEHICLES.utility.fuel.capacity;
    const r = rig('utility', { payload: d.maxTakeoff - d.empty - d.crew - fuel - 400 });
    r.squads.add(0, 100, 118, 0);
    r.run(1);
    expect(r.T.status.why).toBe('heavy');
    expect(r.T.status.over).toBeGreaterThanOrEqual(190);
    expect(r.T.status.over).toBeLessThanOrEqual(210);
    r.press();
    expect(r.why()).toEqual(['heavy']);
    expect(r.squads.squads[0].ride).toBeNull();
  });

  it('says why not: no seats, in the air, nobody near, an enemy, a roof', () => {
    const wasp = rig('scout');
    wasp.squads.add(0, 100, 118, 0);
    wasp.run(1);
    wasp.press();
    expect(wasp.why()).toEqual(['seats']);

    const air = rig('utility', { airborne: true });
    air.press();
    expect(air.why()).toEqual(['land']);

    const alone = rig('utility');
    alone.squads.add(0, 100, 100 + TRANSPORT.reach + 5, 0);
    alone.squads.add(1, 100, 118, 0);
    alone.run(1);
    alone.press();
    expect(alone.why()).toEqual(['none']);

    const roof = rig('utility', { up: 12 });
    roof.squads.add(0, 100, 118, 0);
    roof.run(1);
    expect(roof.T.status.why).toBe('ground');
    roof.press();
    expect(roof.why()).toEqual(['ground']);
  });

  it('nobody gets out where there is no open ground', () => {
    const r = rig('utility', { shut: (x) => x > 500 });
    r.load();
    r.body.pos.x += 900;
    r.run(1);
    r.press();
    expect(r.why()).toEqual(['ground']);
    expect(r.T.aboard).toHaveLength(1);
  });

  it('the Atlas takes four squads on one landing, and sets them down one after another, apart', () => {
    const r = rig('heavy');
    for (const [x, z] of [[100, 122], [122, 100], [80, 95], [104, 78], [85, 120]]) r.squads.add(0, x, z, 0);
    r.run(1);
    for (let k = 0; k < 4; k++) {
      // The key goes on as it began: picking up.
      expect(r.T.status.press).toBe('in');
      r.press();
      r.run(15, () => r.T.aboard.length === k + 1);
    }
    expect(r.T.aboard).toHaveLength(4);
    expect(r.body.cargo).toBe(2400);
    r.run(0.1);
    // Full: only out from here.
    expect(r.T.status.press).toBe('out');
    r.body.pos.x += 900;
    r.run(0.2);
    for (let k = 3; k >= 0; k--) {
      r.run(1);
      expect(r.T.status.press).toBe('out');
      r.press();
      r.run(15, () => !r.T.status.moving);
      expect(r.T.aboard).toHaveLength(k);
    }
    const out = r.squads.squads.filter((q) => q.x > 500);
    expect(out).toHaveLength(4);
    for (const a of out) for (const b of out) if (a !== b) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(SQUAD.holdRadius * 2 - 0.1);
  });

  it('with a squad aboard and another outside, a tap does the one and a hold the other', () => {
    const tap = rig('heavy'), hold = rig('heavy');
    for (const r of [tap, hold]) {
      r.load();
      r.body.pos.x += 900;
      r.squads.add(0, r.body.pos.x, r.body.pos.z + 22, 0);
      // Off the ground for a moment: a new landing.
      r.T.update(DT, { ...r.body, tel: { ...r.body.tel, onGround: false }, vel: r.body.vel, pos: r.body.pos } as typeof r.body, false);
      r.run(1);
      expect([r.T.status.press, r.T.status.hold]).toEqual(['out', 'in']);
    }
    tap.press();
    expect(tap.T.status.moving?.way).toBe('out');
    hold.press(TRANSPORT.hold + 0.1);
    expect(hold.T.status.moving?.way).toBe('in');
  });

  it('lifting off early leaves the squad behind, whole', () => {
    const r = rig('utility'), q = r.squads.add(0, 100, 118, 0);
    r.run(1);
    r.press();
    r.run(15, () => r.T.status.moving?.done === 3);
    expect(r.T.status.moving).toEqual({ way: 'in', done: 3, of: 6, rope: false });
    r.body.vel.x = 8;
    r.T.update(DT, r.body, false);
    expect(r.T.takeEvents()).toEqual([{ type: 'broken', way: 'in' }]);
    expect(q.ride).toBeNull();
    expect(count(present(q))).toBe(SQUAD.size);
    expect(r.body.cargo).toBe(0);
  });

  it('whoever is aboard is lost with the vehicle; whoever is still outside is not', () => {
    const r = rig('utility');
    r.load();
    r.body.destroyed = true;
    r.run(0.1);
    expect(r.events.at(-1)).toEqual({ type: 'lost', men: SQUAD.size });
    expect(r.T.aboard).toHaveLength(0);

    const half = rig('utility'), q = half.squads.add(0, 100, 118, 0);
    half.run(1);
    half.press();
    half.run(15, () => count(q.inside) === 2);
    half.body.destroyed = true;
    half.run(0.1);
    expect(half.events.at(-1)).toEqual({ type: 'lost', men: 2 });
    expect(count(q.alive)).toBe(4);
    expect(q.ride).toBeNull();
  });

  it('a squad behind a wall finds its own way round to the door', () => {
    // A wall 40 m long between them and the helicopter.
    const r = rig('utility', { shut: (x, z) => z > 108 && z < 112 && x > 80 && x < 120 });
    const q = r.squads.add(0, 100, 122, 0);
    r.run(1);
    r.press();
    expect(q.ride).toBeNull();
    r.run(TRANSPORT.patience + 10, () => r.T.aboard.length === 1);
    expect(r.T.aboard).toEqual([q]);
  });

  it('the medic brings back one lost soldier every ten seconds, in the air only', () => {
    const r = rig('rescue');
    const q = r.load(0b000111);
    expect(count(q.alive)).toBe(3);
    r.run(15);
    expect(count(q.alive)).toBe(3);
    const up = { ...r.body, tel: { ...r.body.tel, onGround: false }, kind: r.body.kind, vel: r.body.vel, pos: r.body.pos } as typeof r.body;
    const fly = (s: number) => {
      for (let t = 0; t < s; t += DT) r.T.update(DT, up, false, perkEffects('rescue'));
    };
    fly(10.1);
    expect(count(q.alive)).toBe(4);
    fly(30);
    expect(q.alive).toBe(FULL);
    expect(up.cargo).toBe(600);
  });

  it('a loaded Mule, tanks full, still lifts off, and nobody gets out while it climbs', () => {
    const r = rig('utility');
    r.load();
    r.sim.keyDown('KeyJ');
    r.sim.keyUp('KeyJ');
    r.run(30, () => r.body.tel.rotorRpm > 0.98);
    r.sim.keyDown('Space');
    r.run(12, () => r.body.tel.radarAlt > 4);
    r.sim.keyUp('Space');
    expect(r.body.tel.radarAlt).toBeGreaterThan(4);
    expect(r.body.cargo).toBe(600);
    r.press();
    expect(r.why()).toEqual(['hover']);
    expect(r.T.aboard).toHaveLength(1);
  });

  it('a new vehicle starts empty', () => {
    const r = rig('utility');
    r.load();
    r.T.serve(VEHICLES.heavy);
    expect(r.T.aboard).toHaveLength(0);
    expect(r.T.status.seats).toBe(4);
  });
});

describe('down ropes from the hover', () => {
  /** A squad aboard, hanging still `up` metres above the ground (the flying is another test's). */
  function hover(id: string, up: number, o: Parameters<typeof rig>[1] = {}) {
    const r = rig(id, o);
    const q = r.load();
    const body = r.body as unknown as { pos: { x: number; y: number; z: number }; vel: { x: number; y: number; z: number }; tel: { onGround: boolean } };
    const at = { up, x: 1000, vx: 0, vy: 0 };
    const run = (seconds: number, until?: () => boolean, each?: () => void) => {
      let t = 0;
      for (; t < seconds && !until?.(); t += DT) {
        at.x += at.vx * DT;
        at.up += at.vy * DT;
        r.body.pos.x = at.x;
        r.body.pos.y = Y + r.body.restHeight + at.up;
        r.body.vel.x = at.vx;
        r.body.vel.y = at.vy;
        r.body.vel.z = 0;
        body.tel.onGround = false;
        r.body.tel.radarAlt = at.up;
        r.T.update(DT, r.body, false);
        r.squads.update(DT);
        r.events.push(...r.T.takeEvents());
        each?.();
      }
      return t;
    };
    run(1);
    const press = () => {
      r.T.press();
      run(DT);
    };
    return { ...r, q, at, run, press };
  }

  it.each([['utility', 25], ['medium', 12], ['rescue', 29], ['heavy', 20], ['utility', 2]])('%s from %d m: all six slide down, land on their feet and form up', (id, up) => {
    const r = hover(id, up);
    expect(r.T.status.press).toBe('out');
    expect(r.T.status.rope).toBe(true);
    expect(r.T.status.height).toBeCloseTo(up, 0);
    r.press();
    expect(r.T.status.moving).toMatchObject({ way: 'out', rope: true, of: 6 });
    let most = 0, fastest = 0;
    const last = new Map<number, number>();
    const t = r.run(30, () => r.had('landed'), () => {
      most = Math.max(most, count(r.q.roped));
      r.q.soldiers.forEach((m, k) => {
        if (!(r.q.roped & (1 << k))) return void last.delete(k);
        expect(m.y).toBeGreaterThanOrEqual(Y - 0.01);
        if (last.has(k)) fastest = Math.max(fastest, (last.get(k)! - m.y) / DT);
        last.set(k, m.y);
      });
    });
    expect(r.had('landed')).toBe(true);
    expect(t).toBeLessThan(16);
    expect(fastest).toBeLessThan(ROPE.slide + 1);
    if (up > 15) expect(most).toBeGreaterThan(1);
    expect(r.T.aboard).toHaveLength(0);
    expect(r.body.cargo).toBe(0);
    expect(count(present(r.q))).toBe(6);
    // The ropes fall, and the squad is one like any other.
    r.run(10);
    expect(r.T.ropes).toHaveLength(0);
    for (const m of r.q.soldiers) {
      expect(m.y).toBe(Y);
      expect(Math.hypot(m.x - r.q.x, m.z - r.q.z)).toBeLessThan(SQUAD.holdRadius + 2);
    }
    r.squads.order(r.q.id, r.q.x + 60, r.q.z);
    const x = r.q.x;
    r.run(40);
    expect(r.q.x - x).toBeGreaterThan(30);
  });

  it('too high, or not holding still: they stay in, and it says why', () => {
    const high = hover('utility', ROPE.max + 8);
    expect(high.T.status.why).toBe('high');
    high.press();
    expect(high.why()).toEqual(['high']);
    const fast = hover('utility', 15);
    fast.at.vx = ROPE.drift + 2;
    fast.run(1);
    expect(fast.T.status.why).toBe('hover');
    fast.press();
    expect(fast.why()).toEqual(['hover']);
    for (const r of [high, fast]) expect(r.T.aboard).toHaveLength(1);
    // Passing over at speed nobody is told anything.
    fast.at.vx = 50;
    fast.run(1);
    expect(fast.T.status.why).toBeNull();
  });

  it('nobody goes down on to a roof or into the water', () => {
    const r = hover('utility', 15, { shut: (x) => x > 500 });
    r.press();
    expect(r.why()).toEqual(['ground']);
    expect(r.T.ropes).toHaveLength(0);
    expect(r.T.aboard).toEqual([r.q]);
  });

  it('with a wall on one side they all take the other rope', () => {
    const r = hover('utility', 15);
    const [c, s] = [Math.cos(r.body.att.heading), Math.sin(r.body.att.heading)];
    const w = hover('utility', 15, { shut: (x, z) => (x - 1000) * c + (z - 100) * s > 1.2 && x > 500 });
    w.press();
    expect(w.T.ropes).toHaveLength(1);
    w.run(30, () => w.had('landed'));
    expect(count(present(w.q))).toBe(6);
  });

  it('flying off early lets the ropes go: those on them get down, the rest stay aboard', () => {
    const r = hover('utility', 25);
    r.press();
    r.run(15, () => count(r.q.inside) === 3);
    expect(count(r.q.roped)).toBeGreaterThan(0);
    r.at.vx = ROPE.loose + 3;
    r.run(0.1);
    expect(r.events.at(-1)).toEqual({ type: 'cut', left: 3, squad: 1 });
    expect(r.T.status.aboard).toEqual([3]);
    expect(r.body.cargo).toBe(300);
    r.run(8);
    expect(r.T.ropes).toHaveLength(0);
    expect(count(present(r.q))).toBe(3);
    expect(r.q.ride).toBeNull();
    for (const [k, m] of r.q.soldiers.entries()) if (r.q.alive & (1 << k)) expect(m.y).toBe(Y);
    // The other three can follow later, as a squad of their own.
    r.at.vx = 0;
    r.run(1);
    r.press();
    r.run(20, () => r.had('landed'));
    expect(r.squads.squads.filter((q) => q.team === 0).map((q) => count(present(q)))).toEqual([3, 3]);
  });

  it('let go before anyone has left, the whole squad is still aboard', () => {
    const r = hover('utility', 25);
    r.press();
    r.at.vx = ROPE.loose + 3;
    r.run(0.1);
    expect(r.T.aboard).toEqual([r.q]);
    expect(r.squads.squads).toHaveLength(0);
    r.at.vx = 0;
    r.run(1);
    r.press();
    r.run(20, () => r.had('landed'));
    expect(count(present(r.q))).toBe(6);
  });

  it('shot down with people on the ropes: those still inside are lost, those outside are not', () => {
    const r = hover('utility', 25);
    r.press();
    r.run(15, () => count(r.q.inside) === 4);
    r.body.destroyed = true;
    r.run(6);
    expect(r.events.at(-1)).toEqual({ type: 'lost', men: 4 });
    expect(count(present(r.q))).toBe(2);
    expect(r.q.ride).toBeNull();
  });

  it('someone hit on a rope falls from where they were', () => {
    const r = hover('utility', 25);
    r.press();
    r.run(15, () => r.q.soldiers.some((m, k) => !!(r.q.roped & (1 << k)) && m.y < Y + 18));
    const k = r.q.soldiers.findIndex((_, i) => r.q.roped & (1 << i));
    r.squads.kill(r.q, k, 0, 0);
    expect(r.squads.fallen.at(-1)!.drop).toBeGreaterThan(10);
    r.run(20, () => r.had('landed'));
    expect(count(present(r.q))).toBe(5);
  });

  it('the Atlas puts four squads down from one hover', () => {
    const r = hover('heavy', 20);
    for (let k = 0; k < 3; k++) {
      const q = r.squads.add(0, 0, 0, 0);
      r.squads.takeAway(q);
      r.T.aboard.push(q);
    }
    for (let k = 3; k >= 0; k--) {
      r.run(1);
      r.press();
      r.run(30, () => !r.T.status.moving);
      expect(r.T.aboard).toHaveLength(k);
    }
    expect(r.squads.squads).toHaveLength(4);
  });
});

it('the crew of a supply point sees to the wounded aboard', () => {
  const r = rig('utility'), q = r.load(0b001011);
  for (let t = 0; t < TRANSPORT.mend * 3 + 0.5; t += DT) r.T.update(DT, r.body, false, undefined, true);
  expect(q.alive).toBe(FULL);
  expect(q.inside).toBe(FULL);
});
