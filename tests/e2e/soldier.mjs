// Playing on foot, end to end in singleplayer: the menu, first person and over the shoulder, all three
// weapons, walking, kneeling, reloading, getting out of a helicopter and back in, a vehicle from a pad,
// and the menus. Fighting other players is in footmatch.mjs. Saves screenshots of each step.
//
//   node tests/e2e/soldier.mjs            everything
//   node tests/e2e/soldier.mjs look       one part (look, classes, seats, inside or menu)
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
    const up = () => wait(() => window.__game.foot.aim > 0.95, 3000).then(() => true, () => false);
    const down = () => wait(() => window.__game.foot.aim < 0.05, 3000).then(() => true, () => false);
    const yaw = await get(() => window.__game.rig.aimYaw);
    await page.keyboard.down('KeyQ');
    const held = await up();
    await sleep(400);
    await page.keyboard.up('KeyQ');
    check(held && await down(), 'Q aims while it is held');
    await page.keyboard.press('KeyQ');
    const tapped = await up();
    await sleep(400);
    check(tapped && await get(() => window.__game.foot.aim > 0.95), 'a tap of Q keeps the sights up');
    await snap('4-aim');
    await page.keyboard.press('KeyQ');
    check(await down(), 'and another puts them down');
    await page.keyboard.press('KeyQ');
    await up();
    await page.keyboard.down('KeyW');
    await page.keyboard.down('ShiftLeft');
    check(await down() && await wait(() => window.__game.sim.body.sprinting, 3000).then(() => true, () => false), 'sprinting puts them down too');
    await page.keyboard.up('ShiftLeft');
    await page.keyboard.up('KeyW');
    check(Math.abs(await get(() => window.__game.rig.aimYaw) - yaw) < 0.01, 'Q does not turn the soldier');
    await sleep(500);
    await get(() => { window.__game.gunHeld = true; });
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

  if (!only || only === 'classes') {
    // Every class: its guns from the hip and aimed, then grenades and smoke.
    for (const id of ['medic', 'engineer', 'marksman', 'gunner']) {
      await start(id);
      const n = await get(() => window.__game.combat.hands.arms.length);
      for (let k = 0; k < n; k++) {
        await page.keyboard.press(`Digit${k + 1}`);
        await sleep(1100);
        const look = await get(() => window.__game.combat.hands.arm.look);
        if (look === 'launcher' || (look === 'pistol' && id !== 'medic')) continue;
        await snap(`c-${look}-1-hip`);
        await get(() => { window.__game.missileHeld = true; });
        await sleep(500);
        await snap(`c-${look}-2-aim`);
        await get(() => { window.__game.gunHeld = true; });
        await sleep(40);
        await snap(`c-${look}-3-fire`);
        await sleep(300);
        const shot = await get(() => { const g = window.__game, H = g.combat.hands; g.missileHeld = g.gunHeld = false; return { fired: H.arm.mag - H.mags[H.i], auto: H.arm.auto, name: H.arm.name }; });
        check(shot.auto ? shot.fired > 2 : shot.fired === 1, `${id}: ${shot.name} fires`, `${shot.fired} rounds`);
        await sleep(300);
        await page.keyboard.press('KeyR');
        await get(() => { window.__half = false; });
        await wait(() => { const H = window.__game.combat.hands; return H.reloading > 0 && H.reloading < H.arm.reload * 0.55; }, 8000);
        await snap(`c-${look}-4-reload`);
        await wait(() => { const H = window.__game.combat.hands; return H.mags[H.i] === H.arm.mag; }, 9000);
      }
      await page.keyboard.press('Digit1');
      await page.keyboard.press('KeyC');
      await sleep(900);
      await snap(`c-${id}-shoulder`);
    }
    await start('medic');
    await get(() => { window.__game.rig.aimPitch = 0.12; window.__seen = []; });
    await page.keyboard.press('KeyG');
    await sleep(700);
    const g1 = await get(() => ({ air: window.__game.combat.grenades.list.length, bag: [...window.__game.combat.hands.bag] }));
    await snap('g-1-thrown');
    check(g1.air === 1 && g1.bag[0] === 0, 'throws a grenade', JSON.stringify(g1));
    await wait(() => window.__game.combat.grenades.list.length === 0, 8000);
    await sleep(90);
    await snap('g-2-burst');
    check(await get(() => window.__game.sim.body.health > 0.99), 'far enough from it');
    await get(() => { window.__game.rig.aimPitch = -0.1; });
    await page.keyboard.press('KeyK');
    await wait(() => window.__game.combat.grenades.clouds.length === 1, 8000);
    await sleep(1200);
    await snap('g-3-smoke');
    await sleep(3500);
    await snap('g-4-smoke');
    const hid = await get(() => { const g = window.__game, c = g.combat.grenades.clouds[0], b = g.sim.body, y = c.y + 1.5; return g.combat.grenades.veiled(b.pos.x, y, b.pos.z, 2 * c.x - b.pos.x, y, 2 * c.z - b.pos.z); });
    check(hid, 'smoke hides what is behind it');
    check(!errors.length, 'no errors with any class', errors.slice(0, 3).join(' | ').slice(0, 1500));
  }

  if (!only || only === 'seats') {
    await start('medium');
    await wait(() => window.__game.sim.body.tel.onGround);
    const told = () => get(() => { const e = document.querySelector('.seat-exit'); return e.classList.contains('on') ? e.textContent : ''; });
    await sleep(900);
    check(await told() === 'EnterGet out', 'a vehicle that stands still says how to get out');
    await snap('10-prompt');
    await get(() => { const g = window.__game, b = g.sim.body; window.__y = b.pos.y; b.pos.y += 40; });
    await wait(() => !window.__game.sim.body.tel.onGround);
    await sleep(100);
    check(await told() === '', 'and says nothing in the air');
    await page.keyboard.press('Enter');
    check(await get(() => !window.__game.foot.body), 'where nobody gets out');
    await sleep(200);
    await snap('10-air');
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
    check(await get(() => ['starting', 'running'].includes(window.__game.sim.body.engine)), 'with the engine starting');
    // Straight out and in again, before the engine has run down.
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Enter');
      await sleep(60);
    }
    await sleep(300);
    check(await get(() => window.__game.aircraft.id === 'medium' && window.__game.sim.body.engine !== 'off'), 'and it still is after hopping out and back');
    await snap('12-in');
    // On wheels: nothing while driving, the words again once stopped.
    // Climbing back in does a vehicle no harm.
    for (const id of ['medium', 'heavy', 'f16', 'mbt', 'lav']) {
      if (id !== 'medium') {
        await start(id);
        await wait(() => window.__game.sim.body.tel.onGround);
        for (let i = 0; i < 6; i++) {
          await page.keyboard.press('Enter');
          await sleep(i < 2 ? 500 : 60);
        }
        await sleep(500);
      }
      const b = await get(() => ({ id: window.__game.aircraft.id, health: window.__game.sim.body.health }));
      check(b.id === id && b.health === 1, `${id}: unhurt by getting in and out`, JSON.stringify(b));
    }
    await start('humvee');
    await page.keyboard.down('KeyW');
    await wait(() => window.__game.sim.body.vel.len() > 5);
    await sleep(100);
    check(await told() === '', 'nothing to say while driving');
    await page.keyboard.up('KeyW');
    await page.keyboard.down('Space');
    await wait(() => window.__game.sim.body.vel.len() < 0.5);
    await page.keyboard.up('Space');
    await sleep(900);
    check(await told() === 'EnterGet out', 'and it says so again when stopped');
    await snap('12-stopped');
    await page.keyboard.press('Enter');
    await sleep(600);
    check(await get(() => !!window.__game.foot.body && window.__game.foot.parked[0]?.data.id === 'humvee'), 'gets out where they stopped');
    // Left from the pilot's seat or a gunner's sight, a vehicle still stands there whole.
    const whole = () => get(() => {
      const p = window.__game.foot.parked[0], m = p?.model;
      return { id: p?.data.id, cut: m ? [m.root, m.exterior, m.shell, ...(m.hideInside ?? [])].filter((o) => !o.visible).length : -1, cockpit: m?.cockpit.visible };
    });
    const look = (from) => get((d) => { const g = window.__game, b = g.foot.parked[0].sim.body.pos; g.debugCam = d ? { x: b.x + d, y: b.y + d * 0.35, z: b.z - d, tx: b.x, ty: b.y, tz: b.z } : null; }, from);
    await start('rifleman');
    await get(() => { const g = window.__game, s = g.supply.all.find((s) => s.serves === 'heli'), b = g.sim.body; b.pos.set(s.x + 14, s.y + 1.2, s.z); b.vel.set(0, 0, 0); });
    await wait(() => window.__game.foot.offer?.kind === 'depot', 20000);
    await page.keyboard.press('Enter');
    await wait(() => !window.__game.foot.body && window.__game.sim.body.tel.onGround);
    await sleep(600);
    await page.keyboard.press('Enter');
    await sleep(500);
    const asked = await whole();
    check(asked.cut === 0 && !asked.cockpit, 'a vehicle asked for at a pad stands there whole once left', JSON.stringify(asked));
    await look(13);
    await sleep(400);
    await snap('13-asked');
    await look(0);
    for (const [id, presses] of (process.env.EVERY ? process.env.EVERY.split(',').flatMap((v) => [[v, 1], [v, 2]]) : [['mbt', 1], ['mbt', 2], ['ac130', 2]])) {
      await start(id);
      await wait(() => window.__game.sim.body.tel.onGround);
      for (let i = 0; i < presses; i++) await page.keyboard.press('KeyC');
      await sleep(300);
      const view = await get(() => (window.__game.rig.sensor ? 'sensor' : window.__game.rig.inside ? 'inside' : window.__game.rig.mode === 'cockpit' ? 'sight' : 'outside'));
      await page.keyboard.press('Enter');
      await sleep(300);
      const w = await whole();
      check(w.id === id && w.cut === 0 && !w.cockpit, `${id}: whole when left from the ${view} view`, JSON.stringify(w));
    }
  }

  if (!only || only === 'inside') {
    // Into a town house and a city building, up its stairs, and a look at both from the street.
    await start('rifleman');
    for (const [name, house] of [['city', false], ['house', true]]) {
      const spot = await get((house) => {
        // Houses in a town: the big city stands on slopes, where they stay shut.
        const g = window.__game, S = g.world.settlements.within(0, 0, 14000).sort((a, b) => b.radius - a.radius)[house ? 2 : 0];
        const b = g.sim.body;
        window.__town = { x: S.x, z: S.z };
        b.pos.set(S.x + (house ? S.radius * 0.72 : S.radius * 0.4), 200, S.z);
        b.vel.set(0, 0, 0);
        return S.name;
      }, house);
      await wait(() => { const b = window.__game.sim.body; b.pos.y = 200; b.vel.set(0, 0, 0); b.health = 1; return window.__game.interiors.open.size > 3; }, 40000);
      await sleep(2500);
      const found = await get((house) => {
        const g = window.__game, b = g.sim.body, c = { depth: 0, nx: 0, ny: 0, nz: 0 };
        let best = null;
        for (const h of g.interiors.open.values()) {
          if (h.shell.house !== house || (h.inside.levels < 2 && !best) === false && h.inside.levels < 2) continue;
          for (const d of h.inside.doors) {
            const nx = d.nx * h.cos - d.nz * h.sin, nz = d.nx * h.sin + d.nz * h.cos, x = h.x + d.x * h.cos - d.z * h.sin + nx * 9, z = h.z + d.x * h.sin + d.z * h.cos + nz * 9;
            if (g.env.collide(x, g.env.ground(x, z) + 1.5, z, 1.2, c)) continue;
            if (!best || h.inside.levels > best.levels) best = { levels: h.inside.levels, x, z, nx, nz, floors: h.inside.floors, y: h.y, stairs: h.inside.stairs && (() => { const s = h.inside.stairs, p = (u) => { const lx = s.swap ? s.z : u, lz = s.swap ? u : s.z; return { x: h.x + lx * h.cos - lz * h.sin, z: h.z + lx * h.sin + lz * h.cos }; }; return [p(s.x0 - 0.7), p(s.x1 + 0.6)]; })(), cx: h.x, cz: h.z };
          }
        }
        if (!best) return null;
        b.pos.set(best.x, g.env.ground(best.x, best.z) + 1, best.z);
        b.vel.set(0, 0, 0);
        g.rig.aimYaw = Math.atan2(-best.nx, best.nz);
        g.rig.aimPitch = 0.05;
        window.__in = best;
        return best;
      }, house);
      check(!!found, `${name}: a building with a way in`, `${spot} ${found?.levels} storeys`);
      if (!found) continue;
      await sleep(1500);
      await snap(`in-${name}-1-street`);
      await page.keyboard.down('KeyW');
      await sleep(3300);
      await page.keyboard.up('KeyW');
      const inside = await get(() => { const g = window.__game, b = g.sim.body; return { in: !!g.interiors.at(b.pos.x, b.pos.z), feet: b.feet - window.__in.y }; });
      check(inside.in && Math.abs(inside.feet - found.floors[0]) < 0.1, `${name}: walks in at the door`, JSON.stringify(inside));
      await snap(`in-${name}-2-room`);
      await get(() => { window.__game.rig.aimYaw += 1.9; });
      await sleep(300);
      await snap(`in-${name}-3-room`);
      if (found.stairs) {
        await get((f) => { const g = window.__game, b = g.sim.body, [p, q] = f.stairs; b.pos.set(p.x, f.y + f.floors[0] + b.restHeight, p.z); b.vel.set(0, 0, 0); g.rig.aimYaw = Math.atan2(q.x - p.x, -(q.z - p.z)); g.rig.aimPitch = 0.25; }, found);
        await sleep(300);
        await snap(`in-${name}-4-stairs`);
        await page.keyboard.down('KeyW');
        await sleep(1700);
        await page.keyboard.up('KeyW');
        const up = await get(() => window.__game.sim.body.feet - window.__in.y);
        check(Math.abs(up - found.floors[1]) < 0.1, `${name}: climbs the stairs`, up.toFixed(2));
        await get((f) => { const g = window.__game, b = g.sim.body; g.rig.aimPitch = -0.05; g.rig.aimYaw = Math.atan2(f.cx - b.pos.x, -(f.cz - b.pos.z)); }, found);
        await sleep(300);
        await snap(`in-${name}-5-upstairs`);
      }
    }
    check(!errors.length, 'no errors inside', errors.slice(0, 3).join(' | ').slice(0, 1500));
  }

  if (!only || only === 'menu') {
    await page.goto(`${server.resolvedUrls.local[0]}?seed=K7M2-QX9&quality=medium&hour=10&weather=clear&aircraft=rifleman`);
    await wait(() => window.__game?.ready, 90000);
    await sleep(2500);
    await snap('13-title');
    await page.getByRole('button', { name: /Singleplayer/ }).click();
    await page.getByRole('button', { name: 'Start', exact: true }).click();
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
