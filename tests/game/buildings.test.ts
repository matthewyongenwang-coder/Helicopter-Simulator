import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BuildingDamage, buildingId } from '../../src/game/buildings';
import { ColliderSet, newSolidHit } from '../../src/game/colliders';
import { isEvent, packDamage, STRIKE_STRIDE, type DamageRecord } from '../../src/net/protocol';
import { BuildingView } from '../../src/render/buildingView';

/** One 20 × 20 × 30 m building at (100, 100). */
function setup() {
  const c = new ColliderSet();
  const data = new Float32Array([100, 15, 100, 10, 15, 10, 1, 0, 0]);
  c.add('0,0', 0, 0, data);
  return { c, b: new BuildingDamage(c), data };
}

describe('buildings', () => {
  it('a round stops on the wall and leaves a hole', () => {
    const { c, b } = setup();
    const h = newSolidHit();
    expect(c.segment(100, 10, 60, 100, 10, 140, h)).toBe(true);
    expect(h.z).toBeCloseTo(90, 3);
    expect(h.nz).toBe(-1);
    b.shot(h, 20);
    expect(b.takeEvents()[0].type).toBe('damaged');
  });

  it('enough blasts bring it down to rubble, and its collider drops', () => {
    const { c, b, data } = setup();
    for (let i = 0; i < 20; i++) b.blast(100, 10, 88, 1500, 12);
    expect(b.takeEvents().some((e) => e.type === 'collapsed')).toBe(true);
    expect(data[1] + data[4]).toBeLessThan(8);
    expect(c.topAt(100, 100, 1000)).toBeLessThan(8);
  });

  it('loses its top floors before it falls, and what is left still stands', () => {
    const { c, b } = setup();
    let sheared = 0;
    for (let i = 0; i < 60 && !sheared; i++) {
      b.blast(100, 10, 88, 260, 12);
      const ev = b.takeEvents();
      expect(ev.some((e) => e.type === 'collapsed')).toBe(false);
      sheared = ev.filter((e) => e.type === 'sheared').length;
    }
    expect(sheared).toBe(1);
    const top = c.topAt(100, 100, 1000);
    expect(top).toBeLessThan(25);
    expect(top).toBeGreaterThan(12);
  });

  it('falls at once when another player brings it down, untouched here and already loaded', () => {
    const { c, b } = setup();
    b.collapse(buildingId('0,0', 100, 100));
    const ev = b.takeEvents();
    expect(ev.some((e) => e.type === 'collapsed' && e.remote)).toBe(true);
    expect(c.topAt(100, 100, 1000)).toBeLessThan(8);
  });

  it('takes its rooftop helipad down with it', () => {
    const c = new ColliderSet();
    // The building, and a pad on its roof at 30 m.
    const data = new Float32Array([100, 15, 100, 10, 15, 10, 1, 0, 0, 100, 29.85, 100, 8, 0.15, 8, 1, 0, 2]);
    c.add('0,0', 0, 0, data);
    const b = new BuildingDamage(c);
    for (let i = 0; i < 20; i++) b.blast(100, 10, 88, 1500, 12);
    expect(data[10] + data[13]).toBeLessThan(0);
  });

  it('stays down when its cell streams back in', () => {
    const { b } = setup();
    for (let i = 0; i < 20; i++) b.blast(100, 10, 88, 1500, 12);
    const fresh = new Float32Array([100, 15, 100, 10, 15, 10, 1, 0, 0]);
    b.restore('0,0', fresh, 0, 0);
    expect(fresh[1] + fresh[4]).toBeLessThan(8);
  });
});

