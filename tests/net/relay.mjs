// Two pilots against a running relay (`npm run dev` in relay/): join, see each other, share a wreck,
// a late joiner gets the wreck, and leaving is announced. Usage: node tests/net/relay.mjs [ws://localhost:8787]
import { decodePoses, encodePoseBytes, FAR_RANGE, Flag, NEAR_RANGE, PROTOCOL } from '../../src/net/protocol.ts';

const base = process.argv[2] ?? 'ws://localhost:8787';
const room = 'TEST-' + Math.random().toString(36).slice(2, 7).toUpperCase();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function pilot(name) {
  const ws = new WebSocket(`${base}/room/${room}`);
  const inbox = [];
  ws.onmessage = (e) => inbox.push(JSON.parse(e.data));
  const ready = new Promise((res, rej) => {
    ws.onopen = () => { ws.send(JSON.stringify({ t: 'hi', name })); res(); };
    ws.onerror = rej;
  });
  return { ws, inbox, ready, send: (m) => ws.send(JSON.stringify(m)), find: (f) => inbox.find(f) };
}

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failed++; };

const a = pilot('Alpha');
await a.ready; await wait(200);
const b = pilot('Bravo<script>');
await b.ready; await wait(300);
const wa = a.find((m) => m.t === 'welcome'), wb = b.find((m) => m.t === 'welcome');
check(wa && wa.peers.length === 0, 'first pilot is welcomed alone');
check(wb && wb.peers.length === 1 && wb.peers[0].name === 'Alpha', 'second pilot sees the first');
check(a.find((m) => m.t === 'join' && m.name === 'Bravoscript'), 'join is announced with a cleaned name');

a.send({ t: 'p', a: 'scout', s: [1, 2, 3, 0, 0, 0, 1, 0, 0, 0], r: 1, f: 24, junk: 'x' });
a.send({ t: 'p', a: 'scout', s: [1, 2], r: 1, f: 0 });
a.send({ t: 'ev', e: { k: 'part', id: 'cmpA', i: 2 } });
a.send({ t: 'ev', e: { k: 'part', id: 'cmpA', i: 2 } });
a.send({ t: 'ev', e: { k: 'boom', x: 1, y: 2, z: 3, s: 1 } });
await wait(300);
const poses = b.inbox.filter((m) => m.t === 'p');
check(poses.length === 1 && poses[0].from === wa.id && !('junk' in poses[0]), 'valid pose relayed, stamped, extras dropped; bad pose dropped');
check(b.inbox.filter((m) => m.t === 'ev' && m.e.k === 'part').length === 1, 'part kill relayed once');
check(b.find((m) => m.t === 'ev' && m.e.k === 'boom'), 'explosion relayed');
check(!a.inbox.some((m) => m.t === 'p' || m.t === 'ev'), 'sender does not get its own messages');

const c = pilot('Charlie');
await c.ready; await wait(300);
const wc = c.find((m) => m.t === 'welcome');
check(wc && wc.peers.length === 2 && wc.parts.includes('cmpA:2'), 'late joiner gets peers and the wreck');

// The whole compound falls: joiners get it with its age, and its parts are no longer listed.
c.send({ t: 'ev', e: { k: 'cmp', id: 'cmpA' } });
c.send({ t: 'ev', e: { k: 'part', id: 'cmpA', i: 5 } });
await wait(300);
check(a.inbox.filter((m) => m.t === 'ev' && m.e.k === 'part' && m.e.i === 5).length === 0, 'parts of a fallen compound are not relayed');
const g = pilot('Golf');
await g.ready; await wait(300);
const wg = g.find((m) => m.t === 'welcome');
check(wg && wg.cmps.includes('cmpA') && wg.ages[0] >= 0 && wg.ages[0] < 5 && !wg.parts.includes('cmpA:2'), 'joiner gets the fallen compound and its age', JSON.stringify(wg && { cmps: wg.cmps, ages: wg.ages, parts: wg.parts }));
g.ws.close(); await wait(200);

b.ws.close(); await wait(400);
check(a.find((m) => m.t === 'leave' && m.id === wb.id), 'leave is announced');
a.ws.close(); c.ws.close(); await wait(400);

const d = pilot('Delta');
await d.ready; await wait(300);
check(d.find((m) => m.t === 'welcome')?.parts.length === 0, 'empty room forgets its wrecks');
d.ws.close();
await wait(100);

// Chat: passed on with the sender's id, cleaned lines only, and no more than a few at once.
const h = pilot('Hotel'), i2 = pilot('India');
await h.ready; await i2.ready; await wait(300);
h.send({ t: 'ev', e: { k: 'say', s: 'hello', junk: 1 } });
h.send({ t: 'ev', e: { k: 'say', s: 'bad\nline' } });
await wait(300);
const said = i2.inbox.filter((m) => m.t === 'ev' && m.e.k === 'say');
check(said.length === 1 && said[0].e.s === 'hello' && !('junk' in said[0].e) && said[0].from === h.find((m) => m.t === 'welcome').id, 'a chat message is passed on, and a dirty one is not');
for (let n = 0; n < 30; n++) h.send({ t: 'ev', e: { k: 'say', s: `spam ${n}` } });
await wait(400);
const spam = i2.inbox.filter((m) => m.t === 'ev' && m.e.k === 'say').length - 1;
check(spam >= 3 && spam <= 6, 'a burst of chat is held to a few', `${spam} relayed`);
h.ws.close(); i2.ws.close(); await wait(200);

