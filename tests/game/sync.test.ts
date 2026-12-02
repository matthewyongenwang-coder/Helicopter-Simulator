import { describe, expect, it } from 'vitest';
import { chasesPlayer, Combat, type PilotTarget, type PlayerState } from '../../src/game/combat';
import { WeatherSystem } from '../../src/game/weather';
import { isEvent } from '../../src/net/protocol';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';

const world = new World(424242);

describe('shared weather and time', () => {
  it('a follower given the room snapshot shows the same sky and keeps step', () => {
    const host = new WeatherSystem(7, 'auto', 21.5);
    const guest = new WeatherSystem(7, 'clear', 9);
    for (let i = 0; i < 600; i++) host.update(0.5, world, 0, 0, 100);
    guest.follower = true;
    expect(guest.apply(host.snapshot())).toBe(true);
    expect(guest.hour).toBeCloseTo(host.hour, 6);
    expect(guest.target).toBe(host.target);
    expect(guest.cur.cover).toBeCloseTo(host.cur.cover, 6);
    expect(guest.cur.precip).toBeCloseTo(host.cur.precip, 6);
    for (let i = 0; i < 20; i++) {
      host.update(0.1, world, 0, 0, 100);
      guest.update(0.1, world, 0, 0, 100);
    }
    expect(guest.hour).toBeCloseTo(host.hour, 4);
    expect(guest.cur.haze).toBeCloseTo(host.cur.haze, 3);
  });

  it('a follower never picks the next weather itself', () => {
    const w = new WeatherSystem(3, 'auto', 10);
    w.follower = true;
    const start = w.target;
    for (let i = 0; i < 2000; i++) w.update(0.5, world, 0, 0, 100);
    expect(w.target).toBe(start);
  });

  it('rejects a snapshot naming weather it does not know', () => {
    const w = new WeatherSystem(3, 'auto', 10);
    const s = w.snapshot();
    expect(w.apply({ ...s, target: 'toString' })).toBe(false);
    expect(w.apply({ ...s, from: [1, 2] })).toBe(false);
  });

  it('catches the clock up over a hidden tab', () => {
    const a = new WeatherSystem(5, 'auto', 12), b = new WeatherSystem(5, 'auto', 12);
    b.follower = a.follower = true;
    for (let i = 0; i < 1200; i++) a.update(0.1, world, 0, 0, 100);
    b.skip(120);
    expect(b.hour).toBeCloseTo(a.hour, 2);
  });

  it('a change made by hand bumps the revision', () => {
    const w = new WeatherSystem(1, 'auto', 10);
    const r = w.revision;
    w.setMode('storm');
    w.setHour(22);
    expect(w.revision).toBe(r + 2);
    expect(w.hour).toBe(22);
  });
});

describe('sync messages', () => {
  it('accepts weather, rounds and missile tracks, and rejects malformed ones', () => {
    const wx = { k: 'wx', h: 21, m: 'auto', tg: 'rain', pv: 'fair', b: 0.4, hd: 80, t: 300, wd: 1.2, ws: 6, fr: Array(11).fill(0.5), to: Array(11).fill(0.5) };
    expect(isEvent({ t: 'ev', e: wx })).toBe(true);
    expect(isEvent({ t: 'ev', e: { ...wx, set: true } })).toBe(true);
    expect(isEvent({ t: 'ev', e: { ...wx, h: 30 } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { ...wx, fr: [1, 2, 3] } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { ...wx, tg: 'x'.repeat(40) } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'shot', b: [1, 2, 3, 4, 5, 6, 0.05, 1] } })).toBe(true);
    expect(isEvent({ t: 'ev', e: { k: 'shot', b: [1, 2, 3] } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'shot', b: [] } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'shot', b: Array(8 * 17).fill(1) } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'msl', m: [] } })).toBe(true);
    expect(isEvent({ t: 'ev', e: { k: 'msl', m: [1, 0, 0, 0, 0, 0, -1, 300, 1.2, 4] } })).toBe(true);
    expect(isEvent({ t: 'ev', e: { k: 'msl', m: [1, 0, 0, 0, 0, 0, -1, 300, 1.2, NaN] } })).toBe(false);
  });
});

