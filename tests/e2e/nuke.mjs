// The B-52's nuclear bomb in a match, three browsers through a local relay: the password in the
// menu, the bomb loaded and dropped with the ordinary keys, the warning on the other side, the
// burst in the same place for both, everyone inside the radius dead and the bomber alive, the
// zones and score, and what somebody finds who joins afterwards. Saves screenshots.
//
// Then one in a singleplayer world others have joined with PvP off, where it must not kill them.
//
//   RELAY=ws://localhost:8787 node tests/e2e/nuke.mjs [match|coop]
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..'), out = join(here, 'out');
mkdirSync(out, { recursive: true });
const relayWs = process.env.RELAY ?? 'ws://localhost:8787';
if (!(await fetch(relayWs.replace(/^ws/, 'http') + '/').then((r) => r.ok, () => false))) {
  console.log('FAIL  relay not running: start it with `npm run dev` in relay/');
  process.exit(1);
}
process.env.VITE_RELAY_URL = relayWs;
const server = await createServer({ root, logLevel: 'error', server: { port: 5217, strictPort: false } });
await server.listen();
const code = Array.from({ length: 7 }, () => '23456789ABCDEFGHJKMNPQRSTVWXYZ'[Math.floor(Math.random() * 30)]).join('');
const url = `${server.resolvedUrls.local[0]}?mp=DOM-${code.slice(0, 4)}-${code.slice(4)}&quality=low&hour=11&weather=clear`;
const browser = await launch();
let failed = false;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failed = true;
};

const part = process.argv[2];

async function player(name, extra, at = url) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.addInitScript((n) => localStorage.setItem('helisim.settings.v1', JSON.stringify({ callsign: n, quality: 'low' })), name);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.location().url) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e.stack ?? e)));
  await page.goto(at + extra);
  await page.waitForFunction(() => window.__game?.ready && window.__net()?.client.status === 'online', null, { timeout: 90000 });
  return { page, errors, wait: (fn, ms = 15000, arg) => page.waitForFunction(fn, arg, { timeout: ms, polling: 40 }), run: (fn, arg) => page.evaluate(fn, arg), snap: (n) => page.screenshot({ path: join(out, `nuke-${n}.png`) }) };
}

