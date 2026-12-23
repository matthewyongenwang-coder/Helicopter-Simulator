import { describe, expect, it } from 'vitest';
import { AID, ARMS, GRENADES, isTube } from '../../src/data/arms';
import { SOLDIER_ORDER, SOLDIERS } from '../../src/data/soldiers';
import { VEHICLES } from '../../src/data/vehicles';
import { LOADOUTS } from '../../src/data/weapons';
import { Aid, type AidScene, type Helper } from '../../src/game/aid';
import { Grenades, type GrenadeEvent } from '../../src/game/grenades';
import { Hands } from '../../src/game/hands';
import type { Squad } from '../../src/game/squads';
import { isEvent, VEHICLE_CODES } from '../../src/net/protocol';
import type { Body } from '../../src/sim/body';

const flat = { surface: () => 5, wall: () => null };
const lob = (more = {}) => ({ x: 0, y: 6.6, z: 0, vx: 0, vy: 4, vz: -14, fuse: GRENADES.fuse, smoke: false, remote: false, ...more });
const fly = (g: Grenades, seconds: number, dt: number): GrenadeEvent[] => {
  const all: GrenadeEvent[] = [];
  for (let t = 0; t < seconds - 1e-9; t += dt) all.push(...g.update(dt));
  return all;
};

describe('grenades', () => {
  it('arc, bounce, come to rest and go off once, on time', () => {
    const g = new Grenades(flat);
    g.throw(lob());
    const before = fly(g, GRENADES.fuse - 0.1, 1 / 60);
    expect(before.some((e) => e.type === 'clink')).toBe(true);
    expect(before.some((e) => e.type === 'burst')).toBe(false);
    const after = fly(g, 0.2, 1 / 60).filter((e) => e.type === 'burst');
    expect(after).toHaveLength(1);
    expect(-after[0].g.z).toBeGreaterThan(12);
    expect(-after[0].g.z).toBeLessThan(40);
    expect(after[0].g.y).toBeCloseTo(5.05, 1);
    expect(g.list).toHaveLength(0);
  });

  it('lands in the same place whatever the frame rate, so every player sees it there', () => {
    const at = [1 / 30, 1 / 60, 1 / 120].map((dt) => {
      const g = new Grenades(flat);
      g.throw(lob());
      return -fly(g, GRENADES.fuse + 0.1, dt).find((e) => e.type === 'burst')!.g.z;
    });
    expect(Math.max(...at) - Math.min(...at)).toBeLessThan(1.5);
  });

  it('comes back off a wall instead of going through it', () => {
    const g = new Grenades({
      surface: () => 5,
      wall: (_ax, _ay, az, bx, by, bz, out) => (az > -8 && bz <= -8 ? (Object.assign(out, { x: bx, y: by, z: -8, nx: 0, ny: 0, nz: 1 }), 'face') : null),
    });
    g.throw(lob());
    const e = fly(g, GRENADES.fuse + 0.1, 1 / 60).find((q) => q.type === 'burst')!;
    expect(e.g.z).toBeGreaterThan(-8);
  });

  it('smoke hides what is behind it for a while, and only that', () => {
    const g = new Grenades(flat);
    g.throw(lob({ smoke: true, fuse: 0.1, x: 0, y: 5.05, z: 0, vx: 0, vy: 0, vz: 0 }));
    fly(g, 0.2, 1 / 60);
    const through = () => g.veiled(-40, 6.6, 0, 40, 6.6, 0);
    expect(through()).toBe(false);
    fly(g, GRENADES.cloud.grow, 1 / 30);
    expect(through()).toBe(true);
    expect(g.veiled(-40, 6.6, 20, 40, 6.6, 20)).toBe(false);
    expect(g.veiled(-40, 40, 0, 40, 40, 0)).toBe(false);
    fly(g, GRENADES.cloud.life, 1 / 30);
    expect(through()).toBe(false);
    expect(g.clouds).toHaveLength(0);
  });

  it('are counted, take a moment to throw, and are restocked', () => {
    const h = new Hands([ARMS.carbine], [2, 1]);
    h.update(5);
    expect(h.toss(false, 0.7)).toBe(true);
    expect(h.toss(false, 0.7)).toBe(false);
    h.update(1);
    expect(h.toss(false, 0.7)).toBe(true);
    h.update(1);
    expect(h.toss(false, 0.7)).toBe(false);
    expect(h.toss(true, 0.7)).toBe(true);
    expect(h.full).toBe(false);
    for (let i = 0; i < 40; i++) h.restock(0.1);
    expect(h.bag).toEqual([2, 1]);
    expect(h.full).toBe(true);
  });

  it('travel as events that are checked on arrival', () => {
    const e = { k: 'gr', x: 1, y: 2, z: 3, vx: 1, vy: 2, vz: 3, t: 3.4, s: 1 };
    expect(isEvent({ t: 'ev', e })).toBe(true);
    for (const bad of [{ s: 2 }, { t: 1e9 }, { t: NaN }, { x: 'a' }, { vy: Infinity }]) expect(isEvent({ t: 'ev', e: { ...e, ...bad } })).toBe(false);
  });
});

