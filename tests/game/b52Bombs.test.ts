import { describe, expect, it } from 'vitest';
import { Combat, type CombatEvent, type CombatInput, type PlayerState } from '../../src/game/combat';
import { bombCount, LOADOUTS } from '../../src/data/weapons';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';

const world = new World(424242);
const DT = 1 / 60;

/** Flying north at 200 m/s, level, `alt` metres up, far from anything. */
function bomber(alt: number): PlayerState {
  const x = 40000, z = 40000;
  const y = world.height(x, z) + alt;
  return { x, y, z, vx: 0, vy: 0, vz: -200, qx: 0, qy: 0, qz: 0, qw: 1, radius: 20, agl: alt, alive: true, fragility: 0.55 };
}

const input = (o: Partial<CombatInput> = {}): CombatInput => ({ gun: false, missile: false, flares: false, ray: null, ...o });

function setup() {
  const combat = new Combat(world, { hit: () => {} }, rng(7));
  combat.home = { x: 0, z: 0 };
  combat.arm('b52');
  return combat;
}

/** Run `secs` with the aircraft held still, collecting the events. */
function run(combat: Combat, p: PlayerState, secs: number, first: Partial<CombatInput> = {}): CombatEvent[] {
  const all: CombatEvent[] = [];
  for (let t = 0; t < secs; t += DT) {
    combat.update(DT, p, input(t === 0 ? first : {}), true);
    all.push(...combat.takeEvents());
  }
  return all;
}

describe('B-52 bomb load', () => {
  it('carries five kinds, 84 bombs in all, Mk 82s selected first', () => {
    const combat = setup();
    const L = LOADOUTS.b52;
    expect(L.bombs!.map((b) => b.kind)).toEqual(['mk82', 'mk84', 'cbu', 'jdam', 'mop']);
    expect(bombCount(L)).toBe(84);
    expect(combat.bombStock).toEqual([51, 8, 12, 12, 1]);
    expect(combat.bombType).toBe(0);
    // Every bomb has a rack of its own on the model.
    for (const b of L.bombs!) expect(b.from!.length).toBeGreaterThanOrEqual(b.count);
  });

  it('one press ripples out a stick of six Mk 82s', () => {
    const combat = setup();
    const events = run(combat, bomber(800), 2, { bomb: true });
    expect(events.filter((e) => e.type === 'bombRelease')).toHaveLength(6);
    expect(combat.bombStock[0]).toBe(45);
  });

  it('the type switch steps through the kinds, and an empty kind hands over to the next', () => {
    const combat = setup();
    const p = bomber(800);
    const sel = run(combat, p, 0.1, { switchAmmo: true }).find((e) => e.type === 'bombSelect');
    expect(combat.bombType).toBe(1);
    expect(sel?.type === 'bombSelect' && sel.name).toBe(LOADOUTS.b52.bombs![1].name);
    // On to the MOP and drop it: with none left, the selector moves on to a kind that has some.
    for (let i = 0; i < 3; i++) run(combat, p, 0.05, { switchAmmo: true });
    expect(combat.bombType).toBe(4);
    run(combat, p, 1, { bomb: true });
    expect(combat.bombStock[4]).toBe(0);
    expect(combat.bombType).not.toBe(4);
    expect(combat.bombsLeft).toBeGreaterThan(0);
  });

  it('a cluster dispenser opens into bomblets over the ground', () => {
    const combat = setup();
    const p = bomber(1500);
    combat.bombType = 2;
    run(combat, p, 0.05, { bomb: true });
    const q = { ...p, alive: false };
    let most = 0;
    for (let t = 0; t < 25; t += DT) {
      combat.update(DT, q, input(), true);
      combat.takeEvents();
      most = Math.max(most, combat.bullets.filter((b) => b.bomblet).length);
    }
    expect(most).toBeGreaterThanOrEqual(LOADOUTS.b52.bombs![2].cluster!.bomblets);
  });
});
