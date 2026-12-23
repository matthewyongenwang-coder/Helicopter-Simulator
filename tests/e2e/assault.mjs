// Squads attacking a compound by themselves, end to end: a squad flown into the middle of one and let
// out with the I key opens fire at once and fights on until it falls; another put down outside walks in.
// Saves screenshots.
//
//   node tests/e2e/assault.mjs           both
//   node tests/e2e/assault.mjs inside    one of them (inside or outside)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';

const only = process.argv[2];
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const server = await createServer({ root: join(here, '..', '..'), logLevel: 'error', server: { port: 5200, strictPort: false } });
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
  const wait = (fn, ms = 20000, arg) => page.waitForFunction(fn, arg, { timeout: ms, polling: 50 });

  for (const way of ['inside', 'outside']) {
    if (only && only !== way) continue;
    const snap = (name) => page.screenshot({ path: join(out, `assault-${way}-${name}.png`) });
    await page.goto(`${server.resolvedUrls.local[0]}?seed=K7M2-QX9&quality=medium&autostart=1&hour=10&weather=clear&aircraft=utility`);
    await wait(() => window.__game?.ready && window.__game.transport.status.press === 'in', 90000);
    await page.keyboard.press('KeyI');
    await wait(() => window.__game.transport.aboard.length === 1);
    // The flight there is another test's, and so is being shot at: over to the nearest compound, unhurt.
    const site = await page.evaluate(async (way) => {
      const g = window.__game, b = g.sim.body;
      const c = [...g.combat.active].sort((p, q) => p.dist - q.dist)[0], s = c.site;
      window.__c = c;
      window.__said = [];
      const take = g.assault.takeEvents.bind(g.assault);
      g.assault.takeEvents = () => { const e = take(); window.__said.push(...e); return e; };
      // The emptiest spot: between the buildings, or on level ground outside with a way in on foot.
      let at = null, best = 0;
      for (let k = 0; k < 400; k++) {
        const a = k * 2.4, r = way === 'inside' ? s.half * 0.95 * Math.sqrt(k / 400) : s.half + 210 + k * 0.4;
        const x = s.x + Math.sin(a) * r, z = s.z + Math.cos(a) * r, y = g.world.height(x, z);
        let clear = 40;
        for (const p of s.parts) clear = Math.min(clear, Math.hypot(p.x - x, p.z - z) - Math.max(p.type?.hx ?? 5, 5));
        for (const w of s.walls) clear = Math.min(clear, Math.hypot(w.x - x, w.z - z) - w.len / 2);
        g.env.colliders.near(x, y, z, 14, () => (clear = 0));
        for (let i = 0; i < 8; i++) clear -= Math.max(0, Math.abs(g.world.height(x + Math.cos(i) * 9, z + Math.sin(i) * 9) - y) - 0.7) * 4;
        if (clear > best) [best, at] = [clear, { x, z }];
      }
      const adv = g.sim.advance.bind(g.sim);
      let left = 4;
      const go = (up) => {
        b.pos.set(at.x, Math.max(0, g.env.ground(at.x, at.z)) + b.restHeight + up, at.z);
        b.q.setFromHPR(b.att.heading, 0, 0);
        b.vel.set(0, 0, 0);
        b.omega.set(0, 0, 0);
      };
      g.sim.advance = (dt) => { adv(dt); left -= dt; b.health = 1; if (left > 0) go(40); else if (left > -1) go(0.3); };
      return { ...at, half: s.half, clear: best, name: s.name, hp: c.hp, d: Math.hypot(at.x - s.x, at.z - s.z) };
    }, way);
    // Over there and down, not still at home or held above the place.
    await wait(() => { const g = window.__game, s = window.__c.site, b = g.sim.body; return g.transport.status.press === 'out' && b.tel.onGround && Math.hypot(b.pos.x - s.x, b.pos.z - s.z) < 600; }, 30000);
    // Set down out of nowhere, the ground there may still be on its way.
    await page.waitForTimeout(800);
    await page.keyboard.press('KeyI');
    await wait(() => window.__game.squads.squads.some((q) => q.team === 0 && Math.hypot(q.x - window.__c.site.x, q.z - window.__c.site.z) < 500));
    await page.evaluate(() => { const g = window.__game; window.__q = g.squads.squads.find((q) => q.team === 0 && Math.hypot(q.x - window.__c.site.x, q.z - window.__c.site.z) < 500); window.__t = g.combat.time; });
    await wait(() => !window.__q.ride);
    // Look at them from behind, at whatever they face.
    const behind = (d, up) => page.evaluate(([d, up]) => {
      const g = window.__game, q = window.__q, t = q.target ?? window.__c.site, l = Math.hypot(t.x - q.x, t.z - q.z) || 1;
      const x = q.x - ((t.x - q.x) / l) * d + (t.z - q.z) / l * 4, z = q.z - ((t.z - q.z) / l) * d - (t.x - q.x) / l * 4;
      g.debugCam = { x, y: g.env.ground(x, z) + up, z, tx: q.x + ((t.x - q.x) / l) * 10, ty: q.y + 1.2, tz: q.z + ((t.z - q.z) / l) * 10 };
    }, [d, up]);
    if (way === 'inside') await wait(() => window.__q.target, 8000);
    else await wait(() => window.__q.state === 'move', 25000);
    const started = await page.evaluate(() => ({ s: +(window.__game.combat.time - window.__t).toFixed(1) }));
    check(true, way === 'inside' ? 'let out in the middle, they open fire by themselves' : 'let out outside, they set off for it', JSON.stringify({ ...site, ...started }));
    await page.waitForTimeout(1500);
    await snap('hud');
    await behind(15, 4.5);
    await page.waitForTimeout(400);
    await snap('go');
    // The garrison is another test's: this squad must live to see it through.
    await page.evaluate(() => { const q = window.__q, kill = window.__game.squads.kill.bind(window.__game.squads); window.__game.squads.kill = (o, ...a) => o !== q && kill(o, ...a); });
    // Inside, the guns may have the helicopter nearer to them than the squad.
    if (way === 'outside') {
      await wait(() => window.__c.parts.some((k) => k.squad === window.__q.id && k.flash < 0.2), 90000);
      check(true, "the compound's guns fire at them");
    }
    await wait(() => window.__c.parts.some((k) => k.dead), 150000);
    check(true, 'a gun or building is taken out', await page.evaluate(() => window.__c.parts.filter((k) => k.dead).map((k) => k.type.name).join(', ')));
    if (way === 'inside') {
      await wait(() => window.__q.target && window.__q.state === 'hold', 60000);
      await page.waitForTimeout(1200);
      await behind(14, 4);
      await page.waitForTimeout(250);
      await snap('fight');
      await wait(() => window.__c.destroyed, 240000);
      const t = await page.evaluate(() => Math.round(window.__game.combat.time - window.__t));
      check(true, 'the compound falls to the squad alone', `${t} s`);
      await page.evaluate(() => { window.__game.debugCam = null; });
      await page.waitForTimeout(600);
      await snap('won');
    } else {
      const d = await page.evaluate(() => Math.round(Math.hypot(window.__q.x - window.__c.site.x, window.__q.z - window.__c.site.z)));
      check(d < site.d - 60, 'they went in on foot', `${Math.round(site.d)} m to ${d} m`);
      }
    const said = await page.evaluate(() => window.__said.map((e) => `${e.type} ${e.name}`));
    check(said.length === 1 && said[0] === `attacking ${site.name}`, 'the player is told once', said.join());
  }
  check(errors.length === 0, 'no console errors', errors.slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'finished', String(e.stack ?? e).split('\n').filter((l) => /Error|assault\.mjs/.test(l)).join(' ') + ' ' + JSON.stringify(await browser.contexts()[0]?.pages()[0]?.evaluate(() => { const g = window.__game, S = g.transport.status, b = g.sim.body; return { ...S, ev: window.__said, dead: b.destroyed, ground: b.tel.onGround, speed: b.vel.len(), ours: g.squads.squads.filter((q) => q.team === 0).map((q) => [q.state, q.alive]) }; }).catch(() => null)));
} finally {
  await browser.close();
  await server.close();
}
console.log(failed ? 'FAILED' : 'all passed');
process.exit(failed ? 1 : 0);
