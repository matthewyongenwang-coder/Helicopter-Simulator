// How a full room loads the relay and each player's connection. Fills a room with simulated
// players spread over the battlefield (12 poses a second each, a quarter of them firing, a
// tenth with a missile in the air), then reports what each one receives and how late it is.
//
//   node tests/net/load.mjs [players] [ws://localhost:8787] [--old] [--check]
//
// --old speaks the first protocol (JSON, one message at a time), as a game from before
// version 2 does. --check fails unless the figures are within what the game is built for.
import { execSync } from 'node:child_process';
import { decodePoses, encodePoseBytes, FAR_RANGE, NEAR_RANGE, PROTOCOL, ROOM_LIMIT, SHOT_STRIDE } from '../../src/net/protocol.ts';

const args = process.argv.slice(2), flags = args.filter((a) => a.startsWith('--')), rest = args.filter((a) => !a.startsWith('--'));
const old = flags.includes('--old'), N = Number(rest[0] ?? ROOM_LIMIT), base = rest[1] ?? 'ws://localhost:8787';
const SECONDS = 8, RATE = 12;
const room = 'LOAD-' + Math.random().toString(36).slice(2, 7).toUpperCase();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

const pilots = [];
let counting = false;
for (let i = 0; i < N; i++) {
  const p = {
    i, id: 0, bytes: 0, msgs: 0, late: [], from: new Map(),
    // Most of the fighting is round the middle: two thirds within 2 km of it, the rest anywhere.
    x: (rnd() - 0.5) * (i % 3 ? 4000 : 7000), z: (rnd() - 0.5) * (i % 3 ? 4000 : 7000), a: rnd() * 6.28, v: 20 + rnd() * 60,
    fires: i % 4 === 0, tracks: i % 10 === 5,
  };
  const ws = (p.ws = new WebSocket(`${base}/room/${room}`));
  ws.binaryType = 'arraybuffer';
  const pose = (from, r) => {
    p.from.set(from, (p.from.get(from) ?? 0) + 1);
    if (p.late.length < 20000) p.late.push(performance.now() - r);
  };
  ws.onmessage = (e) => {
    const text = typeof e.data === 'string';
    if (counting) {
      p.msgs++;
      p.bytes += text ? e.data.length : e.data.byteLength;
    }
    if (!p.id) {
      const m = text ? JSON.parse(e.data) : {};
      if (m.t === 'welcome') [p.id, p.v] = [m.id, m.v];
      return;
    }
    // Every player is counted; reading each message is left to a few, or this script would be the bottleneck.
    if (!counting || i % 8) return;
    if (text) {
      const m = JSON.parse(e.data);
      if (m.t === 'p') pose(m.from, m.r);
    } else for (const { from, msg } of decodePoses(e.data)) pose(from, msg.r);
  };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error(`cannot reach ${base}`)); });
  ws.send(JSON.stringify(old ? { t: 'hi', name: `P${i}` } : { t: 'hi', name: `P${i}`, v: PROTOCOL }));
  pilots.push(p);
}
await wait(500);
const inRoom = pilots.filter((p) => p.id).length;
if (!old && pilots[0].v !== PROTOCOL) {
  console.log(`FAIL  the relay at ${base} does not speak protocol ${PROTOCOL}: another copy running on that port? (--old measures an old one)`);
  process.exit(1);
}

