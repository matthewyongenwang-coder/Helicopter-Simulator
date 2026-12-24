import { describe, expect, it } from 'vitest';
import { PoseBuffer } from '../../src/net/interp';
import { VEHICLES } from '../../src/data/vehicles';
import { BIN_POSES, burstDistance, CHAT_BURST, CHAT_MAX, CHAT_REFILL, ChatAllowance, cleanChat, cleanName, cleanRoom, decodePoses, encodePose, encodePoseBytes, Flag, INTERP_DELAY, isEvent, isPose, MAX_MESSAGE, MAX_SQUADS, POSE_BYTES, POSE_ENTRY, VEHICLE_CODES } from '../../src/net/protocol';
import { packMan, unpackMan } from '../../src/game/multiplayer';
import { VEHICLE_ORDER } from '../../src/data/vehicles';

const pose = (x: number, vx = 0, a = 'medium') => encodePose(a, x, 100, 0, 0, 0, 0, 1, vx, 0, 0, 1, 24);

describe('pose buffer', () => {
  it('blends between the updates either side of the draw time', () => {
    const b = new PoseBuffer(), out: number[] = [];
    b.push(0, pose(0, 10));
    b.push(0.1, pose(1, 10));
    b.sample(0.05, out);
    expect(out[0]).toBeCloseTo(0.5, 3);
    expect(out[1]).toBe(100);
  });

  it('follows the velocities: a cubic through both updates', () => {
    const b = new PoseBuffer(), out: number[] = [];
    // Accelerating from rest to 20 m/s over 0.1 s covers 1 m: the curve sits below the straight line early on.
    b.push(0, pose(0, 0));
    b.push(0.1, pose(1, 20));
    b.sample(0.025, out);
    expect(out[0]).toBeLessThan(0.25);
    expect(out[0]).toBeGreaterThan(0);
  });

  it('coasts briefly past the newest update, then holds', () => {
    const b = new PoseBuffer(), out: number[] = [];
    b.push(0, pose(0, 10));
    b.sample(0.1, out);
    expect(out[0]).toBeCloseTo(1, 3);
    b.sample(5, out);
    expect(out[0]).toBeCloseTo(3, 3);
  });

  it('snaps on a respawn instead of sweeping across the map', () => {
    const b = new PoseBuffer(), out: number[] = [];
    b.push(0, pose(0));
    b.push(0.1, pose(5000));
    expect(b.size).toBe(1);
    b.sample(0.05, out);
    expect(out[0]).toBe(5000);
  });

  it('starts over when the pilot changes aircraft', () => {
    const b = new PoseBuffer();
    b.push(0, pose(0));
    b.push(0.1, pose(0, 0, 'scout'));
    expect(b.size).toBe(1);
    expect(b.latest?.a).toBe('scout');
  });

  it('keeps rotations unit length and takes the short way round', () => {
    const b = new PoseBuffer(), out: number[] = [];
    b.push(0, encodePose('medium', 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0));
    // The same rotation written with the opposite sign: no spin on the way.
    b.push(0.1, encodePose('medium', 0, 0, 0, 0, 0, 0, -1, 0, 0, 0, 1, 0));
    b.sample(0.05, out);
    expect(Math.hypot(out[3], out[4], out[5], out[6])).toBeCloseTo(1, 6);
    expect(Math.abs(out[6])).toBeCloseTo(1, 6);
  });

  it('gives distinct times to two updates in the same frame', () => {
    const b = new PoseBuffer(), out: number[] = [];
    b.push(1, pose(0, 10));
    b.push(1, pose(1, 10));
    expect(b.size).toBe(2);
    expect(Number.isFinite(b.sample(1.0005, out)?.t)).toBe(true);
    expect(out.every(Number.isFinite)).toBe(true);
  });
});

