// A full match in a real browser: one player among simulated pilots in every kind of vehicle,
// spread from 80 m to 7 km, through a local relay. Measures what they cost to draw (draw calls,
// time a frame, the worst hitch as they appear) and checks they are where they should be.
//
//   RELAY=ws://127.0.0.1:18787 node tests/e2e/crowd.mjs [low|medium|high]
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';
import { AIRCRAFT_ORDER } from '../../src/data/aircraft.ts';
import { encodePoseBytes, PROTOCOL, ROOM_LIMIT, VEHICLE_CODES } from '../../src/net/protocol.ts';

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '..', '..'), out = join(here, 'out');
mkdirSync(out, { recursive: true });
const relay = process.env.RELAY ?? 'ws://127.0.0.1:18787', quality = process.argv[2] ?? 'low';
if (!(await fetch(relay.replace(/^ws/, 'http') + '/').then(async (r) =>
  r.ok && (await r.text()).trim() === 'Helicopter Simulator relay', () => false))) {
  console.log(`FAIL  simulator relay not found at ${relay}`);
  process.exit(1);
}
process.env.VITE_RELAY_URL = relay;
const server = await createServer({ root, logLevel: 'error', server: { port: 5231, strictPort: false, hmr: false, watch: null } });
await server.listen();
const seed = 'CROWD' + Math.random().toString(36).slice(2, 7).toUpperCase();
const browser = await launch();
let failed = false;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failed = true;
};
const bots = [];
let timer = 0;