describe('building damage shared between players', () => {
  /** What one game sends, as another gets it. */
  const wire = (r: DamageRecord[], quiet = false) => packDamage(r, quiet).map((e) => {
    const m = JSON.parse(JSON.stringify({ t: 'ev', e }));
    expect(isEvent(m)).toBe(true);
    return m.e as { d: DamageRecord[]; q?: boolean };
  });
  const give = (to: BuildingDamage, r: DamageRecord[], quiet = false) => {
    for (const e of wire(r, quiet)) for (const d of e.d) to.takeRecord(d, e.q === true);
  };
  const game = () => {
    const g = setup();
    g.b.share = true;
    return g;
  };
  const id = buildingId('0,0', 100, 100);
  const one = (g: { b: BuildingDamage }) => g.b.buildings.get(id)!;

  it('puts the same hole in the same place in the other game', () => {
    const p = game(), q = game();
    p.b.blast(100, 10, 88, 300, 12);
    const mine = p.b.takeEvents().find((e) => e.type === 'damaged')!;
    give(q.b, p.b.takeShared());
    const theirs = q.b.takeEvents().find((e) => e.type === 'damaged')!;
    if (mine.type !== 'damaged' || theirs.type !== 'damaged') throw new Error('no hole');
    for (const k of ['x', 'y', 'z', 'nx', 'ny', 'nz'] as const) expect(theirs[k], k).toBeCloseTo(mine[k], 1);
    expect(theirs.blast).toBe(true);
    expect(theirs.quiet).toBe(false);
    expect(one(q).hp).toBe(one(p).hp);
  });

  it('two players shooting the same building end with the same one, whatever order the news comes in', () => {
    const p = game(), q = game(), h = newSolidHit();
    p.c.segment(100, 10, 60, 100, 10, 140, h);
    const fromP: DamageRecord[][] = [], fromQ: DamageRecord[][] = [];
    for (let i = 0; i < 8; i++) {
      p.b.shot(h, 23.37);
      p.b.blast(100, 12, 88, 120, 12);
      q.b.blast(88, 20, 100, 110, 12);
      fromP.push(p.b.takeShared());
      fromQ.push(q.b.takeShared());
    }
    for (const r of fromP.reverse()) give(q.b, r);
    for (const r of fromQ) give(p.b, r);
    expect(one(p).hp).toBe(one(q).hp);
    expect(one(p).cut).toBeDefined();
    expect(one(p).cut).toBe(one(q).cut);
    expect(p.c.topAt(100, 100, 1000)).toBeCloseTo(q.c.topAt(100, 100, 1000), 4);
  });

  it('news that comes twice changes nothing', () => {
    const p = game(), q = game();
    p.b.blast(100, 10, 88, 300, 12);
    const r = p.b.takeShared();
    give(q.b, r);
    q.b.takeEvents();
    const hp = one(q).hp;
    give(q.b, r);
    give(q.b, p.b.allShared(), true);
    expect(q.b.takeEvents()).toEqual([]);
    expect(one(q).hp).toBe(hp);
  });

  it('a player who joins late finds the holes and the missing floors, without the show', () => {
    const p = game(), q = game(), late = game();
    for (let i = 0; i < 40 && one(p)?.cut === undefined; i++) p.b.blast(100, 6, 88, 200, 12);
    give(q.b, p.b.takeShared());
    // Told by the other player, not the one who did it.
    give(late.b, q.b.allShared(), true);
    const ev = late.b.takeEvents();
    expect(ev.filter((e) => e.type === 'damaged').length).toBeGreaterThan(3);
    expect(ev.filter((e) => e.type === 'sheared').length).toBe(1);
    expect(ev.every((e) => e.quiet)).toBe(true);
    expect(late.c.topAt(100, 100, 1000)).toBeCloseTo(p.c.topAt(100, 100, 1000), 4);
  });

  it('damage to a building not loaded yet waits for it', () => {
    const p = game();
    while (one(p)?.cut === undefined) p.b.blast(100, 6, 88, 200, 12);
    const c = new ColliderSet(), far = new BuildingDamage(c);
    give(far, p.b.takeShared());
    expect(far.takeEvents()).toEqual([]);
    const data = new Float32Array([100, 15, 100, 10, 15, 10, 1, 0, 0]);
    far.restore('0,0', data, 0, 0);
    c.add('0,0', 0, 0, data);
    const ev = far.takeEvents();
    expect(ev.some((e) => e.type === 'damaged' && e.quiet)).toBe(true);
    expect(ev.some((e) => e.type === 'sheared' && e.quiet)).toBe(true);
    expect(c.topAt(100, 100, 1000)).toBeCloseTo(p.c.topAt(100, 100, 1000), 4);
  });

  it('damage from two players that only together is enough brings it down for both', () => {
    const p = game(), q = game();
    while ((one(p)?.hp ?? 1e9) > one(p)?.maxHp * 0.45 || !one(p)) p.b.blast(100, 10, 88, 200, 12);
    while ((one(q)?.hp ?? 1e9) > one(q)?.maxHp * 0.45 || !one(q)) q.b.blast(100, 10, 88, 200, 12);
    const a = p.b.takeShared(), b = q.b.takeShared();
    give(p.b, b);
    give(q.b, a);
    expect([one(p).down, one(q).down]).toEqual([true, true]);
    expect(p.b.allShared()).toEqual([]);
  });

  it('is as strong whichever part of it is hit first', () => {
    // A body with a narrower crown on top.
    const boxes = [100, 10, 100, 10, 10, 10, 1, 0, 0, 100, 25, 100, 5, 5, 5, 1, 0, 0];
    const hp = [5, 25].map((y) => {
      const c = new ColliderSet(), b = new BuildingDamage(c), h = newSolidHit();
      c.add('0,0', 0, 0, new Float32Array(boxes));
      expect(c.segment(100, y, 60, 100, y, 140, h)).toBe(true);
      b.shot(h, 10);
      return b.buildings.get(id)!.maxHp;
    });
    expect(hp[0]).toBe(hp[1]);
  });

  it('a long burst fits the relay: events stay short, and holes are kept to a limit', () => {
    const p = game(), h = newSolidHit();
    p.c.segment(100, 10, 60, 100, 10, 140, h);
    for (let i = 0; i < 400; i++) p.b.shot({ ...h, x: h.x + (i % 80) * 0.1 }, 0.9);
    for (let i = 0; i < 60; i++) p.b.blast(100 + (i % 9), 10, 88, 6, 12);
    const all = packDamage(p.b.takeShared());
    for (const e of all) expect(JSON.stringify({ t: 'ev', e }).length).toBeLessThan(2048);
    const holes = all.flatMap((e) => e.d!).reduce((n, r) => n + r.h.length / STRIKE_STRIDE, 0);
    expect(holes).toBeGreaterThan(40);
    expect(holes).toBeLessThanOrEqual(70);
  });

  it('turns down nonsense', () => {
    const ok = { i: id, s: 'abc', t: 10, h: [1, 0, 0, 0, 0, 5] };
    const ev = (d: unknown) => ({ t: 'ev', e: { k: 'bld', id: 'D:', d } });
    expect(isEvent(ev([ok]))).toBe(true);
    for (const bad of [{ ...ok, t: -1 }, { ...ok, t: 1e9 }, { ...ok, t: NaN }, { ...ok, i: '' }, { ...ok, s: 'x'.repeat(40) }, { ...ok, h: [1, 2] }, { ...ok, h: [1, 0, 0.5, 0, 0, 5] }, { ...ok, h: null }, null]) {
      expect(isEvent(ev([bad])), JSON.stringify(bad)).toBe(false);
    }
    expect(isEvent(ev(Array(100).fill(ok)))).toBe(false);
    // A place off the building is brought back to it.
    const q = game();
    q.b.takeRecord({ ...ok, h: [1, 8, 9e6, 9e6, -9e6, 50] }, false);
    const e = q.b.takeEvents()[0];
    if (e.type !== 'damaged') throw new Error('no hole');
    expect([e.x, e.y, e.z]).toEqual([110, 30, 90]);
  });
});