describe('messages', () => {
  it('accepts a real pose and rejects malformed ones', () => {
    expect(isPose(pose(1))).toBe(true);
    expect(isPose({ ...pose(1), s: [1, 2, 3] })).toBe(false);
    expect(isPose({ ...pose(1), s: [NaN, 0, 0, 0, 0, 0, 1, 0, 0, 0] })).toBe(false);
    expect(isPose({ ...pose(1), a: 'x'.repeat(100) })).toBe(false);
    expect(isPose(null)).toBe(false);
    expect(isPose('p')).toBe(false);
  });

  it('accepts known events only', () => {
    expect(isEvent({ t: 'ev', e: { k: 'part', id: '3:-4', i: 2 } })).toBe(true);
    expect(isEvent({ t: 'ev', e: { k: 'part', id: '3:-4', i: -1 } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'part', id: '3:-4', i: 1.5 } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'boom', x: 0, y: 0, z: 0, s: Infinity } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'nuke' } })).toBe(false);
    expect(isEvent({ t: 'ev' })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'hit', to: 3, a: 0.25, c: 0.03, m: false } })).toBe(true);
    expect(isEvent({ t: 'ev', e: { k: 'hit', to: 3, a: 5, c: 0, m: false } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'hit', to: 3, a: -0.1, c: 0, m: false } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'hit', to: 0, a: 0.1, c: 0, m: false } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'hit', to: 3, a: 0.1, c: 0, m: 'yes' } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'kill', by: 2 } })).toBe(true);
    expect(isEvent({ t: 'ev', e: { k: 'kill', by: 'x' } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'launch', x: 0, y: 0, z: 0, at: 4 } })).toBe(true);
    expect(isEvent({ t: 'ev', e: { k: 'launch', x: 0, y: 0, z: 0, at: -1 } })).toBe(false);
  });

  it('accepts squads, what pilots do with them and hits on them, and nothing malformed', () => {
    const ev = (e: object) => isEvent({ t: 'ev', e });
    const one = [1, 0, 1, -2860.5, 210, 1.57, 63, 0];
    expect(ev({ k: 'sq', s: one })).toBe(true);
    expect(ev({ k: 'sq', s: new Array(8).fill(one).flat() })).toBe(true);
    expect(JSON.stringify({ t: 'ev', e: { k: 'sq', s: new Array(MAX_SQUADS).fill(one).flat() } }).length).toBeLessThan(MAX_MESSAGE);
    for (const s of [[], one.slice(1), new Array(MAX_SQUADS + 1).fill(one).flat(), [...one.slice(0, 7), null], 'x']) expect(ev({ k: 'sq', s })).toBe(false);
    const ask = { k: 'sqb', s: 3, a: 2, m: 63, x: 1, z: 2, h: 0.5 };
    expect(ev(ask)).toBe(true);
    for (const bad of [{ s: 0 }, { s: 99 }, { s: 1.5 }, { a: 4 }, { a: -1 }, { m: 256 }, { m: -1 }, { x: null }, { h: 'n' }]) expect(ev({ ...ask, ...bad })).toBe(false);
    expect(ev({ k: 'sqh', s: 3, m: 5 })).toBe(true);
    for (const bad of [{ s: 3, m: 0 }, { s: 3 }, { m: 5 }, { s: 3, m: 1000 }]) expect(ev({ k: 'sqh', ...bad })).toBe(false);
  });

  it('cleans callsigns and room codes', () => {
    expect(cleanName('<img src=x onerror=alert(1)>')).toBe('img srcx onerror');
    expect(cleanName('   ')).toBe('Pilot');
    expect(cleanName(42)).toBe('Pilot');
    expect(cleanName('Émilie_2')).toBe('Émilie_2');
    expect(cleanRoom('k7m2-qx9/../x')).toBe('K7M2-QX9X');
  });

  it('packs a pose small', () => {
    const p = encodePose('medium', 12345.678912, 345.6789, -9876.54321, 0.123456, 0.2, 0.3, 0.9, 12.3456, -1.2, 0.5, 0.98765, 24);
    expect(p.s[0]).toBe(12345.68);
    expect(p.s[3]).toBe(0.1235);
    expect(JSON.stringify(p).length).toBeLessThan(160);
  });
});

/** What the relay sends on for poses held `held` ms: its list, from one player each. */
function relayed(poses: ArrayBuffer[], held = 0): ArrayBuffer {
  const out = new Uint8Array(1 + poses.length * POSE_ENTRY);
  out[0] = BIN_POSES;
  poses.forEach((p, i) => {
    const o = 1 + i * POSE_ENTRY;
    out[o] = i + 1;
    out[o + 2] = held / 2;
    out.set(new Uint8Array(p, 1), o + 3);
  });
  return out.buffer;
}