describe('classes', () => {
  it('each has its own guns, grenades and a number on the wire', () => {
    const kits = new Set<string>();
    for (const id of SOLDIER_ORDER) {
      expect(VEHICLES[id]).toBe(SOLDIERS[id]);
      expect(VEHICLE_CODES).toContain(id);
      const l = LOADOUTS[id];
      expect(isTube(l.arms![0].look), id).toBe(false);
      expect(l.arms!.length).toBeLessThanOrEqual(3);
      expect(l.grenades![0] + l.grenades![1]).toBeGreaterThan(0);
      kits.add(l.arms!.map((a) => a.id).join());
    }
    expect(kits.size).toBe(SOLDIER_ORDER.length);
    expect(SOLDIERS.gunner.move.sprint).toBeLessThan(SOLDIERS.medic.move.sprint);
  });
});

const body = (o: Record<string, unknown> = {}) => {
  const b = { health: 0.4, destroyed: false, pos: { x: 0, y: 1, z: 0 }, vel: { len: () => 0 }, repair(a: number) { this.health += a; }, ...o };
  return b as unknown as Body & { health: number };
};
const mate = (o: Partial<Helper> = {}): Helper => ({ name: 'Sam', vehicle: 'medic', team: 0, destroyed: false, x: 3, y: 1, z: 0, ...o });
const scene = (o: Partial<AidScene> = {}): AidScene => ({ me: body(), spec: SOLDIERS.rifleman, team: 0, riding: false, mates: [mate()], squads: [], revive: null, parked: [], ...o });
const work = (s: AidScene, seconds: number): Aid => {
  const a = new Aid();
  for (let t = 0; t < seconds; t += 0.05) a.update(0.05, s);
  return a;
};

describe('medics and engineers', () => {
  it('a medic of one’s own side close by heals, once the shooting has stopped', () => {
    const s = scene();
    work(s, AID.calm - 0.5);
    const a = work(s, AID.calm + 20);
    expect(s.me.health).toBeCloseTo(1, 3);
    expect(a.text).toBeNull();
    for (const [why, m] of Object.entries({ enemy: mate({ team: 1 }), far: mate({ x: 30 }), dead: mate({ destroyed: true }), rifleman: mate({ vehicle: 'rifleman' }), engineer: mate({ vehicle: 'engineer' }) })) {
      const q = scene({ mates: [m] });
      work(q, 20);
      expect(q.me.health, why).toBe(0.4);
    }
  });

  it('an engineer mends a vehicle that stands still, and only a vehicle', () => {
    const s = scene({ spec: VEHICLES.tank ?? VEHICLES.humvee, mates: [mate({ vehicle: 'engineer' })] });
    const a = new Aid();
    for (let t = 0; t < AID.calm + 2; t += 0.05) a.update(0.05, s);
    expect(s.me.health).toBeGreaterThan(0.45);
    expect(a.text).toMatch(/Sam is repairing/);
    const moving = scene({ spec: VEHICLES.humvee, me: body({ vel: { len: () => 9 } }), mates: [mate({ vehicle: 'engineer' })] });
    work(moving, 10);
    expect(moving.me.health).toBe(0.4);
  });

  it('alone, an engineer mends the vehicle left standing, and a medic gets soldiers up', () => {
    const car = body({ pos: { x: 4, y: 1, z: 0 } }), e = scene({ me: body({ health: 1 }), spec: SOLDIERS.engineer, mates: null, parked: [{ data: VEHICLES.humvee, sim: { body: car } }] });
    expect(work(e, 3).text).toMatch(/Repairing/);
    expect(car.health).toBeGreaterThan(0.5);
    let up = 0;
    const q = { team: 0, x: 2, y: 0, z: 0, alive: 0b0011, inside: 0, stranded: false, ride: null, soldiers: Array(8).fill({}) } as unknown as Squad;
    work(scene({ me: body({ health: 1 }), spec: SOLDIERS.medic, mates: null, squads: [q], revive: () => ++up > 0 }), AID.revive * 2 + 1);
    expect(up).toBe(2);
  });
});
