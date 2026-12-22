// Multiplayer end-to-end: two pilots in separate browsers on the same seed, through a relay
// running locally (`npm run dev` in relay/). Checks they see each other, that a building brought
// down by one falls for the other, that a late joiner finds it down, and saves a screenshot of one aircraft seen from the other.
//
//   RELAY=ws://localhost:8787 node tests/e2e/multiplayer.mjs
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
const relay = await fetch(relayWs.replace(/^ws/, 'http') + '/').then((r) => r.ok, () => false);
if (!relay) {
  console.log('FAIL  relay not running: start it with `npm run dev` in relay/');
  process.exit(1);
}

process.env.VITE_RELAY_URL = relayWs;

const server = await createServer({ root, logLevel: 'error', server: { port: 5198, strictPort: false } });
await server.listen();
const seed = 'mp-' + Math.random().toString(36).slice(2, 8);
const url = `${server.resolvedUrls.local[0]}?seed=${seed}&quality=low&online=1&autostart=1`;

const browser = await launch();
let failed = false;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failed = true;
};

async function pilot(name) {
  // A context each, so each has its own saved settings (callsign).
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.addInitScript((n) => localStorage.setItem('helisim.settings.v1', JSON.stringify({ callsign: n, quality: 'low' })), name);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.location().url) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.__game?.ready && window.__net()?.client.status === 'online', null, { timeout: 90000 });
  return { page, errors, ctx };
}

const peers = (p) => p.page.evaluate(() => [...window.__net().peers.values()].map((q) => ({ name: q.name, shown: q.shown, x: q.x, z: q.z })));

