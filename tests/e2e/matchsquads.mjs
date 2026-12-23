// Squads in an online match, end-to-end: two players in one Domination match through a relay
// running locally. Checks they see the same squads, that one picks a squad up with the I key and
// lets it down ropes by a zone, that the other sees all of it, that casualties and the zone are the
// same for both, and that the match goes on when the first player's tab closes.
//
//   RELAY=ws://localhost:8787 node tests/e2e/matchsquads.mjs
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

const server = await createServer({ root, logLevel: 'error', server: { port: 5207, strictPort: false } });
await server.listen();
// A room of its own each run: letters and digits as room codes have them.
const code = Array.from({ length: 7 }, () => '23456789ABCDEFGHJKMNPQRSTVWXYZ'[Math.floor(Math.random() * 30)]).join('');
const url = `${server.resolvedUrls.local[0]}?mp=DOM-${code.slice(0, 4)}-${code.slice(4)}&quality=low&autostart=1&aircraft=medium&hour=11&weather=clear`;

const browser = await launch();
let failed = false;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failed = true;
};

async function player(name, team) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.addInitScript((n) => localStorage.setItem('helisim.settings.v1', JSON.stringify({ callsign: n, quality: 'low' })), name);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.location().url) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.__game?.ready && window.__net()?.client.status === 'online' && window.__game.squadMatch, null, { timeout: 90000 });
  const wait = (fn, ms = 20000, arg) => page.waitForFunction(fn, arg, { timeout: ms, polling: 50 });
  // On its side (this makes a new flight, so before anything below takes hold of it).
  await page.evaluate((team) => { const g = window.__game; window.__net().setTeam(team); g.deploy(g.aircraft, g.findSpawn()); }, team);
  // Held still in the air or on the ground wherever the test wants it, unharmed.
  await page.evaluate(() => {
    const g = window.__game, b = () => g.sim.body, adv = g.sim.advance.bind(g.sim);
    // Until then, where it started.
    window.__at = { x: b().pos.x, z: b().pos.z, up: 40 };
    // Every run has its own map: is there room for a helicopter here, on open ground clear of trees and houses?
    window.__room = (x, z, up) => {
      const y = g.env.ground(x, z), c = { depth: 0, nx: 0, ny: 0, nz: 0 };
      if (y < 0 || Math.abs(y - g.world.height(x, z)) > 1) return false;
      for (let k = 0; k < 9; k++) for (const r of k ? [3.5, 7] : [0]) if (g.env.collide(x + Math.sin(k * 0.785) * r, y + up + 3, z + Math.cos(k * 0.785) * r, 1.8, c)) return false;
      return true;
    };
    window.__roomBy = (x, z, up, rs, sees) => {
      for (const r of rs) for (let k = 0; k < 16; k++) { const s = { x: x + Math.sin(k * 0.393) * r, z: z + Math.cos(k * 0.393) * r, up }; if (window.__room(s.x, s.z, up) && (!sees || g.combat.sight(s.x, g.env.ground(s.x, s.z) + up + 2, s.z, x, g.env.ground(x, z) + 1.5, z))) return s; }
      return { x: x + rs[0], z, up };
    };
    g.sim.advance = (dt) => {
      adv(dt);
      const p = window.__at, v = b();
      v.health = 1;
      v.takeHit = v.destroy = () => {};
      v.pos.set(p.x, Math.max(0, g.env.ground(p.x, p.z)) + v.restHeight + p.up, p.z);
      v.q.setFromHPR(0.5, 0, 0);
      v.vel.set(0, 0, 0);
      v.omega.set(0, 0, 0);
    };
  });
  return { page, errors, ctx, wait };
}
const list = (p) => p.page.evaluate(() => window.__game.squadMatch.list.map((s) => ({ id: s.id, team: s.team, at: s.at, alive: s.alive, by: s.carrier, x: Math.round(s.x), z: Math.round(s.z), qx: s.q?.x, qz: s.q?.z, qa: s.q?.alive })));
const same = (a, b) => a.every((s, i) => { const o = b[i]; return s.at === o.at && s.alive === o.alive && s.by === o.by && (s.at !== 1 || (s.x === o.x && s.z === o.z && Math.hypot(s.qx - o.qx, s.qz - o.qz) < 12 && s.qa === o.qa)); });