describe('binary poses', () => {
  it('has a code for every vehicle, each once', () => {
    expect([...VEHICLE_CODES].sort()).toEqual(Object.keys(VEHICLES).sort());
    expect(new Set(VEHICLE_CODES).size).toBe(VEHICLE_CODES.length);
  });

  it('keeps the codes in use as they are (add new vehicles at the end)', () => {
    expect(VEHICLE_CODES.slice(0, 18).join()).toBe('scout,utility,medium,heavy,attack,rescue,gunship,f16,f22,f35,b52,ac130,mbt,ifv,spaa,samtruck,rocket,humvee');
  });

  it('carries a pose there and back', () => {
    const p = encodePose('mbt', 6789.12, 145.67, -5432.1, 0.1235, -0.7071, 0.3, 0.6286, 512.3, -31.2, 0.5, 74321, 0xffff & 0b1011010101);
    const [got] = decodePoses(relayed([encodePoseBytes(p)], 40));
    expect(encodePoseBytes(p).byteLength).toBe(1 + POSE_BYTES);
    expect(got.from).toBe(1);
    expect(got.held).toBeCloseTo(0.04, 3);
    expect(got.msg.a).toBe('mbt');
    expect(got.msg.f).toBe(p.f);
    // A turret is packed in the rotor number: it must come back exactly.
    expect(got.msg.r).toBe(74321);
    for (let k = 0; k < 3; k++) expect(got.msg.s[k]).toBeCloseTo(p.s[k], 2);
    for (let k = 3; k < 7; k++) expect(got.msg.s[k]).toBeCloseTo(p.s[k], 4);
    for (let k = 7; k < 10; k++) expect(Math.abs(got.msg.s[k] - p.s[k])).toBeLessThan(0.02);
    expect(isPose(got.msg)).toBe(true);
  });

  it('carries the shape of an Osprey in the flags', () => {
    for (const f of [Flag.ToJet, Flag.ToGround, Flag.OnWheels, Flag.ToGround | Flag.OnWheels | Flag.Gun]) {
      const [got] = decodePoses(relayed([encodePoseBytes(encodePose('osprey', 0, 100, 0, 0, 0, 0, 1, 0, 0, 0, 1, f))]));
      expect([got.msg.a, got.msg.f]).toEqual(['osprey', f]);
    }
    // Every flag its own bit, all within the 16 a pose carries.
    const bits = Object.values(Flag);
    expect(new Set(bits).size).toBe(bits.length);
    expect(bits.reduce((a, b) => a | b, 0)).toBeLessThan(65536);
  });

  it('drops nonsense and cut-off lists without throwing', () => {
    const bad = encodePoseBytes(encodePose('scout', NaN, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0));
    const good = encodePoseBytes(pose(3));
    expect(decodePoses(relayed([bad, good])).map((p) => p.from)).toEqual([2]);
    expect(decodePoses(relayed([good, good]).slice(0, POSE_ENTRY + 9))).toHaveLength(1);
    expect(decodePoses(new ArrayBuffer(0))).toEqual([]);
    expect(decodePoses(good)).toEqual([]);
  });

  it('knows how near a burst of fire comes', () => {
    const burst = [0, 100, 0, 800, 0, 0, 0, 1];
    expect(burstDistance(burst, 2000, 100, 50)).toBeCloseTo(50, 3);
    // Behind the gun: as far as the gun is.
    expect(burstDistance(burst, -500, 100, 0)).toBeCloseTo(500, 3);
  });
});