describe('the holes drawn, whatever order the damage arrives in', () => {
  /** Stands in for the effects round a hole: whatever is asked of it does nothing. */
  const nothing = (): never => new Proxy(() => {}, { get: () => nothing(), apply: () => nothing() }) as never;
  beforeAll(() => {
    const g = {
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      createRadialGradient: () => ({ addColorStop() {} }),
      putImageData() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => g }) });
  });
  afterAll(() => { vi.unstubAllGlobals(); });

  const id = buildingId('0,0', 100, 100);
  /** A player's game with the view that draws its buildings. */
  function player() {
    const { c, b } = setup();
    b.share = true;
    const engine = { timeUniform: { value: 0 }, hdrGain: { value: 1 }, origin: { x: 0, z: 0 }, scene: new THREE.Scene(), onRebase() {} };
    const view = new BuildingView(engine as never, nothing(), nothing(), nothing());
    const draw = () => view.update(0, b.takeEvents());
    return {
      c, b, draw,
      /** Do some damage here, draw it, and return what the others are sent. */
      act(f: () => void) { f(); draw(); return b.takeShared(); },
      hear(r: DamageRecord[], quiet = false) {
        for (const e of packDamage(r, quiet)) for (const d of e.d!) b.takeRecord(d, quiet);
        draw();
      },
      get building() { return b.buildings.get(id)!; },
      drawn() {
        const v = view as unknown as { breaches: { list: { x: number; y: number; z: number; size: number; room: number[] }[] }; holeList: { x: number; y: number; z: number }[] };
        const at = (h: { x: number; y: number; z: number }) => [h.x, h.y, h.z].map((n) => n.toFixed(2)).join();
        return {
          cut: b.buildings.get(id)?.cut,
          breaches: v.breaches.list.map((h) => `${at(h)} ${h.size.toFixed(3)} in ${h.room.map((n) => n.toFixed(2))}`),
          pocks: v.holeList.map(at).sort(),
        };
      },
    };
  }

  it('blasts by two players close together open the same holes for both', () => {
    let seed = 1;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let run = 0; run < 30; run++) {
      const p = player(), q = player(), late = player();
      const fromP: DamageRecord[][] = [], fromQ: DamageRecord[][] = [];
      for (let i = 0; i < 5; i++) {
        fromP.push(p.act(() => p.b.blast(100, 7 + 3 * rnd(), 89.5, 120, 12)));
        fromQ.push(q.act(() => q.b.blast(100, 7 + 3 * rnd(), 89.5, 120, 12)));
      }
      for (const r of fromP) q.hear(r);
      for (const r of fromQ) p.hear(r);
      late.hear(q.b.allShared(), true);
      expect(p.drawn().cut).toBeDefined();
      expect(p.drawn().breaches.length).toBeGreaterThan(0);
      expect(q.drawn(), `run ${run}`).toEqual(p.drawn());
      expect(late.drawn(), `late, run ${run}`).toEqual(p.drawn());
    }
  });

  it('a hole both have seen stays where it is when the other player widens it', () => {
    // Whichever of the two names their games made up sorts first.
    for (const names of [['aaaaaa', 'zzzzzz'], ['zzzzzz', 'aaaaaa']]) {
      const p = player(), q = player();
      [p, q].forEach((g, i) => Object.assign(g.b, { me: names[i] }));
      const h = newSolidHit();
      p.c.segment(106, 5, 60, 106, 5, 140, h);
      q.hear(p.act(() => { for (let i = 0; i < 6; i++) p.b.shot(h, 10); p.b.blast(100, 7, 89.5, 120, 12); }));
      const place = (g: typeof p) => g.drawn().breaches.map((s) => s.split(' ')[0]);
      const first = place(p);
      expect(first.length).toBe(1);
      p.hear(q.act(() => q.b.blast(100, 8, 89.5, 120, 12)));
      expect(place(p)).toEqual(first);
      expect(q.drawn()).toEqual(p.drawn());
    }
  });

  it('a wild number from the network does not spoil the ones given out here', () => {
    const p = player(), q = player();
    p.b.takeRecord({ i: id, s: 'abc', t: 10, h: [9999999, 8, 0, 700, -1000, 100] }, false);
    q.hear(p.act(() => { for (let i = 0; i < 3; i++) p.b.blast(100, 7, 89.5, 60, 12); }));
    const sent = packDamage(p.b.allShared());
    for (const e of sent) expect(isEvent({ t: 'ev', e })).toBe(true);
    expect(q.drawn().breaches.length).toBe(1);
  });

  it('a hole near the line the top floors tore off along is there for both or for neither', () => {
    const cut = (() => { const g = player(); while (g.building?.cut === undefined) g.act(() => g.b.blast(100, 5, 89.5, 200, 12)); return g.building.cut!; })();
    for (const off of [-3, -0.99, -0.6, -0.3, -0.01, 0.03, 0.3, 3]) {
      const p = player(), q = player();
      // One player's hole by the line, and the other's blasts that take the top off.
      const hole = p.act(() => {
        p.b.blast(94, cut + off, 89.5, 60, 12);
        const h = newSolidHit();
        p.c.segment(106, cut + off, 60, 106, cut + off, 140, h);
        p.b.shot(h, 10);
      });
      const top: DamageRecord[][] = [];
      while (q.building?.cut === undefined) top.push(q.act(() => q.b.blast(100, 5, 89.5, 200, 12)));
      q.hear(hole);
      for (const r of top) p.hear(r);
      expect(p.drawn().cut).toBe(cut);
      expect(q.drawn(), `${off} m from the line`).toEqual(p.drawn());
      expect(p.drawn().pocks.length, `${off} m from the line`).toBe(off < 0 ? 1 : 0);
    }
  });

  it('strikes on the new roof, and just under it, show for everyone', () => {
    const p = player(), q = player(), late = player();
    while (p.building?.cut === undefined) q.hear(p.act(() => p.b.blast(100, 5, 89.5, 200, 12)));
    const h = newSolidHit();
    expect(p.c.segment(100, 60, 100, 100, 1, 100, h)).toBe(true);
    q.hear(p.act(() => { p.b.shot(h, 10); p.b.blast(94, 29, 89.5, 260, 18); }));
    late.hear(p.b.allShared(), true);
    expect(p.drawn().pocks.length).toBe(1);
    expect(p.drawn().breaches.length).toBe(2);
    expect(q.drawn()).toEqual(p.drawn());
    expect(late.drawn()).toEqual(p.drawn());
  });
});
