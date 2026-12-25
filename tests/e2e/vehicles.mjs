// The newest vehicles in the running game, on the keyboard: each does the one thing it is for.
// Saves screenshots to tests/e2e/out/.
//
//   node tests/e2e/vehicles.mjs            all of them
//   RELAY=ws://localhost:8787 node tests/e2e/vehicles.mjs    shared worlds and matches too
//   node tests/e2e/vehicles.mjs lav        one (a10, lav, repair, drone), or 'match': all four in a match
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';

const only = process.argv[2];
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
// Shared worlds and matches are tried when a relay runs here.
const relay = process.env.RELAY && (await fetch(process.env.RELAY.replace(/^ws/, 'http') + '/').then((r) => r.ok, () => false)) ? process.env.RELAY : null;
if (relay) process.env.VITE_RELAY_URL = relay;
const server = await createServer({ root: join(here, '..', '..'), logLevel: 'error', server: { port: 5243, strictPort: false } });
await server.listen();
const browser = await launch();
let failed = false;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failed = true;
};

/** One vehicle in a page of its own. */
async function open(id, extra = '', name = 'Pilot') {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.addInitScript((n) => localStorage.setItem('helisim.settings.v1', JSON.stringify({ callsign: n })), name);
  const page = await ctx.newPage();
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
      await ctx.close();
    },
  };
}

