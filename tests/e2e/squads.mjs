// Infantry end to end: the squads at the home pad appear, stand and walk, one crosses the city
// to a chosen spot, and they cost next to nothing. Saves close-up screenshots.
//
//   node tests/e2e/squads.mjs
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const server = await createServer({ root: join(here, '..', '..'), logLevel: 'error', server: { port: 5197, strictPort: false } });
await server.listen();
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL, headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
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
  check(true, 'two squads are out by the home pad');
  await page.addStyleTag({ content: '#ui, #hud, #overlays, #menu { visibility: hidden !important; }' });
  /** A camera `d` metres from soldier `k` of squad `i`, `up` metres above their feet, from `side` rad off their front. */
  const shot = async (name, i, k, d, up, side) => {
    await page.evaluate(([i, k, d, up, side]) => {
      const g = window.__game, s = g.squads.squads[i], m = s.soldiers[k], a = m.heading + side;
      g.debugCam = { x: m.x + Math.sin(a) * d, y: m.y + up, z: m.z - Math.cos(a) * d, tx: m.x, ty: m.y + 0.95, tz: m.z };
    }, [i, k, d, up, side]);
    await page.waitForTimeout(120);
    await page.screenshot({ path: join(out, `squad-${name}.png`) });
  };
  await page.waitForTimeout(1500);
  await shot('close', 0, 0, 3.4, 1.5, 0.6);
  await shot('ring', 0, 0, 13, 4, 0.9);
  const drawn = await page.evaluate(() => ({ n: window.__game.squadView.mesh.count, on: window.__game.squadView.mesh.visible }));
  check(drawn.on && drawn.n === 12, 'all twelve soldiers are drawn', JSON.stringify(drawn));

  await page.waitForFunction(() => window.__game.squads.squads[1].state === 'move' && window.__game.squads.squads[1].soldiers.every((m) => m.filed), null, { timeout: 40000 });
  await shot('walk', 1, 1, 4.5, 1.3, 1.45);
  await shot('file', 1, 2, 14, 3, 0.6);
  const p0 = await page.evaluate(() => window.__game.squads.squads[1].soldiers.map((m) => [m.x, m.z]));
  await page.waitForTimeout(2000);
  const moved = await page.evaluate((p) => window.__game.squads.squads[1].soldiers.map((m, k) => Math.hypot(m.x - p[k][0], m.z - p[k][1])), p0);
  check(moved.every((d) => d > 2 && d < 6), 'the patrol walks', moved.map((d) => d.toFixed(1)).join(' '));

  // Six hundred metres off at a run; the way there is worked out in the background.
  await page.evaluate(() => {
    const g = window.__game, s = g.squads.squads[0];
    const x = s.x + 420, z = s.z + 420;
    g.squads.order(s.id, x, z, true);
  });
  const t0 = Date.now();
  await page.waitForFunction(() => window.__game.squads.squads[0].state === 'move', null, { timeout: 20000 });
  check(true, 'a squad sent 600 m sets off', `after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  await page.waitForTimeout(6000);
  await shot('run', 0, 1, 5, 1.3, 1.3);
  await shot('street', 0, 2, 24, 7, 0.4);

  // Eight squads on the move: the time they take from each frame.
  const cost = await page.evaluate(async () => {
    const g = window.__game, S = g.squads;
    const h = S.squads[1];
    for (let k = 0; k < 6; k++) {
      const q = S.add(k & 1, h.x + (k % 3) * 6, h.z + (k >> 1) * 6, 0);
      S.order(q.id, h.x + 300 * Math.cos(k), h.z + 300 * Math.sin(k));
    }
    const up = S.update.bind(S), vu = g.squadView.update.bind(g.squadView);
    const ms = [];
    let t = 0;
    S.update = (dt) => { const a = performance.now(); up(dt); t = performance.now() - a; };
    g.squadView.update = (dt, w) => { const a = performance.now(); vu(dt, w); ms.push(t + performance.now() - a); };
    await new Promise((r) => setTimeout(r, 8000));
    S.update = up; g.squadView.update = vu;
    ms.sort((a, b) => a - b);
    return { frames: ms.length, mean: ms.reduce((a, b) => a + b, 0) / ms.length, p99: ms[Math.floor(ms.length * 0.99)], max: ms[ms.length - 1], frame: g.frameMs };
  });
  check(cost.mean < 0.5, 'eight squads take under 0.5 ms a frame', JSON.stringify(cost, (k, v) => (typeof v === 'number' ? +v.toFixed(3) : v)));
  check(errors.length === 0, 'no console errors', errors.slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'test ran to the end', String(e));
} finally {
  await browser.close();
  await server.close();
}
console.log(failed ? 'SOME CHECKS FAILED' : 'all passed');
process.exit(failed ? 1 : 0);