if (part !== 'coop') try {
  const [a, b] = await Promise.all([player('Alpha', ''), player('Bravo', '&autostart=1&aircraft=rifleman')]);
  await b.run(() => { const g = window.__game; window.__net().setTeam(1); g.deploy(g.aircraft, g.findSpawn()); });
  await b.wait(() => window.__game.ready && window.__game.mode === 'fly', 30000);
  await a.run(() => window.__net().setTeam(0));

  // ---- The menu
  const P = a.page;
  await P.locator('#tab-hangar').click();
  await P.locator('.card[data-id="b52"]').click();
  await P.waitForTimeout(700);
  await P.locator('.special').scrollIntoViewIfNeeded();
  await a.snap('1-locked');
  await P.fill('#nuke-password', 'Claudeontop');
  await P.locator('.special .btn').click();
  check((await P.textContent('#nuke-password-error')) === 'Wrong password' && !(await a.run(() => window.__game.combat.nuke)), 'the wrong password is refused');
  await P.fill('#nuke-password', 'Qwennotsobad');
  await P.keyboard.press('Enter');
  await P.waitForSelector('.special.on');
  await P.waitForTimeout(700);
  await P.locator('.special').scrollIntoViewIfNeeded();
  await a.snap('2-loaded');
  check(await a.run(() => window.__game.combat.loadout.bombs.some((q) => q.kind === 'nuke')), 'the right one unlocks it and puts it aboard');
  check(!(await P.evaluate(() => Object.values(localStorage).join())).includes('nuke'), 'nothing of it is saved');
  await P.locator('.special .btn').click();
  check(!(await a.run(() => window.__game.combat.loadout.bombs.some((q) => q.kind === 'nuke'))), 'it comes off again');
  await P.locator('.special .btn').click();
  await P.locator('.btn.fly').first().evaluate((n) => n.click());
  await a.wait(() => window.__game.mode === 'fly' && window.__game.ready && !window.__game.hangar.launching, 40000);

  // ---- The drop
  await a.wait(() => [...window.__net().peers.values()].some((q) => q.shown), 20000);
  for (let i = 0; i < 3; i++) { await P.keyboard.press('KeyT'); await P.waitForTimeout(150); }
  const sel = await a.run(() => { const g = window.__game, c = g.combat; return { kind: c.loadout.bombs[c.bombType].kind, y: Math.round(g.sim.body.pos.y), d: Math.round(Math.hypot(g.sim.body.pos.x, g.sim.body.pos.z)) }; });
  check(sel.kind === 'nuke', 'the ammo key steps round to it', JSON.stringify(sel));
  await P.waitForTimeout(900);
  await a.snap('3-sight');
  await P.keyboard.press('KeyY');
  await a.wait(() => !!window.__game.nukes.bomb, 6000);
  await b.wait(() => !!window.__game.nukes.bomb, 6000);
  const [fa, fb] = await Promise.all([a, b].map((p) => p.run(() => { const q = window.__game.nukes.bomb; return { x: q.at.x, z: q.at.z, left: q.left, mine: q.mine }; })));
  check(fa.mine && !fb.mine && Math.hypot(fa.x - fb.x, fa.z - fb.z) < 60 && Math.abs(fa.left - fb.left) < 1.5, 'the bomb falls in both games, to the same place', JSON.stringify([fa, fb]));
  await P.waitForTimeout(6000);
  await Promise.all([a.snap('4-bomber-warning'), b.snap('4-target-warning')]);
  check(await b.page.locator('.nuke-card.deadly').isVisible(), 'the other side is warned that they are inside it', await b.page.locator('.nuke-card').innerText().then((t) => t.replace(/\n/g, ' | ')));

  // ---- The burst
  const before = await b.run(() => window.__game.sim.body.destroyed);
  await a.wait(() => window.__game.nukes.blasts.length === 1, 90000);
  await b.wait(() => window.__game.nukes.blasts.length === 1, 6000);
  await b.page.waitForTimeout(400);
  await Promise.all([a.snap('5-bomber-burst'), b.snap('5-target-burst')]);
  const [qa, qb] = await Promise.all([a, b].map((p) => p.run(() => { const q = window.__game.nukes.blasts[0]; return { x: q.x, z: q.z, t: q.t }; })));
  check(qa.x === qb.x && qa.z === qb.z && Math.abs(qa.t - qb.t) < 1.5, 'it bursts in the same place for both', JSON.stringify([qa, qb]));
  await b.wait(() => window.__game.sim.body.destroyed, 45000);
  check(!before, 'the soldier dies when the shock gets there', await b.run(() => { const q = window.__game.nukes.blasts[0], p = window.__game.sim.body.pos; return `${Math.round(Math.hypot(p.x - q.x, p.z - q.z))} m out, ${q.t.toFixed(1)} s after`; }));
  await a.wait(() => window.__game.match.state.scores[0] >= 80, 8000);
  const m = await a.run(() => { const s = window.__game.match.state; return { scores: [...s.scores], owners: [...s.owners] }; });
  check(m.owners.every((o) => o === -1), 'every zone is neutral and the bonus is counted', JSON.stringify(m));
  await b.wait(() => window.__game.match.state.scores[0] >= 80, 8000);
  check(true, 'and the score reaches the other side');

  // ---- After it
  await a.page.waitForTimeout(12000);
  await a.snap('6-bomber-cloud');
  const run = await a.run(() => { const q = window.__game.nukes.blasts[0], p = window.__game.sim.body; return { d: Math.round(Math.hypot(p.pos.x - q.x, p.pos.z - q.z)), dead: p.destroyed, hold: window.__game.nukes.hold() }; });
  check(/Next B53/.test(run.hold ?? ''), 'the next one has to wait', run.hold);
  const c = await player('Charlie', '&autostart=1&aircraft=medium');
  await c.wait(() => window.__game.nukes.blasts.length === 1, 10000);
  const late = await c.run(() => { const g = window.__game, q = g.nukes.blasts[0]; return { old: q.old, x: q.x, z: q.z, dig: g.env.ground(q.x, q.z), dead: g.sim.body.destroyed }; });
  check(late.old && late.x === qa.x && late.z === qa.z && !late.dead, 'somebody who joins afterwards finds it done, and lives', JSON.stringify(late));
  await c.page.waitForTimeout(3000);
  await c.snap('7-late');
  await b.page.getByRole('button', { name: 'Respawn' }).click();
  await b.wait(() => window.__game.mode === 'fly' && !window.__game.sim.body.destroyed, 30000).then(() => check(true, 'the dead come back to fight on'), () => check(false, 'the dead come back to fight on'));
  await b.snap('8-respawn');
  await a.wait(() => window.__game.nukes.blasts[0].shock > 26000 || window.__game.sim.body.destroyed, 60000);
  const end = await a.run(() => { const q = window.__game.nukes.blasts[0], p = window.__game.sim.body; return { d: Math.round(Math.hypot(p.pos.x - q.x, p.pos.z - q.z)), dead: p.destroyed }; });
  check(!end.dead && end.d > 14500, 'the bomber that flew straight on lives', JSON.stringify(end));
  for (const [n, p] of [['Alpha', a], ['Bravo', b], ['Charlie', c]]) check(p.errors.length === 0, `no errors for ${n}`, p.errors.slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'ran to the end', String(e.stack ?? e));
}
if (part !== 'match') try {
  const world = url.replace('mp=DOM-', 'mp=COOP-');
  const [a, b] = await Promise.all([player('Alpha', '&autostart=1&aircraft=medium', world), player('Bravo', '&autostart=1&aircraft=rifleman', world)]);
  await a.wait(() => window.__net().peers.size === 1, 20000);
  // Alpha is out of the way in the hangar; the bomb goes off 4 km from Bravo.
  const to = await b.run(() => { const p = window.__game.sim.body.pos; return { x: p.x + 4000, z: p.z }; });
  await a.run((to) => { const g = window.__game; g.setMode('menu'); g.nukes.drop({ x: to.x, y: g.env.ground(to.x, to.z) + 900, z: to.z, vx: 0, vy: 0, vz: 0 }); }, to);
  await b.wait(() => !!window.__game.nukes.bomb, 6000);
  await b.page.waitForTimeout(1500);
  await b.snap('coop-warning');
  check(/cannot hurt you/.test(await b.page.locator('.nuke-card').innerText()), 'with PvP off, the warning says so');
  await b.wait(() => (window.__game.nukes.blasts[0]?.shock ?? 0) > 6000, 90000);
  const end = await b.run(() => { const g = window.__game, q = g.nukes.blasts[0]; return { dead: g.sim.body.destroyed, met: q.met, left: +g.nukes.left(q.x + 5000, q.z).toFixed(2) }; });
  check(!end.dead && end.met && end.left < 0.2, 'and the blast flattens the country but not the other player', JSON.stringify(end));
  for (const [n, p] of [['Alpha', a], ['Bravo', b]]) check(p.errors.length === 0, `no errors for ${n} in co-op`, p.errors.slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'ran the co-op part to the end', String(e.stack ?? e));
}
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
