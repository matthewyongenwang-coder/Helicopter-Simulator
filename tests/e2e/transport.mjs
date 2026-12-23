// Carrying squads end to end, on the keyboard: pick one up at the home pad in the Mule, fly it out,
// set it down, pick it up and bring it home; the same in the Atlas, and by road in the Bradley.
// Saves screenshots of each step.
//
//   node tests/e2e/transport.mjs            everything
//   node tests/e2e/transport.mjs utility    one vehicle (utility, heavy or ifv)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';

const only = process.argv[2];
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const server = await createServer({ root: join(here, '..', '..'), logLevel: 'error', server: { port: 5199, strictPort: false } });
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
  const snap = (name) => page.screenshot({ path: join(out, `transport-${name}.png`) });
  /** Everything the checks look at. */
  const state = () => page.evaluate(() => {
    const g = window.__game, S = g.transport.status, b = g.sim.body;
    return { ...S, near: S.near && Math.round(S.near.dist), cargo: b.cargo, mass: Math.round(b.tel.mass), squads: g.squads.squads.filter((q) => q.team === 0).length, ground: b.tel.onGround, dead: b.destroyed };
  });
  const wait = (fn, ms = 20000, arg) => page.waitForFunction(fn, arg, { timeout: ms, polling: 50 });
  /** Look at the vehicle from outside: metres away, up, and round from its nose. */
  const look = (d, up, side) => page.evaluate(([d, up, side]) => {
    const g = window.__game, b = g.sim.body, a = b.att.heading + side;
    g.debugCam = { x: b.pos.x + Math.sin(a) * d, y: b.pos.y + up, z: b.pos.z - Math.cos(a) * d, tx: b.pos.x, ty: b.pos.y - 0.3, tz: b.pos.z };
  }, [d, up, side]);
  const free = () => page.evaluate(() => { window.__game.debugCam = null; });
  /** Open ground some way off, flat enough to land on and known to the squads, and the vehicle put down there gently. */
  const setDown = async (from, to) => {
    const at = await page.evaluate(([from, to]) => {
      const g = window.__game, w = g.world, h = g.lastPad, flat = (x, z) => {
        const y = w.height(x, z);
        if (y < 3) return false;
        for (let k = 0; k < 16; k++) for (const r of [6, 14, 22]) if (Math.abs(w.height(x + Math.cos(k) * r, z + Math.sin(k) * r) - y) > 0.06 * r) return false;
        let n = 0;
        g.env.colliders.near(x, y, z, 26, () => n++);
        return n === 0;
      };
      for (let r = from; r < to; r += 20) for (let k = 0; k < 40; k++) {
        const x = h.x + Math.cos(k / 6.37) * r, z = h.z + Math.sin(k / 6.37) * r;
        if (flat(x, z)) return { x, z };
      }
      return null;
    }, [from, to]);
    if (!at) throw new Error('nowhere to land');
    await place(at);
    return at;
  };
  /** Carry the vehicle over (the flying is another test's) and let it settle there under its own weight. */
  const place = async (at) => {
    await page.evaluate((at) => {
      const g = window.__game, b = g.sim.body;
      const go = () => {
        const y = at.y ?? Math.max(0, g.env.ground(at.x, at.z));
        b.pos.set(at.x, y + b.restHeight + 0.4, at.z);
        b.q.setFromHPR(b.att.heading, 0, 0);
        b.vel.set(0, 0, 0);
        b.omega.set(0, 0, 0);
      };
      const adv = g.sim.advance.bind(g.sim);
      let left = 2.5;
      window.__placed = false;
      go();
      // High above while the place streams in, then down.
      g.sim.advance = (dt) => { adv(dt); left -= dt; if (left > 0) { go(); b.pos.y += 40; } else { go(); g.sim.advance = adv; window.__placed = true; } };
    }, at);
    await wait(([x, z]) => { const b = window.__game.sim.body; return window.__placed && b.pos.y < window.__game.env.ground(x, z) + b.restHeight + 1.5 && b.tel.onGround && b.vel.len() < 0.3; }, 25000, [at.x, at.z]);
    await page.waitForTimeout(900);
  };
  const start = async (id) => {
    await page.goto(`${server.resolvedUrls.local[0]}?seed=K7M2-QX9&quality=medium&autostart=1&hour=10&weather=clear&aircraft=${id}`);
    await wait(() => window.__game?.ready && window.__game.squads.squads.length === 2, 90000);
  };

  for (const [id, name] of [['utility', 'Mule'], ['heavy', 'Atlas']]) {
    if (only && only !== id) continue;
    await start(id);
    check((await page.evaluate(() => window.__game.aircraft.id)) === id, `the ${name} is on the home pad`);
    await wait(() => window.__game.transport.status.press === 'in');
    await page.waitForTimeout(400);
    await snap(`${id}-prompt`);
    const before = await state();
    await look(19, 6, id === 'heavy' ? 2.3 : 1.2);
    await page.keyboard.press('KeyI');
    await wait(() => window.__game.transport.status.moving?.done >= 2);
    await snap(`${id}-boarding`);
    await wait(() => window.__game.transport.aboard.length === 1);
    const on = await state();
    check(on.cargo === 600 && on.squads === before.squads - 1, `${name}: the waiting squad gets in`, JSON.stringify(on));
    await free();
    const home = await page.evaluate(() => ({ x: window.__game.sim.body.pos.x, z: window.__game.sim.body.pos.z, y: window.__game.lastPad.y }));
    await setDown(300, 900);
    const there = await state();
    check(there.aboard[0] === 6 && there.press === 'out', `${name}: landed in a field with them`, JSON.stringify(there));
    await snap(`${id}-field`);
    await look(19, 6, id === 'heavy' ? 2.3 : 1.2);
    await page.keyboard.press('KeyI');
    await wait(() => window.__game.transport.status.moving?.done >= 4);
    await snap(`${id}-out`);
    await wait(() => !window.__game.transport.status.moving);
    await page.waitForTimeout(4500);
    await snap(`${id}-formed`);
    await free();
    const off = await state();
    check(off.cargo === 0 && off.aboard.length === 0 && off.near !== null && off.near < 30, `${name}: they get out and form up beside it`, JSON.stringify(off));
    await page.keyboard.press('KeyI');
    await wait(() => window.__game.transport.aboard.length === 1);
    await place(home);
    await page.keyboard.press('KeyI');
    await wait(() => window.__game.transport.status.moving?.way === 'out');
    await wait(() => !window.__game.transport.status.moving);
    const back = await state();
    check(back.squads === before.squads && !back.dead, `${name}: picked up again and brought home`, JSON.stringify(back));
  }

  if (!only || only === 'ifv') {
  await start('ifv');
  const q0 = await page.evaluate(() => { const q = window.__game.squads.squads[0]; return { x: q.x, z: q.z }; });
  await place({ x: q0.x + 14, z: q0.z + 10 });
  await wait(() => window.__game.transport.status.press === 'in');
  await page.waitForTimeout(300);
  await snap('ifv-prompt');
  await look(12, 4, 2.4);
  await page.keyboard.press('KeyI');
  await wait(() => window.__game.transport.status.moving?.done >= 2);
  await snap('ifv-boarding');
  await wait(() => window.__game.transport.aboard.length === 1);
  await free();
  check(true, 'Bradley: the squad gets in');
  const d0 = await page.evaluate(() => { const p = window.__game.sim.body.pos; return { x: p.x, z: p.z }; });
  await setDown(200, 700);
  const e0 = await page.evaluate(() => { const p = window.__game.sim.body.pos; return { x: p.x, z: p.z }; });
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(2500);
  await page.keyboard.up('KeyW');
  await page.keyboard.press('KeyI');
  await page.waitForTimeout(80);
  check((await state()).aboard.length === 1, 'Bradley: nobody jumps out of it on the move');
  await page.keyboard.down('Space');
  await wait(() => window.__game.sim.body.vel.len() < 0.5);
  await page.keyboard.up('Space');
  const drove = await page.evaluate((e) => Math.hypot(window.__game.sim.body.pos.x - e.x, window.__game.sim.body.pos.z - e.z), e0);
  check(drove > 5, 'Bradley: driven with them inside', `${drove.toFixed(0)} m`);
  await wait(() => window.__game.transport.status.press === 'out');
  await page.keyboard.press('KeyI');
  await wait(() => window.__game.transport.status.moving === null && window.__game.transport.aboard.length === 0);
  await page.keyboard.press('KeyI');
  await wait(() => window.__game.transport.aboard.length === 1);
  await place(d0);
  await page.keyboard.press('KeyI');
  await wait(() => window.__game.transport.status.moving?.way === 'out');
  await wait(() => window.__game.transport.status.moving === null);
  const end = await state();
  check(end.squads === 2 && end.aboard.length === 0, 'Bradley: dropped off, picked up and brought back', JSON.stringify(end));

  // A crash takes them with it.
  await page.keyboard.press('KeyI');
  await wait(() => window.__game.transport.aboard.length === 1);
  await page.evaluate(() => window.__game.sim.body.takeHit(50, 'test'));
  await wait(() => window.__game.sim.body.destroyed);
  await page.waitForTimeout(200);
  check((await state()).aboard.length === 0, 'a squad aboard is lost with the vehicle');
  await page.keyboard.press('KeyR');
  await wait(() => window.__game.ready && !window.__game.sim.body.destroyed && window.__game.squads.squads.filter((q) => q.team === 0).length === 2, 60000);
  check(true, 'home is back to two squads after starting again');
  }
  check(errors.length === 0, 'no console errors', errors.slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'test ran to the end', String(e));
} finally {
  await browser.close();
  await server.close();
}
console.log(failed ? 'SOME CHECKS FAILED' : 'all passed');
process.exit(failed ? 1 : 0);
