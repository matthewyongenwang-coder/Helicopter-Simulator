// Shared effects end-to-end: two pilots through a local relay. Checks that a newcomer takes on
// the room's time and weather, that a change made from the menu reaches everyone, that one
// pilot's rounds are drawn as tracers for the other, that a missile locked on a pilot is marked
// incoming for them, and that blasts and an aircraft blowing up show for both.
//
//   RELAY=ws://localhost:8787 node tests/e2e/sync.mjs
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './launch.mjs';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = join(here, 'out');
mkdirSync(out, { recursive: true });

const relayWs = process.env.RELAY ?? 'ws://localhost:8787';
const relayHttp = relayWs.replace(/^ws/, 'http');
if (!(await fetch(relayHttp + '/').then((r) => r.ok, () => false))) {
  console.log(`FAIL  relay not running at ${relayHttp}: start it with \`npm run dev\` in relay/`);
  process.exit(1);
}
process.env.VITE_RELAY_URL = relayWs;

const server = await createServer({ root, logLevel: 'error', server: { port: 5199, strictPort: false } });
await server.listen();
const seed = 'sync-' + Math.random().toString(36).slice(2, 8);
const base = `${server.resolvedUrls.local[0]}?seed=${seed}&quality=low&online=1&autostart=1`;

const browser = await launch();
let failed = false;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failed = true;
};

async function pilot(name, query) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.addInitScript((n) => localStorage.setItem('helisim.settings.v1', JSON.stringify({ callsign: n, quality: 'low' })), name);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.location().url) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base + query);
  await page.waitForFunction(() => window.__game?.ready && window.__net()?.client.status === 'online', null, { timeout: 90000 });
  // Count what is drawn from the other pilot: remote blasts, muzzle flashes, aircraft blowing up.
  await page.evaluate(() => {
    const g = window.__game;
    window.__seen = { booms: 0, blowUps: 0, enemyFire: 0 };
    const cv = g.combatView, up = cv.update.bind(cv);
    cv.update = (dt, ev, ...rest) => {
      for (const e of ev) {
        if (e.type === 'explosion' && e.remote) window.__seen.booms++;
        if (e.type === 'enemyFire' && e.remote) window.__seen.enemyFire++;
      }
      return up(dt, ev, ...rest);
    };
    const fx = g.effects, bu = fx.blowUp.bind(fx);
    fx.blowUp = (...a) => {
      window.__seen.blowUps++;
      return bu(...a);
    };
  });
  return { page, errors, ctx };
}

const sky = (p) => p.page.evaluate(() => {
  const w = window.__game.weather;
  return { hour: w.hour, target: w.target, mode: w.mode, daylight: window.__game.sky.daylight, follower: w.follower };
});

