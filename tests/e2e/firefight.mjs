// Soldiers fighting, end to end: a compound's garrison stands to and shoots at the player, two
// squads fight it out in the open, the player's fire and rockets do what they should, and none
// of it costs noticeable time. Saves screenshots.
//
//   node tests/e2e/firefight.mjs
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const server = await createServer({ root: join(here, '..', '..'), logLevel: 'error', server: { port: 5198, strictPort: false } });
await server.listen();
const browser = await launch();
let failed = false;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failed = true;
};
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => (m.type() === 'error' || /shader|program/i.test(m.text())) && !/favicon/.test(m.location().url) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${server.resolvedUrls.local[0]}?seed=K7M2-QX9&quality=medium&autostart=1&hour=10&weather=clear`);
  await page.waitForFunction(() => window.__game?.ready && window.__game.squads.squads.length === 2, null, { timeout: 90000 });
  const hideUi = await page.addStyleTag({ content: '#ui, #hud, #overlays, #menu { visibility: hidden !important; }' });
  const snap = async (name) => page.screenshot({ path: join(out, `fight-${name}.png`) });

  // Two squads in the open by the pad, 110 m apart. Count what happens in the event stream.
  await page.evaluate(() => {
    const g = window.__game, h = g.squads.squads[0];
    window.__seen = {};
    const take = g.combat.takeEvents.bind(g.combat);
    g.combat.takeEvents = () => {
      const e = take();
      for (const x of e) window.__seen[x.type] = (window.__seen[x.type] ?? 0) + 1;
      return e;
    };
    // The first direction with open ground and a clear view.
    for (let a = 0; a < 6.28; a += 0.2) {
      const x = h.x + Math.sin(a) * 110, z = h.z - Math.cos(a) * 110;
      if (g.squads.nav.open(Math.floor(x / 4), Math.floor(z / 4)) !== 1) continue;
      const y = g.env.ground(x, z);
      if (!g.combat.sight(h.x, h.y + 1.5, h.z, x, y + 1, z)) continue;
      window.__foe = g.squads.add(1, x, z, a + Math.PI);
      break;
    }
    window.__mate = h;
  });
  await page.waitForFunction(() => window.__mate.target && window.__foe?.target, null, { timeout: 10000 });
  check(true, 'two squads see each other and open fire');
  await page.waitForTimeout(3500);
  const cam = (d, up, side, k = 0, who = '__mate') => page.evaluate(([d, up, side, k, who]) => {
    const g = window.__game, m = window[who].soldiers[k], a = m.heading + side;
    g.debugCam = { x: m.x + Math.sin(a) * d, y: m.y + up, z: m.z - Math.cos(a) * d, tx: m.x, ty: m.y + 1, tz: m.z };
  }, [d, up, side, k, who]);
  await cam(3.2, 1.6, 0.9); await page.waitForTimeout(150); await snap('aim');
  await cam(3, 1.5, 1.7, 1); await page.waitForTimeout(150); await snap('kneel');
  await cam(12, 3, 2.6); await page.waitForTimeout(150); await snap('line');
  await page.waitForFunction(() => window.__game.squads.fallen.length > 0, null, { timeout: 40000 });
  check(true, 'someone is hit');
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    const g = window.__game, f = g.squads.fallen[0];
    g.debugCam = { x: f.x + 3, y: f.y + 2, z: f.z + 2.4, tx: f.x, ty: f.y + 0.3, tz: f.z };
  });
  await page.waitForTimeout(150);
  await snap('down');
  const shots = await page.evaluate(() => window.__seen);
  check(shots.enemyFire > 30 && shots.soldierDown > 0, 'rounds are fired', JSON.stringify(shots));
  check(await page.evaluate(() => window.__game.sim.body.health) === 1, 'their rounds do not hurt the player on the pad');

  // The player's blast on the enemy squad: through the real weapons path, and only them.
  const blast = await page.evaluate(() => {
    const g = window.__game, f = window.__foe;
    const mates = window.__mate.alive;
    g.combat.blast(f.x, f.y + 1, f.z, 2100, 24, true);
    return { foe: f.alive, same: window.__mate.alive === mates };
  });
  check(blast.foe === 0 && blast.same, 'a missile blast takes the enemy squad and spares the friendly one', JSON.stringify(blast));

  // To a compound: the garrison comes out and fires on a hovering helicopter.
  const site = await page.evaluate(() => {
    const g = window.__game, h = g.sim.body;
    const S = [...g.combat.compounds.values()].sort((a, b) => a.dist - b.dist)[0]?.site;
    if (!S) return null;
    g.debugCam = null;
    const y = S.y + 90;
    g.spawn(g.aircraft, { x: S.x + 210, z: S.z + 60, heading: 0, name: 'test' }, 90, 0);
    return { name: S.name, half: S.half, x: S.x, z: S.z, yaw: S.yaw, y };
  });
  check(!!site, 'there is a compound within reach', site?.name);
  await page.waitForFunction((s) => window.__game.ready && window.__game.squads.squads.some((q) => q.team === 1 && Math.hypot(q.x - s.x, q.z - s.z) < 200), site, { timeout: 60000 });
  check(true, 'its garrison stands to');
  await page.evaluate((s) => {
    const g = window.__game;
    // Hold the helicopter where it is, in plain view and proof against everything.
    const b = g.sim.body, at = { x: s.x + 210, y: s.y, z: s.z + 60 };
    window.__hits = {};
    b.takeHit = (a, why) => (window.__hits[why] = (window.__hits[why] ?? 0) + a);
    const adv = g.sim.advance.bind(g.sim);
    g.sim.advance = (dt) => { adv(dt); b.pos.set(at.x, at.y, at.z); b.vel.set(0, 0, 0); };
    window.__seen = {};
    // The guns are somebody else's test.
    for (const c of g.combat.active) for (const q of c.parts) if (q.type.weapon) { q.dead = true; q.hp = 0; }
    window.__foe = g.squads.squads.find((q) => q.team === 1 && Math.hypot(q.x - s.x, q.z - s.z) < 200);
  }, site);
  await page.waitForFunction(() => (window.__seen.enemyFire ?? 0) > 20, null, { timeout: 30000 }).catch(() => {});
  const g1 = await page.evaluate(() => ({ seen: window.__seen, hits: window.__hits }));
  check((g1.seen.enemyFire ?? 0) > 20, 'it fires at the helicopter', JSON.stringify(g1));
  await page.evaluate(() => {
    const g = window.__game, m = window.__foe.soldiers[0], p = g.renderPos, a = Math.atan2(p.x - m.x, -(p.z - m.z)) + 2.7;
    g.debugCam = { x: m.x + Math.sin(a) * 7, y: m.y + 1.4, z: m.z - Math.cos(a) * 7, tx: m.x + (p.x - m.x) * 0.1, ty: m.y + 6, tz: m.z + (p.z - m.z) * 0.1 };
  });
  await page.waitForTimeout(400);
  await snap('garrison');
  await hideUi.evaluate((e) => e.remove());
  await page.evaluate(() => { window.__game.debugCam = null; });
  await page.waitForTimeout(900);
  await snap('from-cockpit');

  // Eight squads in one fight: what it takes from a frame, combat's share of it included.
  const cost = await page.evaluate(async () => {
    const g = window.__game, S = g.squads, h = window.__foe;
    for (let k = 0; k < 7; k++) S.add(k & 1, h.x + (k & 1 ? 130 : 160), h.z - 40 + k * 14, 0);
    const F = g.squadFight, fu = F.update.bind(F), up = S.update.bind(S), vu = g.squadView.update.bind(g.squadView);
    const ms = [];
    let t = 0;
    F.update = (dt, p) => { const a = performance.now(); fu(dt, p); t = performance.now() - a; };
    S.update = (dt) => { const a = performance.now(); up(dt); t += performance.now() - a; };
    g.squadView.update = (dt, w) => { const a = performance.now(); vu(dt, w); ms.push(t + performance.now() - a); };
    await new Promise((r) => setTimeout(r, 8000));
    F.update = fu; S.update = up; g.squadView.update = vu;
    ms.sort((a, b) => a - b);
    return { squads: S.squads.length, bullets: g.combat.bullets.length, mean: ms.reduce((a, b) => a + b, 0) / ms.length, p99: ms[Math.floor(ms.length * 0.99)], max: ms[ms.length - 1], frame: g.frameMs };
  });
  check(cost.mean < 0.5, 'eight squads fighting take under 0.5 ms a frame', JSON.stringify(cost, (k, v) => (typeof v === 'number' ? +v.toFixed(3) : v)));
  check(errors.length === 0, 'no console errors', errors.slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'test ran to the end', String(e));
} finally {
  await browser.close();
  await server.close();
}
console.log(failed ? 'SOME CHECKS FAILED' : 'all passed');
process.exit(failed ? 1 : 0);