let b;
try {
  const a = await player('Alpha', 0);
  b = await player('Bravo', 1);
  for (const p of [a, b]) await p.wait(() => window.__game.squadMatch.list.every((s) => s.at === 1 && s.q), 40000);
  await b.page.waitForTimeout(1500);
  check(same(await list(a), await list(b)), 'both see the same eight squads at the bases');

  // Bravo sets down beside one of their own squads and picks it up.
  const id = await b.page.evaluate(() => {
    const g = window.__game, s = g.squadMatch.list.find((o) => o.team === g.team);
    window.__at = window.__roomBy(s.q.x, s.q.z, 0, [15, 19, 24]);
    return s.id;
  });
  await b.wait(() => window.__game.transport.status.press === 'in');
  await b.page.keyboard.press('KeyI');
  await a.wait((id) => window.__game.squadMatch.list[id - 1].at === 2 && window.__game.squadMatch.list[id - 1].q?.ride, 8000, id);
  check(true, 'Alpha sees them run for the helicopter');
  await b.wait(() => window.__game.transport.aboard.length === 1);
  await a.wait((id) => window.__game.squadMatch.list[id - 1].at === 3 && window.__game.squads.squads.length === 7, 8000, id);
  check(true, 'and get aboard');

  // To a hover just outside a zone, Alpha watching from close by, and down the ropes.
  const zone = await b.page.evaluate(() => {
    const g = window.__game, z = g.match.zoneList()[0], nav = g.squads.nav;
    window.__spots = [];
    for (let k = 0; k < 24; k++) for (const r of [z.r + 25, z.r + 50, z.r + 80]) window.__spots.push({ x: z.x + Math.sin(k * 0.26) * r, z: z.z + Math.cos(k * 0.26) * r });
    window.__at = { ...window.__spots[0], up: 18 };
    void nav;
    return { x: z.x, z: z.z, r: z.r, name: z.name };
  });
  // Somewhere with room all round, once the ground there is known.
  await b.wait(() => {
    const g = window.__game, T = g.transport, nav = g.squads.nav;
    for (const s of window.__spots) {
      let ok = true;
      for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) {
        const o = nav.open(Math.floor(s.x / 4) + x, Math.floor(s.z / 4) + z);
        if (o < 0) return false;
        if (!o) ok = false;
      }
      if (ok && window.__room(s.x, s.z, 18) && window.__room(s.x, s.z, 1)) { window.__at = { ...s, up: 18 }; return T.status.rope; }
    }
    throw new Error('no open ground by the zone');
  }, 40000);
  const at = await b.page.evaluate(() => window.__at);
  await a.page.evaluate((p) => { window.__at = window.__roomBy(p.x, p.z, 25, [45, 60, 80, 30], true); const g = window.__game; const y = g.env.ground(p.x, p.z); g.debugCam = { x: p.x + 24, y: y + 5, z: p.z + 20, tx: p.x, ty: y + 8, tz: p.z }; }, at);
  await a.wait(() => { const p = [...window.__net().peers.values()][0], s = window.__at; return p.shown && Math.hypot(p.x - s.x, p.z - s.z) < 80; });
  await a.page.waitForTimeout(1500);
  await b.page.keyboard.press('KeyI');
  await a.wait((id) => { const q = window.__game.squadMatch.list[id - 1].q; return q?.roped && window.__game.squadMatch.ropes().flat().length; }, 10000, id);
  await a.page.waitForTimeout(700);
  await a.page.screenshot({ path: join(out, 'matchsquads-ropes.png') });
  check(true, "Alpha sees them come down Bravo's ropes");
  await a.wait((id) => { const s = window.__game.squadMatch.list[id - 1]; return s.at === 1 && s.q && !s.q.ride && s.alive === 63; }, 20000, id);

  await a.wait(() => window.__game.spotting.seen.length === 1 && [...document.querySelectorAll('.marker.foe')].filter((m) => m.style.display !== 'none').length === 1, 8000);
  await a.page.waitForTimeout(700);
  await a.page.screenshot({ path: join(out, 'matchsquads-foe.png') });
  check(true, 'and has the enemy squad marked once it is down');

  // They walk in and take the zone by themselves; Bravo goes home.
  await b.page.evaluate(() => { const g = window.__game, h = g.match.arena.bases[g.team]; window.__at = { x: h.x, z: h.z, up: 60 }; });
  await a.page.evaluate(() => { const g = window.__game, h = g.match.arena.bases[g.team]; window.__at = { x: h.x, z: h.z, up: 60 }; g.debugCam = null; });
  const team = await b.page.evaluate(() => window.__game.team);
  await a.wait(([team]) => window.__game.match.state.owners[0] === team, 90000, [team]);
  await b.wait(([team]) => window.__game.match.state.owners[0] === team, 5000, [team]);
  check(true, `the squad walks into ${zone.name} and takes it with nobody else there`);
  await b.page.waitForTimeout(1500);
  check(same(await list(a), await list(b)), 'both still agree on every squad');

  // Alpha shoots three of them; both games lose the same three.
  await a.page.evaluate((id) => { const g = window.__game, q = g.squadMatch.list[id - 1].q; for (const k of [0, 2, 5]) g.squadFight.hit({ t: 0, squad: q.id, k }, q.x + 50, q.z); }, id);
  await b.wait((id) => window.__game.squadMatch.list[id - 1].alive === 0b011010, 5000, id);
  await b.page.waitForTimeout(600);
  check(same(await list(a), await list(b)), 'three soldiers shot by Alpha are down for both');

  // Alpha, who ran the match, closes the tab: Bravo's game carries on with all of it.
  const before = await list(b);
  await a.ctx.close();
  await b.wait(() => window.__net().hosting, 10000);
  await b.page.waitForTimeout(1500);
  const after = await list(b);
  check(after.every((s, i) => s.at === before[i].at && s.alive === before[i].alive), 'the match goes on with the same squads after the host leaves');
  // And lets Bravo fetch the squad again.
  await b.page.evaluate((id) => { const q = window.__game.squadMatch.list[id - 1].q; window.__at = window.__roomBy(q.x, q.z, 0, [14, 19, 24]); }, id);
  await b.wait(() => window.__game.transport.status.press === 'in');
  await b.page.waitForTimeout(500);
  await b.page.screenshot({ path: join(out, 'matchsquads-pickup.png') });
  await b.page.keyboard.press('KeyI');
  await b.wait((id) => window.__game.squadMatch.list[id - 1].at === 3 && window.__game.transport.aboard.length === 1, 20000, id);
  check(true, 'and the squad can be fetched again', JSON.stringify(await b.page.evaluate(() => window.__game.transport.status.aboard)));
  check(!a.errors.length && !b.errors.length, 'no errors', [...a.errors, ...b.errors].slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'finished', String(e).split('\n')[0] + ' ' + (e.stack ?? '').split('\n').find((l) => l.includes('matchsquads'))?.trim() + ' ' + JSON.stringify(await b?.page.evaluate(() => ({ st: window.__game.transport.status, dead: window.__game.sim.body.destroyed, why: window.__game.sim.body.destroyedReason ?? '', live: window.__game.flightTime, mode: window.__game.mode, paused: window.__game.paused, team: window.__game.team, T: window.__game.transport.team, squads: window.__game.squads.squads.map((q) => [q.team, q.alive, !!q.ride, Math.round(q.x), Math.round(q.z)]), pos: window.__game.sim.body.pos, ev: window.__game.transportEvents, list: window.__game.squadMatch?.pack().join(), host: window.__net()?.hosting })).catch(() => '')));
}
await browser.close();
await server.close();
console.log(failed ? 'FAILED' : 'all passed');
process.exit(failed ? 1 : 0);