// Flooding: poses past the rate limit are dropped, and a pilot sending hundreds a second is cut off.
const e = pilot('Echo'), f = pilot('Foxtrot');
await e.ready; await f.ready; await wait(300);
const closed = new Promise((res) => (e.ws.onclose = (ev) => res(ev.code)));
for (let i = 0; i < 450; i++) e.send({ t: 'p', a: 'scout', s: [i, 0, 0, 0, 0, 0, 1, 0, 0, 0], r: 1, f: 0 });
const code = await Promise.race([closed, wait(2000).then(() => 0)]);
await wait(300);
const got = f.inbox.filter((m) => m.t === 'p').length;
check(got <= 30, 'poses past 30 a second are dropped', `${got} relayed`);
check(code === 1008, 'a flooding pilot is disconnected', `close code ${code}`);
f.ws.close();
await wait(100);
// Version 2: binary poses and batches, to those who need them, alongside a game from before it.
const room2 = room + 'B';
function modern(name, v = PROTOCOL) {
  const ws = new WebSocket(`${base}/room/${room2}`);
  ws.binaryType = 'arraybuffer';
  const p = { ws, id: 0, poses: [], events: [], text: [], messages: 0 };
  ws.onmessage = (e) => {
    p.messages++;
    if (typeof e.data !== 'string') return void p.poses.push(...decodePoses(e.data));
    const m = JSON.parse(e.data);
    p.text.push(m);
    if (m.t === 'welcome') [p.id, p.v] = [m.id, m.v];
    if (m.t === 'b') m.m.forEach((x, i) => p.events.push({ ...x, held: m.d[i] }));
    if (m.t === 'ev') p.events.push(m);
    if (m.t === 'p') p.poses.push({ from: m.from, msg: m });
  };
  p.open = new Promise((res, rej) => { ws.onopen = () => { ws.send(JSON.stringify(v > 1 ? { t: 'hi', name, v } : { t: 'hi', name })); res(); }; ws.onerror = rej; });
  p.at = (x, f = 24, a = 'medium') => ws.send(encodePoseBytes({ t: 'p', a, s: [x, 100, 0, 0, 0, 0, 1, 10, 0, 0], r: 1, f }));
  p.event = (e) => ws.send(JSON.stringify({ t: 'ev', e }));
  p.of = (o) => p.poses.filter((q) => q.from === o.id);
  return p;
}
const near = modern('Near'), by = modern('By'), mid = modern('Mid'), away = modern('Away'), old = modern('Old', 1);
for (const p of [near, by, mid, away, old]) { await p.open; await wait(60); }
await wait(200);
check(near.v === PROTOCOL, 'the relay says which protocol it speaks');
const old1 = () => old.ws.send(JSON.stringify({ t: 'p', a: 'mbt', s: [60, 100, 0, 0, 0, 0, 1, 0, 0, 0], r: 12345, f: 24 }));
const place = () => { near.at(0); by.at(50); mid.at(NEAR_RANGE + 500); away.at(FAR_RANGE + 500); old1(); };
place();
await wait(200);
for (const p of [near, by, mid, away, old]) p.poses.length = p.messages = 0;
for (let i = 0; i < 24; i++) { place(); await wait(83); }
await wait(600);
const per = (p, o) => p.of(o).length;
check(per(near, by) >= 23, 'a player nearby is sent every pose', `${per(near, by)} of 24`);
check(per(near, mid) >= 6 && per(near, mid) <= 11, 'one further off, a few a second', `${per(near, mid)} in 2 s`);
check(per(near, away) >= 3 && per(near, away) <= 6, 'one out of sight, fewer', `${per(near, away)} in 2 s`);
check(near.messages <= 50, 'and they come together, not one message each', `${near.messages} messages`);
check(per(old, by) === 24 && old.poses.every((p) => p.msg.s.length === 10), 'a game from before version 2 gets every pose as before');
check(per(near, old) >= 23 && near.of(old)[0].msg.a === 'mbt' && near.of(old)[0].msg.r === 12345, 'and is seen by the others');
away.poses.length = near.poses.length = 0;
away.at(FAR_RANGE + 500, 24 | Flag.Destroyed);
await wait(120);
check(near.of(away).some((p) => p.msg.f & Flag.Destroyed), 'a player going down is sent at once, however far off');
for (const p of [near, by, mid, away, old]) p.events.length = 0;
near.event({ k: 'hit', to: by.id, a: 0.1, c: 0.1, m: false, p: 10 });
near.event({ k: 'shot', b: [0, 100, 0, 800, 0, 0, 0, 1] });
near.event({ k: 'shot', b: [0, 100, 0, 0, 0, -800, 0, 1] });
near.event({ k: 'shot', b: [0, 100, 0, 0, 0, -800, 0, 2] });
await wait(250);
const got2 = (p) => p.events.map((e) => e.e.k + (e.e.b ? e.e.b[7] : '')).join();
check(got2(by) === 'hit,shot1,shot1,shot2', 'the one hit hears of it, in order with the rest', got2(by));
check(got2(away) === 'shot1,shot2', 'gunfire goes to those it passes near; shells go to everyone', got2(away));
check(by.events.every((e) => e.held >= 0 && e.held < 100), 'events say how long they were held', by.events.map((e) => e.held).join());
near.ws.send(new Uint8Array(500));
near.ws.send(new Uint8Array([1, 2, 3]));
near.at(NaN);
await wait(200);
check(near.ws.readyState === 1 && !by.of(near).some((p) => !Number.isFinite(p.msg.s[0])), 'nonsense bytes are ignored');
for (const p of [near, by, mid, away, old]) p.ws.close();
await wait(100);
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
