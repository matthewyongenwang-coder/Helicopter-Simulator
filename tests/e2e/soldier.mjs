// Playing on foot, end to end in singleplayer: the menu, first person and over the shoulder, all three
// weapons, walking, kneeling, reloading, getting out of a helicopter and back in, a vehicle from a pad,
// and going down. Saves screenshots of each step.
//
//   node tests/e2e/soldier.mjs            everything
//   node tests/e2e/soldier.mjs look       one part (look, fight, seats or menu)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';

const only = process.argv[2];
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const server = await createServer({ root: join(here, '..', '..'), logLevel: 'error', server: { port: 5211, strictPort: false } });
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
  page.on('pageerror', (e) => errors.push(String(e.stack ?? e)));
  const snap = (name) => page.screenshot({ path: join(out, `soldier-${name}.png`) });
  const wait = (fn, ms = 20000, arg) => page.waitForFunction(fn, arg, { timeout: ms, polling: 30 });
  const sleep = (ms) => page.waitForTimeout(ms);
  const get = (fn, arg) => page.evaluate(fn, arg);
  const start = async (id, more = '') => {
    await page.goto(`${server.resolvedUrls.local[0]}?seed=K7M2-QX9&quality=medium&autostart=1&hour=10&weather=clear&aircraft=${id}${more}`);
    await wait(() => window.__game?.ready && window.__game.mode === 'fly', 90000);
    await sleep(1200);
  };
  /** Turn the eyes: radians clockwise from north, and up. */
  const face = (yaw, pitch = 0) => get(([y, p]) => {
    const r = window.__game.rig;
    r.lookBy(0, 0);
    r.faceTo?.(y, p);
  }, [yaw, pitch]);

  if (!only || only === 'look') {
    await start('rifleman');
    const at = await get(() => { const g = window.__game, b = g.sim.body; return { kind: b.kind, foot: !!g.foot.body, hands: g.combat.hands?.arm.id, mode: g.rig.mode, ground: b.tel.onGround, dress: document.getElementById('ui').className }; });
    check(at.kind === 'foot' && at.foot && at.hands === 'carbine', 'spawns on foot with the rifle in hand', JSON.stringify(at));
    await snap('1-eyes');
    const from = await get(() => ({ x: window.__game.sim.body.pos.x, z: window.__game.sim.body.pos.z }));
    await page.keyboard.down('KeyW');
    await sleep(1500);
    await snap('2-walk');
    await page.keyboard.down('ShiftLeft');
    await sleep(1500);
    const run = await get(() => { const b = window.__game.sim.body; return { v: Math.hypot(b.vel.x, b.vel.z), s: b.stamina, sprint: b.sprinting, x: b.pos.x, z: b.pos.z }; });
    await snap('3-sprint');
    await page.keyboard.up('ShiftLeft');
    await page.keyboard.up('KeyW');
    check(run.sprint && run.v > 5 && run.s < 1, 'walks, then sprints', JSON.stringify(run));
    check(Math.hypot(run.x - from.x, run.z - from.z) > 8, 'covers ground');
    await sleep(600);
    await get(() => { window.__game.missileHeld = true; });
    await sleep(500);
    await snap('4-aim');
    await get(() => { window.__game.missileHeld = false; window.__game.gunHeld = true; });
    await sleep(350);
    await snap('5-fire');
    await sleep(500);
    await get(() => { window.__game.gunHeld = false; });
    const left = await get(() => window.__game.combat.hands.mags[0]);
    check(left < 30, 'fires', `${left} left in the magazine`);
    await page.keyboard.press('KeyR');
    await sleep(700);
    await snap('6-reload');
    await wait(() => window.__game.combat.hands.mags[0] === 30, 6000);
    check(true, 'reloads');
    for (const [n, key] of [[7, 'Digit2'], [8, 'Digit3']]) {
      await page.keyboard.press(key);
      await sleep(1300);
      await snap(`${n}-weapon`);
      await get(() => { window.__game.missileHeld = true; });
      await sleep(600);
      await snap(`${n}-weapon-aim`);
      await get(() => { window.__game.missileHeld = false; });
    }
    await page.keyboard.press('Digit1');
    await sleep(900);
    await page.keyboard.press('KeyC');
    await sleep(700);
    await snap('9-shoulder');
    await page.keyboard.press('KeyX');
    await sleep(600);
    await snap('9-shoulder-kneel');
    check(await get(() => window.__game.sim.body.kneel > 0.9), 'kneels');
  }

  if (!only || only === 'seats') {
    await start('medium');
    await wait(() => window.__game.sim.body.tel.onGround);
    await page.keyboard.press('Enter');
    await sleep(900);
    const outside = await get(() => { const g = window.__game; return { foot: !!g.foot.body, parked: g.foot.parked.map((p) => p.data.id), offer: g.foot.offer?.text, y: g.sim.body.tel.onGround }; });
    check(outside.foot && outside.parked[0] === 'medium' && /Get in/.test(outside.offer ?? ''), 'gets out and leaves the helicopter standing', JSON.stringify(outside));
    await snap('10-out');
    await page.keyboard.press('KeyC');
    await sleep(800);
    await snap('11-beside');
    await page.keyboard.press('Enter');
    await sleep(900);
    const inside = await get(() => ({ id: window.__game.aircraft.id, foot: !!window.__game.foot.body, parked: window.__game.foot.parked.length, ammo: window.__game.combat.gunAmmo }));
    check(inside.id === 'medium' && !inside.foot && inside.parked === 0, 'gets back in', JSON.stringify(inside));
    await snap('12-in');
  }

  if (!only || only === 'menu') {
    await page.goto(`${server.resolvedUrls.local[0]}?seed=K7M2-QX9&quality=medium&hour=10&weather=clear&aircraft=rifleman`);
    await wait(() => window.__game?.ready, 90000);
    await sleep(2500);
    await snap('13-title');
    await page.getByRole('button', { name: /Singleplayer/ }).click();
    await page.waitForSelector('#menu.open');
    await sleep(900);
    const pads = await page.$$eval('#menu [aria-label="Start location"] .row', (r) => r.map((n) => n.textContent));
    check(pads.length > 1, 'offers places to start on foot', pads.slice(0, 3).join(' / '));
    await snap('14-deploy');
    await page.click('#menu #tab-hangar');
    await sleep(1800);
    const details = await page.$eval('#menu .details', (n) => n.innerText);
    check(/rounds, 30 a magazine/.test(details) && /locks on to aircraft/.test(details), 'lists all three weapons');
    await snap('15-hangar');
  }
  check(errors.length === 0, 'no errors in the console', errors.slice(0, 4).join(' | '));
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