describe("other pilots' fire", () => {
  const setup = () => {
    let hits = 0;
    const combat = new Combat(world, { hit: () => hits++ }, rng(1));
    combat.home = { x: 1e6, z: 1e6 };
    combat.arm('attack');
    const p: PlayerState = { x: 0, y: 600, z: 0, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, radius: 3, agl: 600, alive: true, fragility: 1 };
    const input = { gun: false, missile: false, flares: false, ray: { ox: 0, oy: 600, oz: 0, dx: 0, dy: 0, dz: -1 } };
    return { combat, p, input, hits: () => hits };
  };

  it('a missile locked on this aircraft is marked incoming and does no damage here', () => {
    const { combat, p, input, hits } = setup();
    expect(combat.trackRemoteMissile(2, 7, 0, 600, -900, 0, 0, 1, 400, 1, true)).toBe(true);
    expect(combat.trackRemoteMissile(2, 7, 0, 600, -860, 0, 0, 1, 400, 1.1, true)).toBe(false);
    expect(combat.missiles.filter(chasesPlayer).length).toBe(1);
    combat.update(1 / 60, p, input, true);
    expect(combat.incoming).toBe(1);
    // It flies on between reports, along its heading.
    for (let i = 0; i < 6; i++) combat.update(1 / 60, p, input, true);
    expect(combat.missiles[0].z).toBeGreaterThan(-860);
    // Ended by its pilot's next report, or by its blast.
    combat.endRemoteMissiles(2, new Set());
    combat.update(1 / 60, p, input, true);
    expect(combat.missiles.length).toBe(0);
    combat.trackRemoteMissile(2, 8, 0, 600, -100, 0, 0, 1, 400, 2, false);
    expect(combat.missiles.filter(chasesPlayer).length).toBe(0);
    combat.remoteBlast(2, 0, 600, -95);
    combat.update(1 / 60, p, input, true);
    expect(combat.missiles.length).toBe(0);
    expect(hits()).toBe(0);
  });

  it('a lost track times out', () => {
    const { combat, p, input } = setup();
    combat.trackRemoteMissile(2, 1, 0, 600, -900, 0, 0, 1, 400, 1, true);
    for (let i = 0; i < 60; i++) combat.update(1 / 60, p, input, true);
    expect(combat.missiles.length).toBe(0);
  });

  it('rounds appear after their delay, fly, and hurt nobody here', () => {
    const { combat, p, input, hits } = setup();
    const tgt: PilotTarget = { id: 3, x: 0, y: 600, z: -200, vx: 0, vy: 0, vz: 0, radius: 3, alive: true };
    combat.pilots = [tgt];
    combat.addRemoteRound(2, 0, 600, -50, 0, 0, 300, true, 0.1, 0);
    combat.update(0.05, p, input, true);
    expect(combat.bullets.length).toBe(0);
    combat.update(0.06, p, input, true);
    expect(combat.bullets.filter((b) => b.remote).length).toBe(1);
    const ev = combat.takeEvents();
    expect(ev.some((e) => e.type === 'enemyFire')).toBe(true);
    // Straight through this aircraft: stopped, with sparks, no damage.
    for (let i = 0; i < 10; i++) combat.update(0.02, p, input, true);
    expect(combat.bullets.length).toBe(0);
    expect(combat.takeEvents().some((e) => e.type === 'impact' && e.hit)).toBe(true);
    expect(hits()).toBe(0);
    expect(combat.pvpHits.length).toBe(0);
  });

  it('notes this aircraft’s own rounds and numbers its missiles when online', () => {
    const { combat, p, input } = setup();
    combat.recordShots = true;
    for (let i = 0; i < 30; i++) combat.update(1 / 60, p, { ...input, gun: true }, true);
    expect(combat.firedRounds.length).toBeGreaterThan(0);
    expect(combat.firedRounds.length % 8).toBe(0);
  });
});