try {
  // Alpha flies at night in a storm; Bravo starts on a clear morning.
  const a = await pilot('Alpha', '&hour=22&weather=storm');
  await a.page.waitForTimeout(500);
  const b = await pilot('Bravo', '&hour=9&weather=clear');
  check(true, 'two pilots load and connect');
  // Opposite sides, so one can lock the other.
  await a.page.evaluate(() => window.__net().setTeam(0));
  await b.page.evaluate(() => window.__net().setTeam(1));

  await b.page.waitForFunction(() => window.__game.weather.target === 'storm', null, { timeout: 8000 }).catch(() => {});
  await b.page.waitForTimeout(300);
  let sa = await sky(a), sb = await sky(b);
  check(Math.abs(sa.hour - sb.hour) < 0.05, 'the newcomer takes on the room’s time of day', `Alpha ${sa.hour.toFixed(2)} h, Bravo ${sb.hour.toFixed(2)} h`);
  check(sb.target === 'storm' && sb.mode === 'storm', 'and its weather', `Bravo ${sb.mode}/${sb.target}`);
  check(Math.abs(sa.daylight - sb.daylight) < 0.05, 'both see the same daylight', `${sa.daylight.toFixed(2)} vs ${sb.daylight.toFixed(2)}`);
  check(!sa.follower && sb.follower, 'the pilot here longest keeps the weather');

  // Bravo changes the weather and time from the menu: it reaches Alpha.
  await b.page.evaluate(() => {
    window.__game.weather.setMode('snow');
    window.__game.weather.setHour(14);
  });
  await a.page.waitForFunction(() => window.__game.weather.target === 'snow', null, { timeout: 6000 }).catch(() => {});
  sa = await sky(a);
  check(sa.target === 'snow' && Math.abs(sa.hour - 14) < 0.1, 'a change made by another pilot reaches everyone', `Alpha ${sa.target} ${sa.hour.toFixed(2)} h`);

  // Pause Alpha: the room's clock keeps running.
  const h0 = (await sky(a)).hour;
  await a.page.evaluate(() => (window.__game.paused = true));
  await a.page.waitForTimeout(2500);
  const h1 = (await sky(a)).hour;
  await a.page.evaluate(() => (window.__game.paused = false));
  check(h1 > h0, 'the clock runs on while a pilot is paused', `${h0.toFixed(3)} → ${h1.toFixed(3)}`);

  // Face each other 300 m apart.
  const at = await a.page.evaluate(() => {
    const g = window.__game, p = g.sim.heli.pos;
    g.setPose(p.x, p.z, 200, 0, 0);
    return { x: p.x, z: p.z };
  });
  await b.page.evaluate((s) => window.__game.setPose(s.x, s.z - 300, 200, 180, 0), at);
  await a.page.waitForFunction(() => [...window.__net().peers.values()].some((q) => q.shown), null, { timeout: 10000 });
  await b.page.waitForFunction(() => [...window.__net().peers.values()].some((q) => q.shown), null, { timeout: 10000 });
  await a.page.waitForTimeout(1000);

  // Alpha fires the gun: Bravo draws Alpha's rounds.
  await a.page.evaluate(() => (window.__game.gunHeld = true));
  const rounds = await b.page.waitForFunction(() => {
    const n = window.__game.combat.bullets.filter((q) => q.remote && q.tracer).length;
    return n > 0 ? n : null;
  }, null, { timeout: 5000, polling: 30 }).then((h) => h.jsonValue(), () => 0);
  await b.page.waitForTimeout(300);
  await b.page.screenshot({ path: join(out, 'sync-bravo-sees-tracers.png') });
  await a.page.evaluate(() => (window.__game.gunHeld = false));
  check(rounds > 0, 'Alpha’s tracers are drawn for Bravo', `${rounds} in flight`);
  const firing = await b.page.evaluate(() => window.__seen.enemyFire);
  check(firing > 0, 'with muzzle flashes at Alpha’s gun', `${firing}`);

  // Alpha fires a missile locked on Bravo: Bravo sees it, marked incoming.
  // (Only the other side can be locked: put Bravo on it.)
  await a.page.evaluate(() => window.__net().setTeam(0));
  await b.page.evaluate(() => window.__net().setTeam(1));
  await a.page.waitForFunction(() => window.__game.combat.pilots.length > 0, null, { timeout: 5000 }).catch(() => {});
  await a.page.evaluate(() => {
    const g = window.__game, c = g.combat;
    c.lock.pilot = c.pilots[0];
    c.lock.locked = true;
    c.fireMissile(g.player);
  });
  const marked = await b.page.waitForFunction(() => {
    const g = window.__game, m = g.combat.missiles.find((q) => q.remote?.atMe);
    const mark = [...document.querySelectorAll('.marker.missile')].some((e) => e.style.display !== 'none');
    return m && mark ? { d: Math.round(Math.hypot(m.x - g.sim.heli.pos.x, m.y - g.sim.heli.pos.y, m.z - g.sim.heli.pos.z)) } : null;
  }, null, { timeout: 5000, polling: 30 }).then((h) => h.jsonValue(), () => null);
  await b.page.screenshot({ path: join(out, 'sync-bravo-incoming.png') });
  check(!!marked, 'Alpha’s missile flies for Bravo with an incoming marker', marked ? `${marked.d} m out` : '');
  const warned = await b.page.evaluate(() => window.__game.combat.incoming);
  check(warned >= 1, 'and counts as incoming for the warning', `incoming ${warned}`);
  const ended = await b.page.waitForFunction(() => window.__seen.booms > 0 && !window.__game.combat.missiles.some((q) => q.remote), null, { timeout: 15000 }).then(() => true, () => false);
  check(ended, 'its blast shows for Bravo and the track ends');

  // Alpha is shot down: Bravo sees Alpha blow up.
  const before = await b.page.evaluate(() => window.__seen.blowUps);
  await a.page.evaluate(() => window.__game.sim.heli.takeHit(5, 'test', 1));
  const blew = await b.page.waitForFunction((n) => window.__seen.blowUps > n, before, { timeout: 5000 }).then(() => true, () => false);
  await b.page.waitForTimeout(600);
  await b.page.screenshot({ path: join(out, 'sync-bravo-sees-alpha-explode.png') });
  check(blew, 'Alpha blowing up shows for Bravo');

  check(a.errors.length === 0 && b.errors.length === 0, 'no console errors', [...a.errors, ...b.errors].slice(0, 3).join(' | '));
} catch (err) {
  check(false, 'test ran', String(err));
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