const r2 = (v) => Math.round(v * 100) / 100;
const timers = pilots.filter((p) => p.id).map((p, k) => {
  let n = 0;
  const send = (m) => p.ws.send(m.t ? JSON.stringify(m) : m);
  return setTimeout(() => {
    p.timer = setInterval(() => {
      const dt = 1 / RATE;
      p.a += 0.1 * dt;
      p.x += Math.cos(p.a) * p.v * dt;
      p.z += Math.sin(p.a) * p.v * dt;
      const s = [r2(p.x), r2(60 + k), r2(p.z), 0.0123, 0.7071, -0.0211, 0.7071, r2(Math.cos(p.a) * p.v), 0.31, r2(Math.sin(p.a) * p.v)];
      // The rotor speed carries the time it left, to measure how late it arrives.
      const m = { t: 'p', a: 'medium', s, r: performance.now(), f: 24 };
      send(old ? { ...m, r: Math.round(m.r * 1000) / 1000 } : encodePoseBytes(m));
      n++;
      if (p.fires && n % 6 < 3) {
        const b = [];
        for (let q = 0; q < 6; q++) b.push(r2(p.x), 60, r2(p.z), 612.4, -21.3, 330.8, q * 0.016, q % 3 ? 0 : 1);
        if (b.length % SHOT_STRIDE) throw new Error('bad shot');
        send({ t: 'ev', e: { k: 'shot', b } });
      }
      if (p.tracks) send({ t: 'ev', e: { k: 'msl', m: [n >> 5, r2(p.x + 300), 80, r2(p.z), 0.7071, 0, 0.7071, 520.3, 1.25, 0] } });
    }, 1000 / RATE);
  }, (k / N) * (1000 / RATE));
});
const cpu = () => {
  // The relay's own process, when it runs on this machine.
  try {
    const port = new URL(base).port, pid = execSync(`lsof -nP -t -iTCP:${port} -sTCP:LISTEN`).toString().trim().split('\n')[0];
    const [m, s] = execSync(`ps -o cputime= -p ${pid}`).toString().trim().split(':').slice(-2).map(Number);
    return m * 60 + s;
  } catch {
    return NaN;
  }
};
await wait(1500);
const c0 = cpu(), t0 = performance.now();
counting = true;
await wait(SECONDS * 1000);
counting = false;
const sec = (performance.now() - t0) / 1000, busy = ((cpu() - c0) / sec) * 100;
for (const t of timers) clearTimeout(t);
for (const p of pilots) clearInterval(p.timer);

const live = pilots.filter((p) => p.id), mean = (f) => live.reduce((s, p) => s + f(p), 0) / live.length;
const late = live.flatMap((p) => p.late).sort((a, b) => a - b), q = (f) => late[Math.floor(late.length * f)] ?? NaN;
/** Poses a second a player gets of others in a band of distance. */
const rate = (lo, hi) => {
  let n = 0, s = 0;
  for (const p of live) if (p.i % 8 === 0) for (const o of live) {
    const d = Math.hypot(p.x - o.x, p.z - o.z);
    if (o !== p && d >= lo && d < hi) { n++; s += (p.from.get(o.id) ?? 0) / sec; }
  }
  return n ? s / n : NaN;
};
const out = {
  players: inRoom, KBperSecond: mean((p) => p.bytes) / sec / 1000, messagesPerSecond: mean((p) => p.msgs) / sec, relaySendsPerSecond: (mean((p) => p.msgs) * inRoom) / sec,
  relayCpuPercent: busy, lateMs: { half: q(0.5), p95: q(0.95), worst: q(1 - 1e-9) }, posesPerSecond: { near: rate(0, NEAR_RANGE - 400), far: rate(NEAR_RANGE + 400, FAR_RANGE - 400) },
};
console.log(JSON.stringify(out, (k, v) => (typeof v === 'number' ? +v.toFixed(1) : v)));
for (const p of pilots) p.ws.close();
await wait(200);
let bad = 0;
if (flags.includes('--check')) {
  const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) bad++; };
  check(inRoom === Math.min(N, ROOM_LIMIT), `${Math.min(N, ROOM_LIMIT)} players fit in the room`);
  check(out.KBperSecond < 60, 'under 60 KB/s to each player');
  check(out.messagesPerSecond < 45, 'under 45 messages a second to each player');
  check(out.lateMs.p95 < 90, '95% of poses arrive within 90 ms');
  check(out.posesPerSecond.near > 11, 'players nearby are seen at the full rate');
}
process.exit(bad ? 1 : 0);