/** Frames over `ms`: draw calls and triangles for the whole frame, script time in the frame and in the multiplayer step. */
const measure = (page, ms) => page.evaluate(async (ms) => {
  const g = window.__game, info = g.engine.renderer.info, mp = window.__net();
  info.autoReset = false;
  const net = [], gap = [], calls = [], tris = [], up = mp.update.bind(mp);
  mp.update = (dt) => { const t = performance.now(); up(dt); net.push(performance.now() - t); };
  let last = 0;
  const until = performance.now() + ms;
  await new Promise((done) => {
    const f = (t) => {
      if (last) { gap.push(t - last); calls.push(info.render.calls); tris.push(info.render.triangles); }
      last = t;
      info.reset();
      if (performance.now() < until) requestAnimationFrame(f); else done();
    };
    requestAnimationFrame(f);
  });
  delete mp.update;
  info.autoReset = true;
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length, q = (a, f) => [...a].sort((x, y) => x - y)[Math.floor(a.length * f)] ?? 0, r = (v) => Math.round(v * 100) / 100;
  return { frames: gap.length, frameMs: r(mean(gap)), p99Ms: r(q(gap, 0.99)), worstMs: r(Math.max(...gap)), calls: Math.round(mean(calls)), ktris: Math.round(mean(tris) / 1000), netMs: r(mean(net)), netWorstMs: r(Math.max(...net)) };
}, ms);

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.addInitScript((q) => localStorage.setItem('helisim.settings.v1', JSON.stringify({ callsign: 'Alpha', quality: q })), quality);
  const page = await ctx.newPage(), errors = [];
  page.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.location().url) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${server.resolvedUrls.local[0]}?seed=${seed}&quality=${quality}&online=1&autostart=1&hour=11&weather=clear`);
  await page.waitForFunction(() => window.__game?.ready && window.__net()?.client.status === 'online', null, { timeout: 60000 });
  const me = await page.evaluate(() => {
    const g = window.__game, p = g.renderPos;
    g.setPose(p.x, p.z, 260, 0, 0);
    g.paused = true;
    return { x: p.x, y: 260 + g.env.ground(p.x, p.z), z: p.z };
  });
  await page.waitForTimeout(12000);
  const room = await page.evaluate(() => window.__net().client.room ?? null);
  const alone = await measure(page, 3000);
  console.log('alone   ', JSON.stringify(alone));

  // Everyone else, in a fan ahead (north), nearest first, all at the same height on screen.
  const n = ROOM_LIMIT - 1, t0 = performance.now();
  for (let i = 0; i < n; i++) {
    const d = 80 * Math.pow(7000 / 80, i / (n - 1)), a = ((i * 0.618) % 1 - 0.5) * 1.1;
    const ws = new WebSocket(`${relay}/room/${encodeURIComponent(room ?? seed)}`);
    ws.binaryType = 'arraybuffer';
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    ws.send(JSON.stringify({ t: 'hi', name: `Bot ${i + 1}`, v: PROTOCOL }));
    bots.push({ ws, i, a: VEHICLE_CODES[i % VEHICLE_CODES.length], d, x: me.x + Math.sin(a) * d, z: me.z - Math.cos(a) * d, y: me.y - 15 + (i % 5) * d * 0.02 });
  }
  timer = setInterval(() => {
    const t = (performance.now() - t0) / 1000;
    for (const b of bots) {
      const w = 0.4, x = b.x + Math.sin(t * w + b.i) * 10, vx = Math.cos(t * w + b.i) * 10 * w;
      b.ws.send(encodePoseBytes({ t: 'p', a: b.a, s: [x, b.y, b.z, 0, 0.5, 0, 0.866, vx, 0, 0], r: b.down ? 0 : 1, f: b.down ? 4 : 2 | 8 | 16 }));
    }
  }, 1000 / 12);
  const arriving = await measure(page, 6000);
  console.log('arriving', JSON.stringify(arriving));
  const full = await measure(page, 5000);
  console.log('full    ', JSON.stringify(full));
  console.log('drawn   ', JSON.stringify(await page.evaluate(() => window.__net().fleet?.counts)));
  // The same moment with nobody drawn: what the others cost, whatever else this machine is doing.
  await page.evaluate(() => { const f = window.__net().fleet; f.update = () => f.hide(); });
  const hidden = await measure(page, 4000);
  await page.evaluate(() => { delete window.__net().fleet.update; });
  console.log('hidden  ', JSON.stringify(hidden));
  await page.waitForTimeout(500);
  const seen = await page.evaluate(() => [...window.__net().peers.values()].map((p) => ({ name: p.name, x: p.x, y: p.y, z: p.z, shown: p.shown, vehicle: p.vehicle })));
  await page.screenshot({ path: join(out, `crowd-${quality}.png`) });
  check(seen.length === n && seen.every((p) => p.shown), `all ${n} others are in the world`, `${seen.filter((p) => p.shown).length}`);
  const off = seen.map((p) => { const b = bots.find((q) => p.name === `Bot ${q.i + 1}`); return b ? Math.hypot(p.y - b.y, p.z - b.z) + Math.max(0, Math.abs(p.x - b.x) - 10.5) : 1e9; });
  check(Math.max(...off) < 0.5, 'each at its place', `worst ${Math.max(...off).toFixed(2)} m off`);
  check(seen.every((p) => p.vehicle === bots.find((q) => p.name === `Bot ${q.i + 1}`)?.a), 'and in its own vehicle');
  check(full.calls - alone.calls < 700, 'they add fewer than 700 draw calls', `${full.calls - alone.calls}`);
  check(full.netMs < 1.5, 'and under 1.5 ms of script a frame', `${full.netMs} ms`);
  check(arriving.netWorstMs < 40, 'no hitch over 40 ms as they all arrive', `${arriving.netWorstMs} ms`);
  check(full.frameMs - hidden.frameMs < 3, 'drawing them adds under 3 ms a frame', `${(full.frameMs - hidden.frameMs).toFixed(1)} ms`);
  // The six nearest are shot down at once: they break into pieces, and are whole again when they respawn.
  for (const b of bots.slice(0, 6)) b.down = true;
  const falling = await measure(page, 3000);
  console.log('falling ', JSON.stringify(falling));
  const broken = () => page.evaluate(() => [...window.__net().peers.values()].filter((p) => p.view?.wreck?.loose.length > 0).length);
  await page.screenshot({ path: join(out, `crowd-wrecks-${quality}.png`) });
  const pieces = await broken();
  check(pieces === 6, 'those shot down break into pieces', `${pieces} of 6`);
  check(falling.netWorstMs < 80, 'no hitch over 80 ms as they do', `${falling.netWorstMs} ms`);
  for (const b of bots) b.down = false;
  await page.waitForTimeout(1500);
  check((await page.evaluate(() => [...window.__net().peers.values()].filter((p) => p.view?.wreck).length)) === 0, 'and the pieces go when they respawn');

  // Move one pilot of each helicopter type into and out of full-model range.
  const helis = AIRCRAFT_ORDER.map((id) => bots.find((b) => b.a === id));
  const types = helis.map((b) => ({ name: `Bot ${b.i + 1}`, id: b.a }));
  function sendHelisTo(distance) {
    helis.forEach((b, i) => {
      const angle = (i - (helis.length - 1) / 2) * 0.11;
      b.x = me.x + Math.sin(angle) * distance;
      b.y = me.y - 2;
      b.z = me.z - Math.cos(angle) * distance;
    });
  }
  // The smallest helicopter must clear the full-model threshold at minimum render scale.
  sendHelisTo(25);
  const close = await page.waitForFunction((types) => {
    const peers = [...window.__net().peers.values()];
    return types.every(({ name, id }) => {
      const view = peers.find((p) => p.name === name)?.view;
      return view?.visible && view.aircraftId === id && view.full && view.model?.root.visible;
    });
  }, types, { timeout: 10000 }).then(() => true, () => false);
  check(close, 'every helicopter draws its own full model up close');

  sendHelisTo(800);
  const distant = await page.waitForFunction((types) => {
    const { fleet, peers } = window.__net();
    const views = [...fleet.views].filter((v) => v.visible && !v.full && !v.wreck && fleet.types.has(v.aircraftId))
      .sort((a, b) => b.px - a.px);
    return fleet.far.visible && types.every(({ name, id }) => {
      const view = [...peers.values()].find((p) => p.name === name)?.view;
      const slot = fleet.farIds[views.indexOf(view)];
      return view?.aircraftId === id && slot !== undefined && fleet.far.getVisibleAt(slot)
        && fleet.far.getGeometryIdAt(slot) === fleet.geoIds.get(id);
    });
  }, types, { timeout: 10000 }).then(() => true, () => false);
  check(distant, 'every helicopter draws its own low-detail mesh at a distance');
  check(errors.length === 0, 'no console errors', errors.slice(0, 3).join(' | '));
} catch (err) {
  check(false, 'test ran', String(err?.stack ?? err));
} finally {
  clearInterval(timer);
  for (const b of bots) b.ws.close();
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
