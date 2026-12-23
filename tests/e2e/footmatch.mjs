// Playing on foot in a match, two browsers through a local relay: each sees the other as a soldier,
// rifle fire hurts and kills, someone on foot takes a zone, and one rides in the other's helicopter,
// comes down a rope from it, and goes down with it. Saves screenshots.
//
//   RELAY=ws://localhost:8787 node tests/e2e/footmatch.mjs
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
const server = await createServer({ root, logLevel: 'error', server: { port: 5213, strictPort: false } });
await server.listen();
const code = Array.from({ length: 7 }, () => '23456789ABCDEFGHJKMNPQRSTVWXYZ'[Math.floor(Math.random() * 30)]).join('');
const url = (id) => `${server.resolvedUrls.local[0]}?mp=DOM-${code.slice(0, 4)}-${code.slice(4)}&quality=low&autostart=1&aircraft=${id}&hour=11&weather=clear`;
const browser = await launch();
let failed = false;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failed = true;
};

async function player(name, id, team) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.addInitScript((n) => localStorage.setItem('helisim.settings.v1', JSON.stringify({ callsign: n, quality: 'low' })), name);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.location().url) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e.stack ?? e)));
  await page.goto(url(id));
  await page.waitForFunction(() => window.__game?.ready && window.__net()?.client.status === 'online', null, { timeout: 90000 });
  const wait = (fn, ms = 15000, arg) => page.waitForFunction(fn, arg, { timeout: ms, polling: 40 });
  await page.evaluate((team) => { const g = window.__game; window.__net().setTeam(team); g.deploy(g.aircraft, g.findSpawn()); }, team);
  await wait(() => window.__game.ready && window.__game.mode === 'fly', 30000);
  return { page, errors, wait, run: (fn, arg) => page.evaluate(fn, arg), snap: (n) => page.screenshot({ path: join(out, `footmatch-${n}.png`) }) };
}
/** Put someone on foot somewhere, looking a way. */
const put = (p, s, yaw = 0) => p.run(([s, yaw]) => {
  const g = window.__game, b = g.sim.body, h = { height: 0, nx: 0, ny: 1, nz: 0, kind: 0 };
  g.env.surface(s.x, s.z, 5000, h);
  b.pos.set(s.x, Math.max(0, g.env.ground(s.x, s.z)) + b.restHeight, s.z);
  b.vel.set(0, 0, 0);
  g.rig.aimYaw = yaw;
  g.rig.aimPitch = 0;
}, [s, yaw]);

