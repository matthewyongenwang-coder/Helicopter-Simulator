// A singleplayer world that others join: two players in separate browsers, through a relay running
// locally (`npm run dev` in relay/). One opens their world from the title screen; the other finds it
// on the Multiplayer list. Checks the PvP switch both ways, that both see the same squads, that one
// squad goes into only one vehicle, that a compound taken by one is taken for the other, and that
// an empty vehicle stands there for both. Then the same world with PvP on.
//
//   RELAY=ws://localhost:8787 node tests/e2e/openworld.mjs
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './launch.mjs';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = join(here, 'out');
mkdirSync(out, { recursive: true });

const relayWs = process.env.RELAY ?? 'ws://localhost:8787';
if (!(await fetch(relayWs.replace(/^ws/, 'http') + '/').then((r) => r.ok, () => false))) {
  console.log('FAIL  relay not running: start it with `npm run dev` in relay/');
  process.exit(1);
}
process.env.VITE_RELAY_URL = relayWs;

const server = await createServer({ root, logLevel: 'error', server: { port: 5196, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await launch();
let failed = false;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failed = true;
};

/** A player with their own browser storage, at the title screen. */
async function player(name, seed) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((n) => localStorage.getItem('helisim.settings.v1') ?? localStorage.setItem('helisim.settings.v1', JSON.stringify({ callsign: n, quality: 'low' })), name);
  const page = await ctx.newPage(), errors = [];
  page.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.location().url) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}?quality=low${seed ? `&seed=${seed}` : ''}`);
  await page.waitForFunction(() => window.__game?.ready && window.__title?.isOpen, null, { timeout: 90000 });
  const get = (f, a) => page.evaluate(f, a);
  const wait = (f, a, timeout = 30000) => page.waitForFunction(f, a, { timeout, polling: 100 }).then(() => true, () => false);
  return { name, page, errors, get, wait };
}
const online = (p, n) => p.wait((k) => window.__game?.ready && window.__net()?.client.status === 'online' && window.__net().peers.size === k, n, 90000);
/** Into the world by the menu's button. */
async function fly(p) {
  await p.page.click('.btn.fly');
  check(await p.wait(() => window.__game.mode === 'fly', null, 20000), `${p.name} is in the world`);
}

try {
  const seed = '37M2-' + Array.from({ length: 3 }, () => '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 32)]).join('');
  const a = await player('Alpha', seed), b = await player('Bravo');

  // ---- Setting it up, and finding it --------------------------------------------------------
  await a.page.click('.title-item.sp');
  await a.page.waitForTimeout(500);
  await a.page.screenshot({ path: join(out, 'openworld-alone.png') });
  check(!(await a.page.getByRole('switch', { name: /PvP/ }).isVisible().catch(() => false)) || !(await a.get(() => document.querySelector('.reveal').classList.contains('on'))), 'alone, there is no PvP to set');
  await a.page.getByRole('switch', { name: /Let others join/ }).click();
  await a.page.waitForTimeout(500);
  await a.page.screenshot({ path: join(out, 'openworld-setup.png') });
  await a.page.getByRole('button', { name: 'Start shared world' }).click();
  check(await online(a, 0), 'Alpha opens the world to others', await a.get(() => location.search));
  check((await a.get(() => location.search)).includes(`COOP-${seed}`), 'in a room of its own, on the same map');

  await b.page.click('.title-item.mp');
  const row = b.page.locator('.lobby', { hasText: seed });
  check(await row.waitFor({ timeout: 20000 }).then(() => true, () => false), 'Bravo sees it on the Multiplayer list', await row.innerText().catch(() => ''));
  await b.page.screenshot({ path: join(out, 'openworld-list.png') });
  await row.getByRole('button').click();
  check((await online(b, 1)) && (await online(a, 1)), 'and joins');
  const map = (p) => p.get(() => ({ arena: !!window.__game.world.arena, match: !!window.__game.match, x: window.__game.anchor.x, z: window.__game.anchor.z }));
  const ma = await map(a), mb = await map(b);
  check(!ma.arena && !ma.match && JSON.stringify(ma) === JSON.stringify(mb), 'both are in the same open world', JSON.stringify(mb));
  await a.page.click('#tab-online');
  await a.page.waitForTimeout(400);
  await a.page.screenshot({ path: join(out, 'openworld-players.png') });
  check(/Bravo/.test(await a.page.locator('.player-list').innerText()), 'the menu lists who is here');
  await a.page.click('#tab-deploy');

  // ---- Flying together ------------------------------------------------------------------------
  await fly(a);
  check(await b.wait(() => [...document.querySelectorAll('.page-deploy .row .name')].some((n) => n.textContent === 'With Alpha')), 'Bravo can start beside Alpha');
  await fly(b);
  const gap = await b.get(() => { const p = [...window.__net().peers.values()][0], h = window.__game.sim.body; return Math.hypot(p.x - h.pos.x, p.y - h.pos.y, p.z - h.pos.z); });
  check(gap > 8 && gap < 400 && !(await b.get(() => window.__game.sim.body.destroyed)), 'on the same pad neither starts inside the other', `${gap.toFixed(0)} m`);

  // Same soldiers for both.
  const squads = (p) => p.get(() => [...window.__game.share.list.values()].filter((s) => s.team === 0).map((s) => ({ g: s.gid, o: s.owner, v: s.ver, at: s.at, n: s.alive, x: Math.round(s.x), z: Math.round(s.z), here: !!s.q })).sort((x, y) => x.g - y.g));
  check(await b.wait(() => window.__game.squads.squads.filter((q) => q.team === 0).length >= 2), 'squads stand at the pad');
  await b.page.waitForTimeout(2500);
  const sa = await squads(a), sb = await squads(b);
  check(sa.length === 2 && sa.map((s) => s.g).join() === sb.map((s) => s.g).join() && sb.every((s) => s.here), 'the same two for both, not two each', JSON.stringify([sa, sb]));

  // ---- No PvP -----------------------------------------------------------------------------------
  const targets = (p) => p.get(() => window.__game.combat.pilots.length);
  check((await targets(a)) === 0 && (await targets(b)) === 0, 'PvP off: nobody can be aimed at');
  await a.get(() => { const n = window.__net(); n.client.send({ t: 'ev', e: { k: 'hit', to: [...n.peers.keys()][0], a: 0.9, c: 0, m: false } }); });
  await b.page.waitForTimeout(700);
  check(await b.get(() => !window.__game.sim.body.destroyed && window.__game.sim.body.health > 0.99), 'PvP off: and a hit sent anyway does nothing');

  // ---- One squad, one vehicle ------------------------------------------------------------------
  const board = (p, k) => p.get((i) => {
    const g = window.__game, s = [...g.share.list.values()].filter((o) => o.team === 0 && o.at === 1).sort((x, y) => x.gid - y.gid)[i];
    // Straight aboard, as if it had walked up the ramp.
    g.sim.body.cargo ??= 0;
    g.squads.takeAway(s.q);
    g.transport.aboard.push(s.q);
    return s.gid;
  }, k);
  const took = await board(b, 0);
  check(await a.wait((g) => { const s = window.__game.share.list.get(g); return s?.at === 3 && s.owner !== window.__net().client.id && !window.__game.squads.squads.includes(s.q); }, took, 8000), 'a squad Bravo picks up is gone from Alpha’s world', JSON.stringify(await squads(a)));

  // ---- A compound ------------------------------------------------------------------------------
  const id = await a.get(() => {
    const g = window.__game, h = g.sim.body.pos;
    const c = [...g.combat.compounds.values()].sort((x, y) => Math.hypot(x.site.x - h.x, x.site.z - h.z) - Math.hypot(y.site.x - h.x, y.site.z - h.z))[0];
    return c?.site.id;
  });
  if (id) {
    // Brought down, and a squad of Alpha's put in its yard: the rest is the game's to do.
    await a.get((i) => {
      const g = window.__game, c = g.combat.compounds.get(i);
      g.combat.destroyCompound(c);
      for (const q of g.squads.squads.filter((o) => o.team && Math.hypot(o.x - c.site.x, o.z - c.site.z) < 400)) g.squads.remove(q.id);
      g.squads.add(0, c.site.x, c.site.z, 0);
      c.taking = 0.97;
    }, id);
    check(await b.wait((i) => { const c = window.__game.combat.compounds.get(i); return c?.destroyed && c.held; }, id, 40000), 'a compound Alpha holds is held for Bravo', JSON.stringify(await b.get((i) => { const c = window.__game.combat.compounds.get(i); return c && { d: c.destroyed, h: c.held, t: c.taking }; }, id)));
  } else check(false, 'a compound near the start');

  // ---- An empty vehicle ------------------------------------------------------------------------
  await a.page.keyboard.press('Enter');
  const left = await a.wait(() => window.__game.foot.parked.length === 1, null, 5000);
  check(await b.wait(() => [...window.__net().peers.values()][0].parked.length === 1, null, 8000), 'a vehicle Alpha leaves standing is there for Bravo', String(left));

  // ---- A ride ----------------------------------------------------------------------------------
  const spot = await a.get(() => { const p = window.__game.sim.body.pos; return { x: p.x, z: p.z }; });
  await b.get((s) => {
    const g = window.__game, h = g.sim.body, x = s.x + 25, z = s.z;
    h.pos.set(x, Math.max(0, g.env.ground(x, z)) + h.restHeight, z);
    h.vel.set(0, 0, 0);
    if (h.engine === 'running') g.sim.press('engineToggle');
  }, spot);
  await b.page.waitForTimeout(1500);
  await a.get(() => { const g = window.__game, p = [...window.__net().peers.values()][0], m = g.sim.body.pos; m.set(p.x + p.hx + 1.2, p.y - p.hy + (m.y - g.sim.body.feet), p.z); });
  await a.page.waitForTimeout(400);
  await a.page.keyboard.press('Enter');
  check(await a.wait(() => window.__game.foot.riding === [...window.__net().peers.keys()][0], null, 6000), 'PvP off: Alpha can ride in Bravo’s helicopter');

  // ---- Alpha leaves ----------------------------------------------------------------------------
  await a.page.close();
  check(await b.wait(() => window.__net().peers.size === 0, null, 20000), 'the world goes on when the one who opened it leaves');
  check(await b.wait(() => [...window.__game.share.list.values()].filter((s) => s.q).every((s) => s.owner === window.__net().client.id), null, 20000), 'and Bravo’s game takes on the squads near them');
  check(!b.errors.length && !a.errors.length, 'no errors', [...a.errors, ...b.errors].slice(0, 3).join(' | '));

  // ---- PvP on ----------------------------------------------------------------------------------
  const c = await player('Charlie', seed);
  await c.page.click('.title-item.sp');
  await c.page.getByRole('switch', { name: /Let others join/ }).click();
  await c.page.getByRole('switch', { name: /PvP/ }).click();
  await c.page.getByRole('button', { name: 'Start shared world' }).click();
  check((await online(c, 0)) && (await c.get(() => location.search)).includes(`PVP-${seed}`), 'a world with PvP is a room of its own', await c.get(() => location.search));
  await b.page.goto(`${base}?mp=PVP-${seed}`);
  check((await online(b, 1)) && (await online(c, 1)), 'Bravo follows the link into it');
  await fly(c);
  check(!(await b.page.locator('.page-deploy .row .name', { hasText: 'With Charlie' }).count()), 'nobody starts beside someone they may fight');
  await fly(b);
  check(await c.wait(() => window.__game.combat.pilots.length === 1, null, 10000), 'PvP on: the other player can be aimed at');
  await c.page.waitForTimeout(500);
  await c.page.screenshot({ path: join(out, 'openworld-pvp.png') });
  await c.get(() => { const n = window.__net(); n.client.send({ t: 'ev', e: { k: 'hit', to: [...n.peers.keys()][0], a: 0.2, c: 0, m: false } }); });
  check(await b.wait(() => window.__game.sim.body.health < 0.999 || window.__game.sim.body.destroyed, null, 8000), 'PvP on: and hurt');
  check(!b.errors.length && !c.errors.length, 'no errors', [...c.errors, ...b.errors].slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'finished', String(e.stack ?? e).split('\n').slice(0, 4).join(' '));
}
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
