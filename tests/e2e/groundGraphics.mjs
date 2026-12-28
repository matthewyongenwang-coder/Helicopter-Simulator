// Drive on a generated road, switch crew views and compare the same scene
// in rain, fog and daylight. Run with node tests/e2e/groundGraphics.mjs.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';

const out = fileURLToPath(new URL('./out/', import.meta.url));
mkdirSync(out, { recursive: true });
const server = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), logLevel: 'error' });
await server.listen();
const browser = await launch();

async function drive(id, quality) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = new Set();
  page.on('pageerror', e => errors.add(e.message));
  page.on('console', m => {
    if ((m.type() === 'error' || /GL_INVALID|shader error/i.test(m.text())) && !/favicon/.test(m.location().url)) errors.add(m.text());
  });
  const wait = () => page.waitForFunction(() => {
    const g = window.__game;
    return g?.ready && g.terrain.settled && g.props.settled;
  }, null, { timeout: 90000 });
  const snap = async name => {
    await page.waitForTimeout(750);
    await page.screenshot({ path: out + [id, quality, name].join('-') + '.png' });
    assert.equal(await page.evaluate(() => window.__game.engine.renderer.getContext().getError()), 0);
    assert.deepEqual([...errors], []);
  };
  await page.goto(server.resolvedUrls.local[0] + '?seed=K7M2-QX9&autostart=1&hour=9&weather=clear&aircraft=' + id + '&quality=' + quality);
  await wait();
  assert.equal(await page.evaluate(() => window.__game.aircraft.id), id);
  await snap('base');
  await page.evaluate(() => {
    const g = window.__game, p = g.sim.body.pos;
    const roads = g.world.roads.inRect(p.x - 15000, p.z - 15000, p.x + 15000, p.z + 15000);
    for (const { points } of roads) {
      const i = points.findIndex((q, i) => i > 10 && i < points.length - 10 && !q.bridge && q.y > 3 && g.world.density(q.x, q.z) < 0.02);
      if (i < 0) continue;
      const a = points[i], b = points[i + 1];
      g.setPose(a.x, a.z, 0, Math.atan2(b.x - a.x, a.z - b.z) * 180 / Math.PI);
      return;
    }
    throw Error('No dry road found');
  });
  await wait();
  await snap('road');
  const before = await page.evaluate(() => {
    const g = window.__game, { x, z } = g.sim.body.pos;
    const s = g.sky.sun.shadow;
    return { x, z, time: performance.now(), frames: g.frames, atlas: s.map?.width ?? 0,
      near: s.getCamera(0).right, far: s.getCamera(1).right, post: !!g.engine.postfx };
  });
  assert.equal(before.post, quality !== 'low');
  assert.equal(before.atlas > 0 && before.far > before.near, quality !== 'low');
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(3000);
  await page.keyboard.up('KeyW');
  const result = await page.evaluate(b => {
    const g = window.__game, v = g.sim.body;
    return { distance: Math.round(Math.hypot(v.pos.x - b.x, v.pos.z - b.z)), destroyed: v.destroyed,
      fps: Math.round(1000 * (g.frames - b.frames) / (performance.now() - b.time)), scale: g.engine.resolution.scale };
  }, before);
  console.log(id, quality, result);
  assert.ok(!result.destroyed && result.distance > 2);
  await page.keyboard.down('Space');
  await snap('driving');
  await page.keyboard.up('Space');
  for (const view of ['crew', 'sight', 'chase']) {
    await page.keyboard.press('KeyC');
    await snap(view);
    assert.equal(await page.evaluate(() => {
      const rig = window.__game.rig;
      return rig.sight ? 'sight' : rig.mode === 'cockpit' ? 'crew' : 'chase';
    }), view);
  }
  for (const [weather, hour] of [['rain', 15], ['fog', 7], ['clear', 23]]) {
    await page.evaluate(([mode, hour]) => {
      const g = window.__game;
      g.weather.setMode(mode, true);
      g.weather.setHour(hour);
    }, [weather, hour]);
    await snap(weather);
    assert.equal(await page.evaluate(() => window.__game.engine.wetness.value > 0), weather === 'rain');
  }
  await page.close();
}

try {
  await drive('humvee', 'medium');
  await drive('mbt', 'high');
  await drive('humvee', 'low');
} finally {
  await browser.close();
  await server.close();
}
