import { describe, expect, it } from 'vitest';
import { ARMS, ON_FOOT } from '../../src/data/arms';
import { ENEMY, LOADOUTS, PVP } from '../../src/data/weapons';
import { Combat, Owner, type CombatEvent, type CombatInput, type PilotTarget, type PlayerState } from '../../src/game/combat';
import { Hands } from '../../src/game/hands';
import { compoundsNear } from '../../src/world/compounds';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';

const world = new World(424242);
/** Flat enough ground far from any compound. */
const field = (() => {
  for (let i = 0; ; i++) {
    const x = 9000 + i * 700, z = -4000 + i * 310, h = world.height(x, z);
    if (h > 5 && [[60, 0], [0, -60], [0, -120], [0, 30]].every(([a, b]) => Math.abs(world.height(x + a, z + b) - h) < 1.5) && !compoundsNear(world, x, z, 4000).length) return { x, y: h, z };
  }
})();

function soldier(): PlayerState {
  return { x: field.x, y: field.y + 0.9, z: field.z, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, radius: 0.6, agl: 0, alive: true, fragility: ON_FOOT.frail, foot: true, eyeY: field.y + 1.62, kneel: 0 };
}

function setup() {
  const hits: number[] = [];
  const combat = new Combat(world, { hit: (a) => hits.push(a) }, rng(11));
  combat.home = { x: field.x + 50000, z: field.z };
  combat.arm('rifleman');
  return { combat, p: soldier(), hits };
}

const target = (o: Partial<PilotTarget>): PilotTarget => ({ id: 7, x: field.x, y: field.y + 0.9, z: field.z - 60, vx: 0, vy: 0, vz: 0, radius: 0.6, alive: true, ...o });

/** Looking from the eyes at a point. */
function at(p: PlayerState, x: number, y: number, z: number): CombatInput['ray'] {
  const dx = x - p.x, dy = y - p.eyeY!, dz = z - p.z, l = Math.hypot(dx, dy, dz);
  return { ox: p.x, oy: p.eyeY!, oz: p.z, dx: dx / l, dy: dy / l, dz: dz / l };
}

function run(combat: Combat, p: PlayerState, seconds: number, input: (f: number) => Partial<CombatInput>): CombatEvent[] {
  const all: CombatEvent[] = [], dt = 1 / 60;
  for (let f = 0; f < Math.round(seconds * 60); f++) {
    combat.update(dt, p, { gun: false, missile: false, flares: false, ray: null, ...input(f) }, true);
    all.push(...combat.takeEvents());
  }
  return all;
}

describe('hands', () => {
  it('counts rounds, reloads what is missing and runs dry', () => {
    const h = new Hands([ARMS.carbine, ARMS.at4]);
    h.update(1);
    for (let n = 0; n < 12; n++) {
      h.shot(ARMS.carbine, () => 0.5);
      h.update(0.2);
    }
    expect(h.mags[0]).toBe(18);
    expect(h.reload()).toBe(true);
    expect(h.ready).toBe(false);
    expect(h.update(ARMS.carbine.reload + 0.01)).toBe(true);
    expect([h.mags[0], h.spares[0]]).toEqual([30, 168]);
    expect(h.reload()).toBe(false);
    h.spares[0] = 0;
    h.mags[0] = 3;
    expect(h.reload()).toBe(false);
  });

  it('switching drops a reload and takes a moment', () => {
    const h = new Hands([ARMS.carbine, ARMS.at4]);
    h.update(1);
    h.mags[0] = 5;
    h.reload();
    expect(h.pick(-1)).toBe(true);
    expect(h.i).toBe(1);
    expect(h.ready).toBe(false);
    h.update(1);
    expect(h.ready).toBe(true);
    expect(h.pick(1)).toBe(false);
    expect(h.pick(0)).toBe(true);
    expect(h.mags[0]).toBe(5);
  });

  it('is filled up again at a supply point', () => {
    const h = new Hands([ARMS.carbine, ARMS.at4]);
    h.mags.fill(0);
    h.spares.fill(0);
    for (let t = 0; t < ON_FOOT.restock + 0.2; t += 1 / 60) h.restock(1 / 60 / ON_FOOT.restock);
    expect(h.full).toBe(true);
    expect(h.left).toBe(1);
  });
});

