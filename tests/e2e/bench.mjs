// Frame-cost benchmark: draws fixed scenes with the frame loop stopped, waiting for the GPU
// after every frame, so the numbers are the true cost of a frame and not the display's rate.
//
//   node tests/e2e/bench.mjs [--quality=high] [--seed=smoke] [--dpr=2] [--scenes=city,forest] [--shots=1] [--frames=60]
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './launch.mjs';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const quality = args.quality ?? 'high';
const seed = args.seed ?? 'smoke';
const frames = Number(args.frames ?? 60);
const tag = args.tag ?? quality;

const server = await createServer({ root: join(here, '..', '..'), logLevel: 'error', server: { port: 5210, strictPort: false, hmr: false } });
await server.listen();
// Playwright's own Chromium if it is installed, else the Chrome on this machine.
const browser = await launch(['--enable-precise-memory-info']);
const page = await browser.newPage({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: Number(args.dpr ?? 2) });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));

/** Scenes: where to hover, the hour, and anything to set off before measuring. */
const SCENES = {
  city: { at: 'city', alt: 60, hour: 11 },
  cityhigh: { at: 'city', alt: 350, hour: 16 },
  forest: { at: 'forest', alt: 25, hour: 11 },
  mountain: { at: 'mountain', alt: 200, hour: 9 },
  night: { at: 'city', alt: 80, hour: 0.5 },
  nightforest: { at: 'forest', alt: 40, hour: 0.5 },
  battle: { at: 'town', alt: 45, hour: 13, blasts: 12 },
  cockpit: { at: 'city', alt: 60, hour: 11, cam: 'cockpit' },
};
const names = (args.scenes ?? Object.keys(SCENES).join(',')).split(',');

try {
  await page.goto(`${server.resolvedUrls.local[0]}?seed=${seed}&quality=${quality}&weather=clear&hour=11`);
  await page.waitForFunction(() => window.__game?.ready, null, { timeout: 60000 });
  await page.evaluate(() => {
    window.__title.close();
    window.__menu.close();
    window.__game.setMode('fly');
    // Frames here run back to back, so the resolution must not chase them: the quality's own start size.
    const res = window.__game.engine.resolution;
    if (res) res.enabled = false;
    document.getElementById('ui').classList.add('on');
  });
  console.log(`${'scene'.padEnd(12)} ${'best'.padStart(8)} ${'median'.padStart(8)} ${'p95'.padStart(8)} ${'cpu'.padStart(8)} ${'tris'.padStart(8)} ${'calls'.padStart(6)}`);
  for (const name of names) {
    const s = SCENES[name];
    await page.evaluate(({ s }) => {
      const g = window.__game;
      const t = g.debugTargets();
      let x = 0, z = 0;
      if (s.at === 'city') ({ x, z } = t.city ?? t.town);
      else if (s.at === 'town') ({ x, z } = t.town ?? t.city);
      else {
        // Look outward for thick woods or high ground.
        const p = g.sim.body.pos;
        let best = -1;
        for (let r = 500; r < 20000; r += 500) for (let k = 0; k < 16; k++) {
          const a = (k / 16) * Math.PI * 2, qx = p.x + Math.cos(a) * r, qz = p.z + Math.sin(a) * r;
          const u = g.world.surfaceAt(qx, qz), h = g.world.height(qx, qz);
          const v = s.at === 'forest' ? (h > 2 ? u.trees : 0) - r / 1e5 : h / 1000 - r / 1e5;
          if (v > best) { best = v; x = qx; z = qz; }
        }
      }
      g.weather.setHour(s.hour);
      g.setPose(x, z, s.alt, 35);
      g.rig.mode = s.cam ?? 'chase';
    }, { s });
    await page.waitForTimeout(300);
    await page.waitForFunction(() => window.__game.ready && window.__game.pool.pending === 0, null, { timeout: 60000 });
    const r = await page.evaluate(async ({ s, frames }) => {
      const g = window.__game, gl = g.engine.renderer.getContext();
      g.stop();
      const px = new Uint8Array(4);
      // Hold the aircraft still: the scene is the same every run.
      const h = g.sim.body, x = h.pos.x, y = h.pos.y, z = h.pos.z;
      const info = g.engine.renderer.info;
      info.autoReset = false;
      if (s.blasts) for (let i = 0; i < s.blasts; i++) {
        const a = i * 2.4, bx = x + 60 * Math.cos(a) + 80, bz = z + 60 * Math.sin(a) - 110;
        g.injected.push({ type: 'explosion', x: bx, y: g.env.ground(bx, bz) + 0.5, z: bz, size: 1.5 + (i % 3), remote: true });
      }
      const all = [], cpu = [];
      let tris = 0, calls = 0;
      for (let i = 0; i < frames + 15; i++) {
        h.pos.x = x; h.pos.y = y; h.pos.z = z;
        h.vel.x = h.vel.y = h.vel.z = 0;
        info.reset();
        const t0 = performance.now();
        g.frame(1 / 60);
        const t1 = performance.now();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const t2 = performance.now();
        if (i >= 15) { all.push(t2 - t0); cpu.push(t1 - t0); }
        tris = info.render.triangles; calls = info.render.calls;
        if (i % 10 === 9) await new Promise((q) => setTimeout(q, 0));
      }
      info.autoReset = true;
      const q = (a, p) => [...a].sort((m, n) => m - n)[Math.floor(a.length * p)];
      return { best: [...all].sort((m, n) => m - n).slice(0, 5).reduce((m, n) => m + n) / 5, med: q(all, 0.5), p95: q(all, 0.95), cpu: q(cpu, 0.5), tris, calls };
    }, { s, frames });
    console.log(`${name.padEnd(12)} ${r.best.toFixed(1).padStart(8)} ${r.med.toFixed(1).padStart(8)} ${r.p95.toFixed(1).padStart(8)} ${r.cpu.toFixed(1).padStart(8)} ${(r.tris / 1e6).toFixed(2).padStart(7)}M ${String(r.calls).padStart(6)}`);
    if (args.shots) await page.screenshot({ path: join(out, `bench_${tag}_${name}.jpg`), type: 'jpeg', quality: 85, scale: 'css' });
    await page.evaluate(() => window.__game.start());
  }
} catch (e) {
  console.log('FAILED', e);
}
if (errors.length) console.log('console errors:', [...new Set(errors)].slice(0, 5).join('\n').slice(0, 3000));
await browser.close();
await server.close();
process.exit(errors.length ? 1 : 0);