describe('someone on foot', () => {
  it('fits the pose: weapon, where they look, kneeling and roped all come through', () => {
    for (const arm of [0, 1, 2, 7]) for (const pitch of [-1.4, -0.2, 0, 0.7, 1.4]) for (const kneel of [false, true]) for (const roped of [false, true]) {
      // The pose carries its spare number as a 32-bit float.
      const m = unpackMan(Math.fround(packMan(arm, pitch, kneel, roped)));
      expect([m.arm, m.kneel, m.roped]).toEqual([arm, kneel, roped]);
      expect(m.pitch).toBeCloseTo(pitch, 1);
    }
  });

  it('has a vehicle code of its own, after all the older ones', () => {
    expect(VEHICLE_CODES.indexOf('rifleman')).toBe(19);
    for (const id of VEHICLE_ORDER) expect(VEHICLE_CODES).toContain(id);
  });

  it('riding along is told to one player', () => {
    expect(isEvent({ t: 'ev', e: { k: 'rd', to: 3, on: true } })).toBe(true);
    expect(isEvent({ t: 'ev', e: { k: 'rd', to: 3 } })).toBe(false);
    expect(isEvent({ t: 'ev', e: { k: 'rd', to: 'me', on: true } })).toBe(false);
  });
});

describe('drawing delay', () => {
  /** Updates every `gap` s of a steady 50 m/s flight, drawn at 60 frames a second: the worst step between frames against the steady one, m. */
  function fly(gap: number, seconds: number) {
    const b = new PoseBuffer(), out: number[] = [];
    let next = 0, last = NaN, worst = 0;
    for (let t = 0; t < seconds; t += 1 / 60) {
      while (next <= t) {
        b.push(next, pose(next * 50, 50));
        next += gap;
      }
      b.settle(1 / 60);
      if (b.sample(t - b.delay, out) && t > 1) {
        if (!Number.isNaN(last)) worst = Math.max(worst, Math.abs(out[0] - last - 50 / 60));
        last = out[0];
      }
    }
    return { worst, delay: b.delay };
  }

  it('stays as it was for players sent at the full rate', () => {
    expect(fly(1 / 12, 5).delay).toBeCloseTo(INTERP_DELAY, 6);
  });

  it('grows for players sent a few times a second, and their motion stays smooth', () => {
    const { worst, delay } = fly(0.25, 8);
    expect(delay).toBeGreaterThan(0.3);
    expect(worst).toBeLessThan(0.2);
  });
});

describe('chat', () => {
  it('keeps ordinary writing in any language as it is', () => {
    for (const t of ['on my way!', '¿Dónde estás?', '左から来るぞ', 'مرحبا', '<b>hi</b> & co', 'nice 👍🏽 👨‍👩‍👧']) expect(cleanChat(t)).toBe(t);
  });

  it('drops what cannot be seen or would upset the layout, and never runs over', () => {
    expect(cleanChat('  a\n\tb \u0000c  ')).toBe('a b c');
    expect(cleanChat('abc\u202edef\u200b')).toBe('abcdef');
    expect(cleanChat('z' + '\u0301'.repeat(40)).length).toBe(4);
    expect(cleanChat('\u200b \u2066')).toBe('');
    expect(cleanChat(42)).toBe('');
    expect(cleanChat('x'.repeat(500))).toHaveLength(CHAT_MAX);
    // An emoji on the edge is left out whole.
    expect(cleanChat('x'.repeat(CHAT_MAX - 1) + '👍')).toBe('x'.repeat(CHAT_MAX - 1));
    for (const t of ['a \u200b b', ' x\u0000 y ', 'x'.repeat(CHAT_MAX - 1) + ' y']) expect(cleanChat(cleanChat(t))).toBe(cleanChat(t));
  });

  it('only clean lines go over the wire', () => {
    expect(isEvent({ t: 'ev', e: { k: 'say', s: 'hello there' } })).toBe(true);
    for (const s of ['', ' hello', 'a\nb', 'x'.repeat(CHAT_MAX + 1), 7, undefined, '\u202eabc']) expect(isEvent({ t: 'ev', e: { k: 'say', s } })).toBe(false);
  });

  it('a few messages at once, then one every so often', () => {
    const a = new ChatAllowance();
    let sent = 0;
    for (let i = 0; i < 20; i++) if (a.take(1000)) sent++;
    expect(sent).toBe(CHAT_BURST);
    expect(a.take(1000 + CHAT_REFILL * 0.5)).toBe(false);
    expect(a.take(1000 + CHAT_REFILL * 1.6)).toBe(true);
  });
});