describe('fighting on foot', () => {
  it('a held trigger empties the magazine at the rifle’s rate and it reloads by itself', () => {
    const { combat, p } = setup();
    run(combat, p, 1, () => ({}));
    const e = run(combat, p, 1, (f) => ({ gun: true, pull: f === 0, ray: at(p, field.x, field.y + 3, field.z - 200) }));
    const shots = e.filter((x) => x.type === 'handFire').length;
    expect(shots).toBeGreaterThanOrEqual(12);
    expect(shots).toBeLessThanOrEqual(14);
    run(combat, p, 1.7, () => ({ gun: true, ray: at(p, field.x, field.y + 3, field.z - 200) }));
    expect(combat.hands!.reloading).toBeGreaterThan(0);
    run(combat, p, 3, () => ({}));
    expect(combat.hands!.mags[0]).toBe(30);
  });

  it('aimed fire at another soldier hits, the head harder', () => {
    const shoot = (y: number) => {
      const { combat, p } = setup();
      combat.pilots = [target({ tall: 1.8 })];
      run(combat, p, 1, () => ({}));
      combat.hands!.mags[0] = 1;
      combat.hands!.spares[0] = 0;
      run(combat, p, 0.4, (f) => ({ gun: f < 5, pull: f === 0, aimed: true, ray: at(p, field.x, y, field.z - 60) }));
      return combat.pvpHits;
    };
    const body = shoot(field.y + 1.1), head = shoot(field.y + 1.68);
    expect(body).toHaveLength(1);
    expect(body[0].amount).toBeCloseTo(ARMS.carbine.flesh, 3);
    expect(head[0].amount).toBeCloseTo(ARMS.carbine.flesh * ON_FOOT.head, 3);
    expect(shoot(field.y + 3.2)).toHaveLength(0);
  });

  it('the launcher does to a tank what a rifle cannot', () => {
    const { combat, p } = setup();
    combat.pilots = [target({ radius: 2.6, vehicle: 'mbt' })];
    run(combat, p, 1, (f) => ({ arm: f === 0 ? 1 : undefined }));
    run(combat, p, 1.2, (f) => ({ gun: f === 0, pull: f === 0, aimed: true, ray: at(p, field.x, field.y + 1, field.z - 60) }));
    const best = Math.max(...combat.pvpHits.map((h) => h.amount));
    expect(best).toBeGreaterThan(0.8);
    expect(combat.pvpHits[0].pen).toBe(ARMS.at4.pen);
    expect(combat.hands!.mags[1]).toBe(0);
    expect(combat.hands!.reloading).toBeGreaterThan(0);
  });

  it('its burst reaches people near where it lands, and the shooter if too close', () => {
    const { combat, p, hits } = setup();
    const g = world.height(field.x, field.z - 60);
    combat.pilots = [target({ tall: 1.8, x: field.x + 2.5, y: g + 0.9 }), target({ id: 8, tall: 1.8, x: field.x + 30, y: g + 0.9 })];
    run(combat, p, 1, (f) => ({ arm: f === 0 ? 1 : undefined }));
    run(combat, p, 1.2, (f) => ({ gun: f === 0, pull: f === 0, aimed: true, ray: at(p, field.x, g - 0.05, field.z - 60) }));
    expect(combat.pvpHits.some((h) => h.id === 7 && h.amount > 0.5)).toBe(true);
    expect(combat.pvpHits.some((h) => h.id === 8)).toBe(false);
    expect(hits).toHaveLength(0);
    run(combat, p, 4, () => ({}));
    run(combat, p, 1, (f) => ({ gun: f === 0, pull: f === 0, ray: at(p, field.x, field.y - 0.3, field.z - 3) }));
    expect(hits.length).toBeGreaterThan(0);
  });

  it('the missile fires only at a locked aircraft, and goes on after the weapon is put away', () => {
    const { combat, p } = setup();
    const heli = target({ y: field.y + 250, z: field.z - 700, air: true, radius: 4, vehicle: 'utility' });
    combat.pilots = [heli];
    run(combat, p, 1.2, (f) => ({ arm: f === 0 ? 2 : undefined, ray: at(p, field.x + 500, field.y + 20, field.z) }));
    const early = run(combat, p, 0.1, (f) => ({ gun: true, pull: f === 0, ray: at(p, field.x + 500, field.y + 20, field.z) }));
    expect(early.some((e) => e.type === 'noLock')).toBe(true);
    expect(combat.missiles).toHaveLength(0);
    const ray = at(p, heli.x, heli.y, heli.z);
    run(combat, p, 2.5, () => ({ ray }));
    expect(combat.lock.locked).toBe(true);
    run(combat, p, 0.1, (f) => ({ gun: true, pull: f === 0, ray }));
    expect(combat.missiles).toHaveLength(1);
    expect(combat.hands!.mags[2]).toBe(0);
    run(combat, p, 5, (f) => ({ arm: f === 0 ? 0 : undefined }));
    expect(combat.loadout.missile).toBeUndefined();
    expect(combat.pvpHits.some((h) => h.id === 7 && h.missile)).toBe(true);
  });

  it('switching weapons does not touch the shared loadout tables', () => {
    const { combat, p } = setup();
    run(combat, p, 0.1, (f) => ({ arm: f === 0 ? 2 : undefined }));
    expect(combat.loadout.missile).toBeDefined();
    expect(LOADOUTS.rifleman.missile).toBeUndefined();
  });

  it('a machine-gun round hurts someone on foot far more than an aircraft', () => {
    const { combat, p, hits } = setup();
    run(combat, p, 0.1, () => ({}));
    combat.bullets.push({ x: p.x, y: p.y, z: p.z - 20, vx: 0, vy: 0, vz: 800, life: 1, owner: Owner.Mg, damage: ENEMY.mg.damage, splash: 0, tracer: false, nearMissed: true });
    run(combat, p, 0.1, () => ({}));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toBeGreaterThan(0.1);
    expect(hits[0]).toBeLessThan(0.3);
    expect(ARMS.carbine.flesh * 4).toBeGreaterThan(1);
    expect(PVP.maxHit).toBeGreaterThanOrEqual(1);
  });
});