/** The left button, held as long as a hand holds it, then a moment for it to show. */
const press = async (t, after = 500) => {
  await t.page.mouse.move(640, 300);
  await t.page.mouse.down();
  await t.page.waitForTimeout(180);
  await t.page.mouse.up();
  await t.page.waitForTimeout(after);
};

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

  async repair() {
    // Alone: leave a battered tank, bring the truck beside it, and then the other way round.
    const t = await open('mbt');
    await t.page.waitForTimeout(1500);
    const flat = await t.page.evaluate(() => {
      const b = window.__game.sim.body;
      b.health = 0.35;
      window.__game.combat.shellsLeft[0] = 3;
      return { x: b.pos.x, z: b.pos.z, heading: b.att.heading };
    });
    await t.page.mouse.click(640, 300);
    await t.page.evaluate(() => window.__game.foot.use());
    await t.wait(() => window.__game.kind === 'foot');
    await t.page.evaluate(async (at) => {
      const { VEHICLES } = await import('/src/data/vehicles.ts');
      window.__game.spawn(VEHICLES.repair, { x: at.x + Math.cos(at.heading) * 8, z: at.z + Math.sin(at.heading) * 8, heading: at.heading, name: 'Beside the tank' });
    }, flat);
    await t.wait(() => window.__game.ready && window.__game.aircraft.id === 'repair');
    const left = await t.page.evaluate(() => ({ kind: window.__game.aircraft.id, parked: window.__game.foot.parked.map((p) => p.data.id) }));
    if (left.kind === 'repair' && left.parked.includes('mbt')) {
      await t.wait(() => /^Servicing/.test(window.__game.workshop.text ?? ''), 15000);
      await t.look(15, 5, 2.4);
      await t.page.waitForTimeout(2500);
      await t.snap('servicing');
      const pill = await t.page.evaluate(() => [...document.querySelectorAll('.pill')].map((e) => e.textContent));
      check(pill.some((p) => /^Servicing the/.test(p)), 'repair: the HUD says what is being mended', pill.join(' | '));
      const now = await t.page.evaluate(() => window.__game.foot.parked.find((p) => p.data.id === 'mbt').sim.body.health);
      check(now > 0.36, 'repair: mends the tank left standing', now.toFixed(2));
    } else check(false, 'repair: truck in hand with the tank standing by', JSON.stringify(left));
    await t.close();

    // Two players in a shared world, through a relay running here (`npm run dev` in relay/).
    if (!relay) return console.log('SKIP  repair: the shared world (no relay running: set RELAY)');
    const room = '&mp=COOP-37M2-QX9';
    const a = await open('repair', room, 'Fixer'), b = await open('mbt', room, 'Tanker');
    const met = () => window.__net()?.peers.size === 1 && [...window.__net().peers.values()][0].known;
    await a.wait(met, 40000);
    await b.wait(met, 40000);
    const at = await a.page.evaluate(() => { const p = window.__game.sim.body; return { x: p.pos.x, z: p.pos.z, heading: p.att.heading }; });
    // Away from the motor pool, whose own crew would do it: along the apron's side, on open ground.
    const spot = await a.page.evaluate((at) => {
      const g = window.__game, w = g.world;
      for (let r = 80; r < 600; r += 20) for (let k = 0; k < 24; k++) {
        const x = at.x + Math.cos(k / 3.82) * r, z = at.z + Math.sin(k / 3.82) * r, y = w.height(x, z);
        let n = 0;
        g.env.colliders.near(x, y, z, 20, () => n++);
        if (y > 2 && n === 0 && [0, 1, 2, 3, 4, 5].every((q) => Math.abs(w.height(x + Math.cos(q) * 14, z + Math.sin(q) * 14) - y) < 1.2)) return { x, z };
      }
      return null;
    }, at);
    await a.put({ ...spot, heading: 0 });
    await b.put({ x: spot.x + 9, z: spot.z, heading: 0 });
    await b.page.waitForTimeout(1500);
    await b.page.evaluate(() => { const g = window.__game; g.sim.body.health = 0.4; g.combat.shellsLeft[0] = 5; g.sim.body.fuel *= 0.3; });
    const seen = await b.wait(() => /repair truck: repairs/.test(window.__game.workshop.text ?? ''), 20000).then(() => true, () => false);
    await b.look(17, 6, 0.7);
    await b.page.waitForTimeout(2500);
    await b.snap('shared');
    const got = await b.page.evaluate(() => { const g = window.__game; return { health: +g.sim.body.health.toFixed(2), shells: g.combat.shellsLeft[0], text: g.workshop.text, depot: g.supply.status.serving }; });
    check(seen && got.health > 0.42 && got.shells > 5 && !got.depot, 'repair: another player\u2019s tank beside it in a shared world is mended and rearmed', JSON.stringify(got));
    const told = await a.wait(() => /^Repairing Tanker/.test(window.__game.workshop.text ?? ''), 8000).then(() => true, () => false);
    check(told, 'repair: and the truck\u2019s driver is told');
    await a.snap('driver');
    await a.close();
    await b.close();
  },

  async drone() {
    const t = await open('drone');
    await t.look(11, 5, 2.5);
    await t.page.waitForTimeout(300);
    await t.snap('truck');
    await t.free();
    await press(t);
    if (!(await t.page.evaluate(() => window.__game.drones.on))) await press(t);
    await t.wait(() => window.__game.drones.on, 8000);
    check(await t.page.evaluate(() => window.__game.combat.missilesLeft === 7), 'drone: a click launches one');
    await t.page.waitForTimeout(1500);
    const from = await t.page.evaluate(() => { const g = window.__game, m = g.combat.drone; return { x: m.x, z: m.z, tx: g.sim.body.pos.x, tz: g.sim.body.pos.z }; });
    await t.page.keyboard.down('Space');
    await t.page.waitForTimeout(1500);
    await t.page.keyboard.up('Space');
    await t.page.keyboard.down('KeyW');
    await t.page.waitForTimeout(3000);
    await t.snap('flying');
    const s = await t.page.evaluate((from) => {
      const g = window.__game, m = g.combat.drone, b = g.sim.body;
      return { gone: Math.round(Math.hypot(m.x - from.x, m.z - from.z)), truck: +Math.hypot(b.pos.x - from.tx, b.pos.z - from.tz).toFixed(2), signal: +m.drone.signal.toFixed(2), battery: Math.round(m.drone.battery), hud: document.querySelector('.drone-overlay').classList.contains('on') };
    }, from);
    check(s.gone > 40 && s.truck < 0.5 && s.hud, 'drone: flies on the truck\u2019s keys while the truck stands still', JSON.stringify(s));
    // Out near the edge of its radio, then turned round and the truck seen from it.
    await t.page.keyboard.up('KeyW');
    await t.page.evaluate(() => { const g = window.__game, m = g.combat.drone, b = g.sim.body.pos; m.x = b.x + 2380; m.z = b.z; m.y = Math.max(0, g.env.ground(m.x, m.z)) + 60; });
    await t.page.waitForTimeout(2500);
    await t.snap('weak');
    await t.page.evaluate(() => { const g = window.__game, m = g.combat.drone, b = g.sim.body.pos; m.x = b.x; m.z = b.z + 45; m.y = b.y + 22; g.rig.aimYaw = 0; g.rig.aimPitch = -0.42; });
    await t.page.waitForTimeout(3500);
    await t.snap('home');
    await press(t, 0);
    await t.snap('ending');
    await t.wait(() => !window.__game.drones.on, 6000);
    check(await t.page.evaluate(() => !window.__game.rig.drone && !window.__game.sim.hold), 'drone: a second click sets it off, and the driver is back in the truck');
    await t.close();

    if (!relay) return console.log('SKIP  drone: the shared world (no relay running: set RELAY)');
    const room = '&mp=COOP-37M2-QX8';
    const a = await open('drone', room, 'Flyer'), b = await open('mbt', room, 'Watcher');
    const met = () => window.__net()?.peers.size === 1 && [...window.__net().peers.values()][0].known;
    await a.wait(met, 40000);
    await b.wait(met, 40000);
    await press(a);
    if (!(await a.page.evaluate(() => window.__game.drones.on))) await press(a);
    await a.wait(() => window.__game.drones.on, 8000);
    const seen = await b.wait(() => window.__game.combat.missiles.some((m) => m.theirs), 8000).then(() => true, () => false);
    check(seen, 'drone: another player sees it as a drone');
    await a.page.waitForTimeout(1500);
    await b.page.evaluate(() => {
      const g = window.__game;
      const m = () => g.combat.missiles.find((q) => q.theirs) ?? g.renderPos;
      g.debugCam = { get x() { return m().x + 1.6; }, get y() { return m().y + 0.9; }, get z() { return m().z + 2; }, get tx() { return m().x; }, get ty() { return m().y; }, get tz() { return m().z; } };
    });
    await b.page.waitForTimeout(400);
    await b.snap('seen');
    // Players on one side cannot hurt each other; with PvP on, a tank can shoot it down.
    const foe = await b.page.evaluate(() => window.__game.combat.missiles.find((m) => m.theirs)?.theirs.foe);
    check(foe === false, 'drone: friendly in a shared world without PvP', String(foe));
    await press(a);
    const over = await b.wait(() => !window.__game.combat.missiles.some((m) => m.theirs && m.alive), 8000).then(() => true, () => false);
    check(over, 'drone: and sees it go');
    await a.close();
    await b.close();
  },

  /** All four in a match, against a tank of the other team. */
  async match() {
    if (!relay) return console.log('SKIP  match (no relay running: set RELAY)');
    const code = Array.from({ length: 7 }, () => '23456789ABCDEFGHJKMNPQRSTVWXYZ'[Math.floor(Math.random() * 30)]).join('');
    const room = `&mp=DOM-${code.slice(0, 4)}-${code.slice(4)}`;
    const [a, b] = await Promise.all([open('lav', room, 'Alpha'), open('mbt', room, 'Bravo')]);
    const start = (t, id, team) => t.page.evaluate(async ([id, team]) => {
      const { VEHICLES } = await import('/src/data/vehicles.ts');
      const g = window.__game;
      window.__net().setTeam(team);
      g.deploy(VEHICLES[id], g.findSpawn());
    }, [id, team]).then(() => t.wait((id) => window.__game.ready && window.__game.mode === 'fly' && window.__game.aircraft.id === id, 40000, id));
    await Promise.all([a, b].map((t) => t.wait(() => window.__net()?.client.status === 'online', 40000)));
    await start(b, 'mbt', 1);
    for (const id of ['lav', 'a10', 'repair', 'drone']) {
      await start(a, id, 0);
      const seen = await b.wait((id) => [...window.__net().peers.values()].some((p) => p.vehicle === id && p.known), 15000, id).then(() => true, () => false);
      await a.page.waitForTimeout(1200);
      const s = await a.page.evaluate(() => { const g = window.__game, h = g.sim.body; return { match: !!g.match, dead: h.destroyed, y: Math.round(h.pos.y - Math.max(0, g.env.ground(h.pos.x, h.pos.z))) }; });
      check(seen && s.match && !s.dead, `match: ${id} starts at its base and the other team sees it`, JSON.stringify(s));
      await a.snap(`match-${id}`);
    }
    // The drone against the tank: out on open ground, a dive on its roof, then one shot down.
    const spot = await a.page.evaluate(() => {
      const g = window.__game, w = g.env, h = g.sim.body.pos;
      // The flattest clear place within reach of the base.
      let best = null, least = 6;
      for (let r = 200; r < 2000; r += 40) for (let k = 0; k < 24; k++) {
        const x = h.x + Math.cos(k / 3.82) * r, z = h.z + Math.sin(k / 3.82) * r, y = w.ground(x, z);
        if (y < 2) continue;
        let n = 0, rough = 0;
        w.colliders.near(x, y, z, 45, () => n++);
        for (let q = 0; q < 6; q++) for (const d of [15, 30, 60]) rough = Math.max(rough, Math.abs(w.ground(x + Math.cos(q) * d, z + Math.sin(q) * d) - y));
        let trees = 0;
        for (let q = 0; q < 8; q++) for (const d of [0, 20, 45, 70]) trees = Math.max(trees, g.world.density(x + Math.cos(q * 0.785) * d, z + Math.sin(q * 0.785) * d));
        if (n === 0 && trees < 0.03 && rough < least) { least = rough; best = { x, z }; }
      }
      return best;
    });
    check(!!spot, 'match: found open ground', JSON.stringify(spot));
    if (!spot) return;
    await b.put({ ...spot, heading: 0 });
    await b.page.waitForTimeout(1500);
    const launch = async () => {
      for (let k = 0; k < 4 && !(await a.page.evaluate(() => window.__game.drones.on)); k++) await press(a, 900);
      await a.page.waitForTimeout(900);
    };
    /** Our drone put somewhere from the tank, looking down at it. */
    const over = (back, up) => a.page.evaluate(([back, up]) => {
      const g = window.__game, m = g.combat.drone, t = g.combat.pilots.find((p) => p.vehicle === 'mbt');
      if (!m || !t) return `drone ${!!m}, tank ${!!t}`;
      m.x = t.x; m.z = t.z + back; m.y = t.y + up;
      m.drone.vx = m.drone.vy = m.drone.vz = 0;
      g.rig.aimYaw = 0; g.rig.aimPitch = -Math.atan2(up, back);
      return null;
    }, [back, up]);
    const health = () => b.page.evaluate(() => { const h = window.__game.sim.body; return h.destroyed ? 0 : h.health; });
    await launch();
    const before = await health(), why = await over(45, 40);
    await a.page.waitForTimeout(400);
    await a.snap('diving');
    await a.page.keyboard.down('KeyW');
    await a.wait(() => !window.__game.combat.drone, 9000).catch(() => {});
    await a.page.keyboard.up('KeyW');
    await a.page.waitForTimeout(1200);
    const after = await health();
    check(!why && after < before - 0.25, 'match: a drone dived onto the tank does it real harm', `${before.toFixed(2)} to ${after.toFixed(2)} ${why ?? ''}`);
    await b.snap('struck');
    await a.wait(() => !window.__game.drones.on, 6000);
    if (after > 0) {
      // Out of the crater first: its nose is down in it.
      await b.put({ x: spot.x + 25, z: spot.z, heading: 0 });
      await launch();
      await over(-60, 14);
      await b.page.waitForTimeout(700);
      // The first click only takes the mouse.
      await press(b, 200);
      // The tank's machine gun follows it: aim is kept on the drone as a player would.
      await b.page.evaluate(() => {
        const g = window.__game;
        const track = () => {
          requestAnimationFrame(track);
          const m = g.combat.missiles.find((q) => q.theirs), r = g.combatInput.ray;
          if (!m || !r) return;
          const yaw = Math.atan2(m.x - r.ox, -(m.z - r.oz)), pitch = Math.atan2(m.y - r.oy, Math.hypot(m.x - r.ox, m.z - r.oz));
          g.rig.aimYaw += Math.atan2(Math.sin(yaw - Math.atan2(r.dx, -r.dz)), Math.cos(yaw - Math.atan2(r.dx, -r.dz))) * 0.5;
          g.rig.aimPitch += (pitch - Math.asin(r.dy)) * 0.5;
        };
        track();
      });
      const foe = await b.page.evaluate(() => window.__game.combat.missiles.find((m) => m.theirs)?.theirs.foe);
      check(foe === true, 'match: the tank sees an enemy drone', String(foe));
      await b.page.waitForTimeout(1500);
      const hangs = await a.page.evaluate(() => !!window.__game.combat.drone);
      check(hangs, 'match: the drone hovers when its pilot lets go');
      await b.page.mouse.down({ button: 'right' });
      await b.page.waitForTimeout(600);
      await b.snap('shooting');
      const down = await a.wait(() => !window.__game.combat.drone, 12000).then(() => true, () => false);
      await b.page.mouse.up({ button: 'right' });
      const said = await a.page.evaluate(() => [...document.querySelectorAll('.toast')].map((e) => e.textContent).join(' | '));
      check(down && /shot down/.test(said), 'match: and shoots it down with its machine gun', `${down} ${said}`);
    }
    await a.close();
    await b.close();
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
