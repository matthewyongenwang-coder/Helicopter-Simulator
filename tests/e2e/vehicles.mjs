// The newest vehicles in the running game, on the keyboard: each does the one thing it is for.
// Saves screenshots to tests/e2e/out/.
//
//   node tests/e2e/vehicles.mjs            all of them
//   node tests/e2e/vehicles.mjs lav        one (a10, lav)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';

const only = process.argv[2];
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const server = await createServer({ root: join(here, '..', '..'), logLevel: 'error', server: { port: 5243, strictPort: false } });
await server.listen();
const browser = await launch();
let failed = false;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failed = true;
};

/** One vehicle in a page of its own. */
async function open(id, extra = '') {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => (m.type() === 'error' || /shader|program/i.test(m.text())) && !/favicon/.test(m.location().url) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${server.resolvedUrls.local[0]}?seed=K7M2-QX9&quality=medium&autostart=1&hour=10&weather=clear&aircraft=${id}${extra}`);
  await page.waitForFunction(() => window.__game?.ready, null, { timeout: 90000 });
  check((await page.evaluate(() => window.__game.aircraft.id)) === id, `${id}: starts`);
  return {
    page,
    snap: (name) => page.screenshot({ path: join(out, `vehicles-${id}-${name}.png`) }),
    wait: (fn, ms = 20000, arg) => page.waitForFunction(fn, arg, { timeout: ms, polling: 50 }),
    /** Look at it from outside: metres away, up, and round from its nose. */
    look: (d, up, side) => page.evaluate(([d, up, side]) => {
      // It goes along with the vehicle.
      const g = window.__game, p = () => g.renderPos, a = () => g.sim.body.att.heading + side;
      g.debugCam = {
        get x() { return p().x + Math.sin(a()) * d; }, get y() { return p().y + up; }, get z() { return p().z - Math.cos(a()) * d; },
        get tx() { return p().x; }, get ty() { return p().y; }, get tz() { return p().z; },
      };
    }, [d, up, side]),
    free: () => page.evaluate(() => { window.__game.debugCam = null; }),
    /** Put it down somewhere, facing a way, standing still. */
    put: (at) => page.evaluate((at) => {
      const g = window.__game, b = g.sim.body, adv = g.sim.advance.bind(g.sim);
      g.sim.advance = (dt) => {
        b.pos.set(at.x, at.y ?? Math.max(0, g.env.ground(at.x, at.z)) + b.restHeight + 0.3, at.z);
        b.q.setFromHPR(at.heading, at.pitch ?? 0, 0);
        const v = at.speed ?? 0, cp = Math.cos(at.pitch ?? 0);
        b.vel.set(Math.sin(at.heading) * v * cp, Math.sin(at.pitch ?? 0) * v, -Math.cos(at.heading) * v * cp);
        b.omega.set(0, 0, 0);
        g.sim.advance = adv;
        return adv(dt);
      };
    }, at),
    close: async () => {
      check(errors.length === 0, `${id}: no errors in the page`, errors.slice(0, 3).join(' | '));
      await page.close();
    },
  };
}

const RUNS = {
  async a10() {
    const t = await open('a10');
    const s = await t.page.evaluate(() => {
      const g = window.__game, b = g.sim.body;
      return { gun: g.combat.loadout.gun.name, ammo: g.combat.gunAmmo, bombs: g.combat.bombStock[0], msl: g.combat.missilesLeft, y: b.pos.y };
    });
    check(s.ammo > 1000 && s.msl === 4 && s.bombs === 6, 'a10: cannon, missiles and bombs aboard', JSON.stringify(s));
    await t.put({ x: 0, z: 0, y: 420, heading: 0.6, speed: 160 });
    await t.page.waitForTimeout(900);
    await t.look(17, 4, 0.75);
    await t.page.waitForTimeout(300);
    await t.snap('outside');
    await t.free();
    await t.page.mouse.click(640, 300);
    const before = await t.page.evaluate(() => window.__game.combat.gunAmmo);
    await t.page.keyboard.down('KeyF');
    await t.page.mouse.down();
    await t.page.waitForTimeout(900);
    await t.snap('firing');
    await t.page.mouse.up();
    await t.page.keyboard.up('KeyF');
    const shot = before - (await t.page.evaluate(() => window.__game.combat.gunAmmo));
    check(shot > 20, 'a10: the cannon fires', `${shot} rounds`);
    check(await t.page.evaluate(() => !window.__game.sim.body.destroyed), 'a10: still flying');
    await t.close();
  },

  async lav() {
    /** A lake or river shore: dry ground with deep water 60 m on, and the way to face. */
    const shore = () => {
      const g = window.__game, w = g.world, h = g.lastPad;
      for (let r = 200; r < 9000; r += 60) for (let k = 0; k < 48; k++) {
        const a = (k / 48) * Math.PI * 2, x = h.x + Math.cos(a) * r, z = h.z + Math.sin(a) * r;
        const y = w.height(x, z);
        if (y < 1 || y > 6 || w.density(x, z) > 0.02) continue;
        for (let q = 0; q < 12; q++) {
          const H = (q / 12) * Math.PI * 2, at = (d) => w.height(x + Math.sin(H) * d, z - Math.cos(H) * d);
          let ok = at(60) < -2.5 && at(90) < -2.5 && at(120) < -2.5;
          for (let d = 0; ok && d < 60; d += 5) ok = Math.abs(at(d + 5) - at(d)) < 1.6;
          if (ok) return { x, z, heading: H };
        }
      }
      return null;
    };
    const t = await open('lav');
    const at = await t.page.evaluate(shore);
    check(!!at, 'lav: found a shore', JSON.stringify(at));
    await t.look(10, 3, 0.8);
    await t.snap('base');
    await t.free();
    await t.put(at);
    await t.page.waitForTimeout(2500);
    await t.page.keyboard.down('KeyW');
    await t.wait(() => window.__game.sim.body.afloat, 30000);
    await t.page.waitForTimeout(3500);
    await t.snap('chase');
    await t.look(11, 3.2, 0.9);
    await t.page.waitForTimeout(150);
    await t.snap('swimming');
    await t.look(10, 3, 2.6);
    await t.page.waitForTimeout(150);
    await t.snap('stern');
    await t.free();
    const s = await t.page.evaluate(() => {
      const b = window.__game.sim.body;
      return { afloat: b.afloat, dead: b.destroyed, y: +b.pos.y.toFixed(2), kmh: Math.round(b.tel.groundSpeed * 3.6), pill: [...document.querySelectorAll('.pill')].map((e) => e.textContent) };
    });
    check(s.afloat && !s.dead && s.kmh > 15, 'lav: swims', JSON.stringify(s));
    check(s.pill.includes('Swimming'), 'lav: the HUD says so');
    await t.page.keyboard.up('KeyW');
    await t.close();
    const m = await open('mbt');
    await m.put(at);
    await m.page.waitForTimeout(1500);
    await m.page.keyboard.down('KeyW');
    await m.wait(() => window.__game.sim.body.destroyed, 30000);
    check((await m.page.evaluate(() => window.__game.sim.body.destroyedReason)) === 'Drowned', 'mbt: drowns in the same water');
    await m.snap('drowned');
    await m.close();
  },
};

try {
  // Each in a page of its own, one after another: they share the graphics card.
  for (const [id, run] of Object.entries(RUNS)) if (!only || only === id) await run();
} catch (e) {
  check(false, 'the script ran to the end', String(e));
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