try {
  const [a, b] = await Promise.all([player('Alpha', 'rifleman', 0), player('Bravo', 'rifleman', 1)]);
  check(await a.run(() => !!window.__game.foot.body), 'Alpha starts on foot at the team base');

  // Open ground in a zone, with a clear line 24 m long.
  const site = await a.run(() => {
    const g = window.__game, c = { depth: 0, nx: 0, ny: 1, nz: 0 };
    for (const z of g.match.zoneList()) for (let k = 0; k < 60; k++) {
      const r = (k / 60) * z.r * 0.8, x = z.x + Math.sin(k * 2.4) * r, q = z.z + Math.cos(k * 2.4) * r;
      let ok = true;
      const y0 = g.env.ground(x, q);
      for (let d = -12; d <= 40 && ok; d += 1.5) {
        const y = g.env.ground(x, q - d);
        if (y < 1 || Math.abs(y - y0) > 1.5) ok = false;
        for (const w of [-7, 0, 7]) if (g.env.collide(x + w, y + 1.4, q - d, 1, c)) ok = false;
      }
      if (ok) return { x, z: q, zone: g.match.zoneList().indexOf(z), name: z.name };
    }
    return null;
  });
  if (!site) throw new Error('no open ground in any zone');
  await put(a, site);
  await put(b, { x: site.x, z: site.z - 24 }, Math.PI);
  await a.wait(() => { const q = [...window.__net().peers.values()][0], g = window.__game; return q?.shown && q.kind === 'foot' && Math.hypot(q.x - g.sim.body.pos.x, q.z - g.sim.body.pos.z) < 26; });
  await a.page.waitForTimeout(800);
  const seen = await a.run(() => { const q = [...window.__net().peers.values()][0]; return { kind: q.kind, tall: q.target.tall, view: !!q.view, dz: Math.round(q.z - window.__game.sim.body.pos.z), feet: +(q.y - 0.9 - window.__game.env.ground(q.x, q.z)).toFixed(2) }; });
  check(seen.kind === 'foot' && Math.abs(seen.tall - 1.8) < 0.1 && !seen.view && Math.abs(seen.feet) < 0.2, 'Alpha sees Bravo standing there as a soldier', JSON.stringify(seen));
  await a.snap('1-enemy');
  await b.page.keyboard.press('KeyX');
  await a.wait(() => [...window.__net().peers.values()][0].man.kneel > 0.95);
  check(await a.run(() => [...window.__net().peers.values()][0].target.tall < 1.4), 'and kneeling when Bravo kneels');
  await b.page.keyboard.press('KeyX');
  await a.wait(() => [...window.__net().peers.values()][0].man.kneel < 0.05);

  // Alone in the zone, Alpha takes it. (Bravo steps away.)
  await put(b, { x: site.x + 600, z: site.z });
  await a.wait((i) => window.__game.match.state.zones[i] < -0.05 || window.__game.match.state.owners[i] === 0, 25000, site.zone);
  check(true, 'someone on foot takes a zone', site.name);
  await put(b, { x: site.x, z: site.z - 24 }, Math.PI);
  await a.page.waitForTimeout(1200);

  // One burst in the chest.
  await a.run(() => {
    const g = window.__game, q = [...window.__net().peers.values()][0], b = g.sim.body, dx = q.x - b.pos.x, dz = q.z - b.pos.z;
    g.rig.aimYaw = Math.atan2(dx, -dz);
    g.rig.aimPitch = Math.atan2(q.y + 0.3 - b.eye, Math.hypot(dx, dz));
    g.missileHeld = true;
  });
  await a.page.waitForTimeout(500);
  await a.run(() => { window.__game.gunHeld = true; });
  await a.page.waitForTimeout(60);
  await a.snap('2-burst');
  await b.wait(() => window.__game.sim.body.destroyed, 6000);
  await a.run(() => { window.__game.gunHeld = window.__game.missileHeld = false; });
  const why = await b.run(() => window.__game.sim.body.destroyedReason);
  check(why === 'Killed by Alpha', 'a burst from the rifle kills Bravo', why);
  await a.page.waitForTimeout(900);
  await a.snap('3-down');
  await b.snap('4-killed');

  // Alpha throws a grenade and smoke: Bravo's game shows both. Then Bravo comes back as a medic on Alpha's side.
  await b.run(async (s) => {
    const { VEHICLES } = await import('/src/data/vehicles.ts');
    window.__net().setTeam(0);
    window.__game.deploy(VEHICLES.medic, window.__game.findSpawn());
    window.__threw = [];
    const G = window.__game.combat.grenades, t = G.throw.bind(G);
    G.throw = (g) => { window.__threw.push([g.smoke, g.remote]); t(g); };
  });
  await a.run(() => { const g = window.__game; g.rig.aimPitch = 0.1; g.sim.body.health = 0.3; });
  await a.page.keyboard.press('KeyK');
  await a.page.waitForTimeout(1500);
  await a.page.keyboard.press('KeyG');
  await b.wait(() => window.__threw.length === 2, 8000);
  check(await b.run(() => window.__threw.every((t) => t[1]) && window.__threw[0][0] && !window.__threw[1][0]), 'Bravo sees the smoke and the grenade Alpha threw');
  await b.wait(() => window.__game.combat.grenades.clouds.length === 1, 8000);
  const clouds = await Promise.all([a, b].map((p) => p.run(() => { const c = window.__game.combat.grenades.clouds[0]; return [c.x, c.z]; })));
  check(Math.hypot(clouds[0][0] - clouds[1][0], clouds[0][1] - clouds[1][1]) < 2, 'the smoke is in the same place for both', JSON.stringify(clouds.flat().map(Math.round)));
  await a.run(() => { const g = window.__game; g.combat.perk = { ...g.combat.perk, fieldRepairTo: 0 }; g.sim.body.health = 0.3; });
  await a.page.waitForTimeout(1500);
  check(await a.run(() => window.__game.sim.body.health < 0.31), 'hurt, and nobody near to help');
  await put(b, { x: site.x + 2.5, z: site.z + 1 }, -Math.PI / 2);
  await a.wait(() => /Bravo is patching you up/.test(window.__game.aid.text ?? ''), 12000);
  await a.page.waitForTimeout(400);
  await a.snap('4-medic');
  await a.wait(() => window.__game.sim.body.health > 0.99, 12000);
  check(true, 'Bravo the medic heals Alpha by standing near');

  // Bravo comes back on Alpha's side with a helicopter and lands beside Alpha.
  await b.run(async (s) => {
    const { VEHICLES } = await import('/src/data/vehicles.ts');
    const g = window.__game;
    window.__net().setTeam(0);
    g.deploy(VEHICLES.utility, g.findSpawn());
    const v = g.sim.body, adv = g.sim.advance.bind(g.sim);
    window.__at = { x: s.x + 6, z: s.z, up: 0 };
    window.__keep = true;
    g.sim.advance = (dt) => {
      adv(dt);
      const p = window.__at;
      if (!window.__keep) return;
      v.health = 1;
      v.pos.set(p.x, Math.max(0, g.env.ground(p.x, p.z)) + v.restHeight + p.up, p.z);
      v.q.setFromHPR(0, 0, 0);
      v.vel.set(0, 0, 0);
      v.omega.set(0, 0, 0);
    };
  }, site);
  await put(a, { x: site.x + 6 - 2.4, z: site.z }, Math.PI / 2);
  await a.wait(() => window.__game.foot.offer?.kind === 'ride', 15000).catch(() => {});
  const offer = await a.run(() => window.__game.foot.offer?.text ?? JSON.stringify({ p: [...window.__net().peers.values()].map((q) => [q.kind, q.team, q.x, q.y, q.z, q.hy]), me: window.__game.sim.body.pos }));
  check(offer === 'Ride with Bravo', 'Alpha is offered a ride', offer);
  await a.page.keyboard.press('Enter');
  await a.wait(() => !!window.__game.foot.riding && !!window.__game.sim.body.carried, 4000);
  await b.wait(() => [...window.__net().peers.values()].every((q) => !q.shown), 5000);
  check(true, 'and gets in: Bravo no longer sees them outside');
  await b.run(() => { window.__at.up = 60; });
  await a.wait(() => { const g = window.__game, b = g.sim.body; return b.pos.y - g.env.ground(b.pos.x, b.pos.z) > 50; }, 6000);
  await a.page.waitForTimeout(500);
  await a.snap('5-riding');
  check(true, 'the ride goes where the helicopter goes');
  await a.page.keyboard.press('Enter');
  await a.page.waitForTimeout(300);
  check(await a.run(() => !!window.__game.foot.riding), 'nobody jumps out at 60 m');
  await b.run(() => { window.__at.up = 14; });
  await a.wait(() => { const g = window.__game, b = g.sim.body; return b.pos.y - g.env.ground(b.pos.x, b.pos.z) < 18; }, 6000);
  await a.page.waitForTimeout(600);
  await a.page.keyboard.press('Enter');
  await a.wait(() => !window.__game.foot.riding && window.__game.sim.body.roped, 3000);
  await a.page.keyboard.press('KeyC');
  await a.page.waitForTimeout(450);
  await a.snap('6-rope');
  await a.wait(() => window.__game.sim.body.tel.onGround, 8000);
  check(await a.run(() => window.__game.sim.body.health === 1 && !window.__game.sim.body.destroyed), 'down the rope from a low hover, unhurt');

  // Up again, and shot down together.
  await b.run(() => { window.__at.up = 0; });
  await a.page.waitForTimeout(700);
  await put(a, { x: site.x + 6 - 2.4, z: site.z }, Math.PI / 2);
  await a.wait(() => window.__game.foot.offer?.kind === 'ride');
  await a.page.keyboard.press('Enter');
  await a.wait(() => !!window.__game.foot.riding);
  await b.run(() => { window.__keep = false; window.__game.sim.body.takeHit(5, 'Shot down', 1); });
  await a.wait(() => window.__game.sim.body.destroyed, 6000);
  const end = await a.run(() => window.__game.sim.body.destroyedReason);
  check(end === 'Went down with Bravo', 'who rides goes down with it', end);
  check(a.errors.length + b.errors.length === 0, 'no errors in either console', [...a.errors, ...b.errors].slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'the run finished', String(e).slice(0, 300));
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