try {
  const a = await pilot('Alpha');
  const b = await pilot('Bravo');
  check(true, 'two pilots load and connect');

  // Park Bravo 40 m in front of Alpha's nose, both hovering.
  const at = await a.page.evaluate(() => {
    const g = window.__game, p = g.sim.heli.pos;
    g.setPose(p.x, p.z, 60, 0, 0);
    return { x: p.x, z: p.z };
  });
  await b.page.evaluate((s) => window.__game.setPose(s.x, s.z - 40, 62, 180, 0), at);
  await a.page.waitForFunction(() => [...window.__net().peers.values()].some((q) => q.shown), null, { timeout: 10000 });
  const seenByA = await peers(a);
  const seenByB = await peers(b);
  check(seenByA.length === 1 && seenByA[0].name === 'Bravo', 'Alpha sees Bravo', JSON.stringify(seenByA[0]?.name));
  check(seenByB.length === 1 && seenByB[0].name === 'Alpha', 'Bravo sees Alpha', JSON.stringify(seenByB[0]?.name));
  await a.page.waitForTimeout(1500);
  const where = await a.page.evaluate(() => {
    const q = [...window.__net().peers.values()][0], g = window.__game;
    return { dz: q.z - g.sim.heli.pos.z, dx: q.x - g.sim.heli.pos.x, mesh: !!q.view?.model.root.visible };
  });
  check(Math.abs(where.dz + 40) < 3 && Math.abs(where.dx) < 3 && where.mesh, 'Bravo is drawn where Bravo is', `dx ${where.dx.toFixed(1)} dz ${where.dz.toFixed(1)}`);
  await a.page.screenshot({ path: join(out, 'mp-alpha-sees-bravo.png') });
  check(await a.page.$eval('.marker.pilot span', (s) => s.textContent.startsWith('Bravo')).catch(() => false), 'name tag over Bravo');

  // In the menu, Bravo sits parked on a spawn pad: Alpha leaves it out of the world, so no
  // one spawning there flies into it. Back in the air, Bravo is there again.
  await b.page.evaluate(() => window.__game.setMode('menu'));
  await a.page.waitForFunction(() => [...window.__net().peers.values()].every((q) => !q.shown && !q.view?.model.root.visible), null, { timeout: 5000 }).then(
    () => check(true, 'a pilot in the menu is not drawn for the others'),
    () => check(false, 'a pilot in the menu is not drawn for the others'),
  );
  check(await a.page.evaluate(() => window.__game.combat.pilots.length === 0), 'a pilot in the menu cannot be aimed at');
  await b.page.evaluate(() => window.__game.setMode('fly'));
  await a.page.waitForFunction(() => [...window.__net().peers.values()].some((q) => q.shown && q.view?.model.root.visible), null, { timeout: 5000 }).then(
    () => check(true, 'leaving the menu brings the pilot back'),
    () => check(false, 'leaving the menu brings the pilot back'),
  );

  // Rounds and missiles only hurt the other side: put Bravo on it.
  await a.page.evaluate(() => window.__net().setTeam(0));
  await b.page.evaluate(() => window.__net().setTeam(1));

  // Alpha flies to the nearest building and brings it down: Bravo sees it fall.
  const site = await a.page.evaluate(async () => {
    const g = window.__game, p = g.sim.heli.pos;
    let best = null;
    g.env.colliders.near(p.x, p.y, p.z, 3000, (cell, o, data, x0, z0) => {
      if (data[o + 8] !== 0) return; // buildings only
      const x = x0 + data[o], z = z0 + data[o + 2], d = Math.hypot(x - p.x, z - p.z);
      if (d > 150 && (!best || d < best.d)) best = { x, y: data[o + 1], z, d };
    });
    if (!best) return null;
    g.setPose(best.x, best.z + 300, 150, 0, 0);
    await new Promise((r) => setTimeout(r, 1500));
    for (let i = 0; i < 12; i++) g.buildings.blast(best.x, best.y, best.z, 5000, 2);
    const b = [...g.buildings.buildings.values()].find((q) => q.down);
    return b ? { id: b.id, x: b.x, z: b.z } : null;
  });
  check(!!site, 'Alpha brings a building down', site?.id);
  await b.page.evaluate((s) => window.__game.setPose(s.x + 200, s.z + 300, 150, 0, 0), site);
  const fallen = (p) => p.page.waitForFunction((id) => window.__game.buildings.buildings.get(id)?.down, site.id, { timeout: 15000 }).then(() => true, () => false);
  check(await fallen(b), 'Bravo sees the building fall');

  // A late joiner gets the wrecks on arrival.
  const c = await pilot('Charlie');
  await c.page.evaluate((s) => window.__game.setPose(s.x - 300, s.z + 600, 150, 0, 0), site);
  check(await fallen(c), 'late joiner finds the building already down');
  check((await peers(c)).length === 2, 'late joiner sees both pilots');

  // ---- Pilot against pilot --------------------------------------------------------
  // Bravo back to 40 m in front of Alpha. Within 3 km, Alpha sees a marker; beyond it, none.
  const home = await a.page.evaluate(() => { const p = window.__game.sim.heli.pos; return { x: p.x, z: p.z }; });
  // Level with Alpha (which hovers 150 m up here), 60 m ahead.
  await b.page.evaluate((s) => window.__game.setPose(s.x, s.z - 60, 152, 180, 0), home);
  await a.page.waitForTimeout(1500);
  const bravoId = await a.page.evaluate(() => [...window.__net().peers.values()].find((q) => q.name === 'Bravo').id);
  const markerShown = () => a.page.$$eval('.marker.pilot', (ms) => ms.some((m) => m.style.display !== 'none' && m.textContent.startsWith('Bravo')));
  check(await markerShown(), 'marker over Bravo at 60 m');
  await a.page.screenshot({ path: join(out, 'mp-marker-near.png') });
  await b.page.evaluate((s) => window.__game.setPose(s.x, s.z - 4000, 200, 180, 0), home);
  let gone = false;
  for (let i = 0; i < 20 && !gone; i++) {
    await a.page.waitForTimeout(300);
    gone = !(await markerShown());
  }
  const tag = await a.page.evaluate(() => { const q = [...window.__net().peers.values()].find((k) => k.name === 'Bravo'), p = window.__game.sim.heli.pos; return `${document.querySelector('.marker.pilot span')?.textContent}, really ${Math.round(Math.hypot(q.x - p.x, q.z - p.z))} m`; });
  check(gone, 'no marker over Bravo at 4 km', tag);
  await b.page.evaluate((s) => window.__game.setPose(s.x, s.z - 2500, 200, 180, 0), home);
  await a.page.waitForTimeout(1500);
  check(await markerShown(), 'marker over Bravo at 2.5 km');
  await a.page.screenshot({ path: join(out, 'mp-marker-far.png') });

  // Alpha's shots land on Bravo: Bravo's game applies the damage.
  const hp0 = await b.page.evaluate(() => window.__game.sim.heli.health);
  await a.page.evaluate((id) => window.__game.combat.pvpHits.push({ id, amount: 0.2, crit: 0, missile: false }), bravoId);
  await b.page.waitForFunction((h) => window.__game.sim.heli.health < h - 0.05, hp0, { timeout: 5000 }).then(
    () => check(true, "Alpha's hit damages Bravo"),
    () => check(false, "Alpha's hit damages Bravo"),
  );
  // A missile locked on Bravo warns Bravo.
  await a.page.evaluate((id) => window.__net().client.send({ t: 'ev', e: { k: 'launch', x: 0, y: 100, z: 0, at: id } }), bravoId);
  await b.page.waitForFunction(() => window.__game.combat.incoming > 0, null, { timeout: 5000 }).then(
    () => check(true, 'a missile locked on Bravo sets off the warning'),
    () => check(false, 'a missile locked on Bravo sets off the warning'),
  );
  // Enough to bring Bravo down: Bravo's game names Alpha, and everyone hears about it.
  await a.page.evaluate((id) => { for (let k = 0; k < 3; k++) window.__game.combat.pvpHits.push({ id, amount: 0.8, crit: 0, missile: true }); }, bravoId);
  await b.page.waitForFunction(() => window.__game.sim.heli.destroyed, null, { timeout: 5000 }).catch(() => {});
  const reason = await b.page.evaluate(() => window.__game.sim.heli.destroyedReason);
  check(/Alpha/.test(reason ?? ''), 'Bravo is shot down by Alpha', reason);
  await a.page.waitForFunction(() => /You destroyed Bravo/.test(document.querySelector('.toast')?.textContent ?? ''), null, { timeout: 5000 }).then(
    () => check(true, 'Alpha is told "You destroyed Bravo"'),
    () => check(false, 'Alpha is told "You destroyed Bravo"'),
  );
  await a.page.waitForFunction(() => [...window.__net().peers.values()].some((q) => q.name === 'Bravo' && !q.target.alive), null, { timeout: 5000 }).then(
    () => check(true, 'Bravo shows as down for Alpha (no more hits on the wreck)'),
    () => check(false, 'Bravo shows as down for Alpha (no more hits on the wreck)'),
  );

  // Mid-air: Charlie flies into Alpha. Both hover apart past the spawn grace, then Charlie closes in.
  await a.page.evaluate((s) => window.__game.setPose(s.x, s.z, 150, 0, 0), home);
  await c.page.evaluate((s) => window.__game.setPose(s.x + 200, s.z, 150, 0, 0), home);
  await a.page.waitForTimeout(6000);
  await c.page.evaluate((s) => window.__game.setPose(s.x + 2, s.z, 150, 0, 0), home);
  await a.page.waitForFunction(() => window.__game.sim.heli.destroyed, null, { timeout: 8000 }).catch(() => {});
  const crash = await a.page.evaluate(() => window.__game.sim.heli.destroyedReason);
  check(/collision with Charlie/.test(crash ?? ''), 'flying into another aircraft is a mid-air collision', crash);

  // Leaving: Bravo closes, the others drop Bravo.
  await b.ctx.close();
  await a.page.waitForFunction(() => window.__net().peers.size === 1, null, { timeout: 10000 }).then(
    () => check(true, 'a pilot who leaves disappears for the others'),
    () => check(false, 'a pilot who leaves disappears for the others'),
  );
  // Leaving the match from the menu goes back to the title, off the network.
  await Promise.all([a.page.waitForNavigation({ timeout: 30000 }), a.page.evaluate(() => window.__menu.host.mainMenu())]);
  await a.page.waitForSelector('#title.open', { timeout: 60000 });
  check(await a.page.evaluate(() => !window.__net()), 'leaving the match drops the connection');

  const errs = [...a.errors, ...c.errors, ...b.errors];
  check(errs.length === 0, 'no console errors', errs.slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'test ran to the end', String(e));
} finally {
  await browser.close();
  await server.close();
}
console.log(failed ? 'SOME CHECKS FAILED' : 'all passed');
process.exit(failed ? 1 : 0);
