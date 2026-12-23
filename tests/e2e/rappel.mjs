// Ropes, captures and rescues end to end: take off with a squad, hover on the autohover and send them
// down ropes with the I key (the Mule, then the Atlas); put a squad down ropes into a compound that has
// fallen and see it take the place; fetch a stranded squad and bring it to a supply point.
// Saves screenshots of each step.
//
//   node tests/e2e/rappel.mjs           everything
//   node tests/e2e/rappel.mjs ropes     one part (ropes, atlas, capture or rescue)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';

const only = process.argv[2];
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const server = await createServer({ root: join(here, '..', '..'), logLevel: 'error', server: { port: 5201, strictPort: false } });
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
  const snap = (name) => page.screenshot({ path: join(out, `rappel-${name}.png`) });
  const wait = (fn, ms = 20000, arg) => page.waitForFunction(fn, arg, { timeout: ms, polling: 30 });
  /** From outside: metres away, up, and round from the nose; aimed this far below the helicopter. */
  const look = (d, up, side, below = 8) => page.evaluate(([d, up, side, below]) => {
    const g = window.__game, b = g.sim.body, a = b.att.heading + side;
    g.debugCam = { x: b.pos.x + Math.sin(a) * d, y: b.pos.y + up, z: b.pos.z - Math.cos(a) * d, tx: b.pos.x, ty: b.pos.y - below, tz: b.pos.z };
  }, [d, up, side, below]);
  const free = () => page.evaluate(() => { window.__game.debugCam = null; });
  const said = (type) => page.evaluate((t) => window.__said.some((e) => e.type === t), type);
  const start = async (id) => {
    await page.goto(`${server.resolvedUrls.local[0]}?seed=K7M2-QX9&quality=medium&autostart=1&hour=10&weather=clear&aircraft=${id}`);
    await wait(() => window.__game?.ready && window.__game.transport.status.press === 'in', 90000);
    await page.evaluate(() => {
      const g = window.__game;
      window.__said = [];
      const take = g.transport.takeEvents.bind(g.transport), hold = g.holds.takeEvents.bind(g.holds), save = g.rescues.takeEvents.bind(g.rescues), go = g.assault.takeEvents.bind(g.assault);
      const note = (f) => () => { const e = f(); window.__said.push(...e); return e; };
      g.transport.takeEvents = note(take);
      g.holds.takeEvents = note(hold);
      g.rescues.takeEvents = note(save);
      g.assault.takeEvents = note(go);
      // Carry the helicopter somewhere (the flying is another test's) and keep it there, `up` metres above the ground, until told otherwise.
      const adv = g.sim.advance.bind(g.sim), b = g.sim.body;
      window.__hold = null;
      g.sim.advance = (dt) => {
        adv(dt);
        const at = window.__hold;
        if (!at) return;
        b.health = 1;
        b.pos.set(at.x, Math.max(0, g.world.height(at.x, at.z)) + b.restHeight + at.up, at.z);
        b.q.setFromHPR(b.att.heading, 0, 0);
        b.vel.set(0, 0, 0);
        b.omega.set(0, 0, 0);
      };
    });
  };
  const board = async () => {
    await page.keyboard.press('KeyI');
    await wait(() => window.__game.transport.aboard.length === 1);
  };
  const hold = (at) => page.evaluate((at) => { window.__hold = at; }, at);
  const release = async () => {
    await page.evaluate(() => { window.__hold.up = 0.3; });
    await page.waitForTimeout(150);
    await page.evaluate(() => { window.__hold = null; });
    await wait(() => window.__game.sim.body.tel.onGround && window.__game.sim.body.vel.len() < 0.3, 15000);
  };

  if (!only || only === 'ropes') {
    await start('utility');
    await board();
    // Take off for real, and let the autohover hold it.
    if (!(await page.evaluate(() => window.__game.sim.body.tel.onGround && window.__game.transport.status.press === 'out'))) check(false, 'on the pad with a squad aboard');
    await page.keyboard.press('KeyJ');
    await wait(() => window.__game.sim.body.tel.rotorRpm >= 0.95, 60000);
    await page.keyboard.down('Space');
    await wait(() => window.__game.sim.body.tel.radarAlt > 6, 60000);
    await page.keyboard.up('Space');
    await page.keyboard.press('KeyX');
    await wait(() => window.__game.transport.status.rope, 30000);
    const at = await page.evaluate(() => ({ up: +window.__game.transport.status.height.toFixed(1), squads: window.__game.squads.squads.length }));
    check(at.up > 3 && at.up < 30, 'after taking off, a steady hover offers the ropes', `${at.up} m`);
    await page.waitForTimeout(400);
    await snap('prompt');
    await look(21, 2, 2.2, at.up * 0.45);
    await page.keyboard.press('KeyI');
    await wait(() => { const q = window.__game.squads.squads.find((o) => o.ride?.down); return q && [1, 2, 4, 8, 16, 32].filter((k) => q.roped & k).length >= 2; });
    await page.waitForTimeout(250);
    await snap('ropes');
    await free();
    await wait(() => window.__game.transport.status.moving?.done >= 2);
    await snap('hud');
    await wait(() => window.__game.transport.aboard.length === 0 && !window.__game.transport.status.moving);
    await look(24, 4, 2.2, at.up * 0.6);
    await page.waitForTimeout(5500);
    await snap('down');
    const end = await page.evaluate(() => { const g = window.__game, b = g.sim.body; return { air: !b.tel.onGround, ok: !b.destroyed, cargo: b.cargo, ropes: g.transport.ropes.length, squads: g.squads.squads.length, all: g.squads.squads.every((q) => q.alive === 63 && !q.roped && !q.inside) }; });
    check(end.air && end.ok && end.cargo === 0 && end.ropes === 0 && end.squads === at.squads + 1 && end.all, 'all six slide down and form up, without it landing', JSON.stringify(end));
    await free();
  }

  if (!only || only === 'atlas') {
    await start('heavy');
    await board();
    const p = await page.evaluate(() => { const b = window.__game.sim.body.pos; return { x: b.x, z: b.z }; });
    await hold({ ...p, up: 18 });
    await wait(() => window.__game.transport.status.rope);
    await look(24, 1, 2.6, 9);
    await page.keyboard.press('KeyI');
    await wait(() => { const q = window.__game.squads.squads.find((o) => o.ride?.down); return q && [1, 2, 4, 8, 16, 32].filter((k) => q.roped & k).length >= 3; });
    await page.waitForTimeout(150);
    await snap('atlas');
    // Off before they are all out: the rest stay in.
    await page.evaluate(() => { const g = window.__game, h = window.__hold; let v = 0; window.__off = setInterval(() => { v = Math.min(9, v + 1); }, 50); const set = g.sim.body.vel.set.bind(g.sim.body.vel); g.sim.body.vel.set = (x, y, z) => { h.x += v * 0.016; set(x + (window.__hold ? v : 0), y, z); }; });
    await wait(() => window.__said.some((e) => e.type === 'cut'));
    const cut = await page.evaluate(() => { const g = window.__game; return { left: g.transport.status.aboard, down: g.squads.squads.filter((q) => q.team === 0).map((q) => [1, 2, 4, 8, 16, 32].filter((k) => q.alive & k).length) }; });
    check(cut.left.length === 1 && cut.left[0] > 0 && cut.down.some((n) => n + cut.left[0] === 6), 'Atlas: flying off lets the ropes go and keeps the rest aboard', JSON.stringify(cut));
    await page.waitForTimeout(300);
    await snap('cut');
    await free();
  }

  if (!only || only === 'capture') {
    await start('utility');
    await board();
    const site = await page.evaluate(() => {
      const g = window.__game, c = [...g.combat.active].sort((p, q) => p.dist - q.dist)[0], s = c.site;
      window.__c = c;
      let at = null, best = 0;
      for (let k = 0; k < 400; k++) {
        const a = k * 2.4, r = s.half * 0.9 * Math.sqrt(k / 400), x = s.x + Math.sin(a) * r, z = s.z + Math.cos(a) * r;
        let clear = 40;
        for (const p of s.parts) clear = Math.min(clear, Math.hypot(p.x - x, p.z - z) - 7);
        if (clear > best) [best, at] = [clear, { x, z }];
      }
      return { ...at, name: s.name };
    });
    await hold({ x: site.x, z: site.z, up: 22 });
    // Bringing it down is the combat test's; the garrison is the firefight test's.
    await page.waitForTimeout(3000);
    await page.evaluate(() => {
      const g = window.__game;
      g.combat.destroyCompound(window.__c);
      setInterval(() => { for (const q of g.squads.squads) if (q.team === 1) q.alive = 0; }, 100);
    });
    await wait(() => window.__game.transport.status.rope, 30000);
    await page.waitForTimeout(1500);
    await page.keyboard.press('KeyI');
    await wait(() => { const q = window.__game.squads.squads.find((o) => o.ride?.down); return q && q.roped && q.inside === 0; }, 25000);
    await look(30, 6, 0.8, 14);
    await page.waitForTimeout(150);
    await snap('compound');
    await free();
    await wait(() => window.__c.taking > 0.4, 60000);
    await page.waitForTimeout(200);
    await snap('capturing');
    await wait(() => window.__c.held, 60000);
    check(true, 'a squad roped into a fallen compound takes it', site.name);
    await page.waitForTimeout(500);
    const card = await page.evaluate(() => ({ status: document.querySelector('.target-card .status').textContent, on: document.querySelector('.target-card').classList.contains('on'), toast: document.querySelector('.toast').textContent, full: document.querySelector('.target-card .bar i').offsetWidth / document.querySelector('.target-card .bar').offsetWidth }));
    check(card.on && card.status === 'Captured' && card.toast.includes('captured') && card.full > 0.98, 'the card and message say so', JSON.stringify(card));
    await snap('captured');
    await page.evaluate(() => {
      const g = window.__game, f = window.__c.site.flag, x = f.x + 20, z = f.z + 14;
      g.debugCam = { x, y: g.world.height(x, z) + 5, z, tx: f.x, ty: f.y + 5, tz: f.z };
    });
    await page.waitForTimeout(400);
    await snap('flag');
    await page.evaluate(() => { window.__game.debugCam = null; window.__c.respawnAt = 0; window.__hold = { x: window.__c.site.x + 2500, z: window.__c.site.z, up: 300 }; });
    await page.waitForTimeout(2500);
    check(await page.evaluate(() => window.__c.destroyed && window.__c.held), 'it stays down while they hold it, with the player far away');
  }

  if (!only || only === 'rescue') {
    await start('utility');
    const home = await page.evaluate(() => ({ x: window.__game.sim.body.pos.x, z: window.__game.sim.body.pos.z }));
    await page.evaluate(() => { window.__game.rescues.timer = 0; });
    await wait(() => window.__game.rescues.status.call, 60000);
    await page.waitForTimeout(500);
    await snap('call');
    const c = await page.evaluate(() => { const g = window.__game, k = g.rescues.status.call; window.__q = g.squads.squads.find((q) => q.stranded); return { ...k, dist: Math.hypot(k.x - g.sim.body.pos.x, k.z - g.sim.body.pos.z) }; });
    check(c.men >= 3 && c.men <= 5 && c.dist > 2900 && c.dist < 6100, 'a squad needs fetching', `${c.men} soldiers, ${(c.dist / 1000).toFixed(1)} km`);
    // From a way off, facing it.
    await page.evaluate(([x, z]) => { const b = window.__game.sim.body; b.q.setFromHPR(Math.atan2(x - (x - 500), 0) , 0, 0); window.__hold = { x: x - 700, z, up: 90 }; }, [c.x, c.z]);
    await page.waitForTimeout(12000);
    await snap('smoke');
    const trees = await page.evaluate(([x, z]) => {
      const g = window.__game, t = { depth: 0, nx: 0, ny: 1, nz: 0 };
      let hit = 0;
      for (let r = 4; r <= 40; r += 4) for (let a = 0; a < 6.28; a += 3 / r) { const px = x + Math.sin(a) * r, pz = z + Math.cos(a) * r; if (g.env.collide(px, g.env.ground(px, pz) + 6, pz, 1.8, t)) hit++; }
      return hit;
    }, [c.x, c.z]);
    check(trees === 0, 'nothing stands in the way of a helicopter within 40 m', `${trees} touched`);
    await hold({ x: c.x - 14, z: c.z - 6, up: 12 });
    await page.waitForTimeout(3500);
    await release();
    await wait(() => window.__game.transport.status.press === 'in');
    await page.waitForTimeout(300);
    await snap('found');
    await page.keyboard.press('KeyI');
    await wait(() => window.__game.transport.aboard.length === 1);
    await page.waitForTimeout(300);
    check(await said('rescued'), 'picked up');
    await snap('aboard');
    await hold({ ...home, up: 15 });
    await page.waitForTimeout(3500);
    await release();
    await wait(() => window.__said.some((e) => e.type === 'delivered'), 20000);
    check(true, 'brought to a supply point, it is a rescue');
    await wait(() => window.__q.alive === 63, 20000);
    check(true, 'and the crew there bring them back to strength');
    await snap('rescued');
  }
  check(errors.length === 0, 'no console errors', errors.slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'finished', String(e.stack ?? e).split('\n').filter((l) => /Error|rappel\.mjs/.test(l)).join(' ') + ' ' + JSON.stringify(await browser.contexts()[0]?.pages()[0]?.evaluate(() => { const g = window.__game, S = g.transport.status, b = g.sim.body; return { ...S, said: window.__said, call: g.rescues.status.call, dead: b.destroyed, ground: b.tel.onGround, alt: b.tel.radarAlt, speed: b.vel.len() }; }).catch(() => null)));
  await browser.contexts()[0]?.pages()[0]?.screenshot({ path: join(out, 'rappel-failed.png') }).catch(() => {});
} finally {
  await browser.close();
  await server.close();
}
console.log(failed ? 'FAILED' : 'all passed');
process.exit(failed ? 1 : 0);
