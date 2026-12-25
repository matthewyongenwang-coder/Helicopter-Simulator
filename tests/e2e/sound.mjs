// What the ground vehicles really sound like: the game's own sound code, driven by its own physics,
// recorded faster than real time in Chromium. Each vehicle idles, pulls away over rolling ground,
// holds its speed, turns and brakes. Writes a WAV of each to tests/e2e/out/ and fails if one ticks.
//
//   node tests/e2e/sound.mjs [vehicle ...] [--tag=name]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const args = process.argv.slice(2), tag = args.find((a) => a.startsWith('--tag='))?.slice(6) ?? 'drive';
const ids = args.filter((a) => !a.startsWith('--'));
if (!ids.length) ids.push('mbt', 'ifv', 'spaa', 'samtruck', 'rocket', 'humvee', 'lav', 'repair', 'drone');
const SR = 48000, SECONDS = 24;

const server = await createServer({ root, logLevel: 'error', server: { port: 5241, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await launch();
let failed = false;

/** In the page: one vehicle's drive through the real FlightAudio, as mono samples. */
async function record({ id, SR, SECONDS }) {
  const { FlightAudio } = await import('/src/audio/audio.ts');
  const { VEHICLES } = await import('/src/data/vehicles.ts');
  const { Simulation } = await import('/src/sim/simulation.ts');
  const { FlatEnvironment } = await import('/src/sim/environment.ts');
  const Q = 128, ctx = new OfflineAudioContext(1, SR * SECONDS, SR);
  window.AudioContext = function () { return ctx; };
  // Rolling grassland with ruts.
  const high = (x, z) => 2.5 * Math.sin(z / 24) * Math.cos(x / 31) + 0.12 * Math.sin(z / 2.3 + x / 5);
  const env = new FlatEnvironment();
  env.surface = (x, z, y, o) => {
    const e = 0.2, h = high(x, z), sx = (high(x + e, z) - h) / e, sz = (high(x, z + e) - h) / e, l = Math.hypot(sx, 1, sz);
    o.height = h; o.nx = -sx / l; o.ny = 1 / l; o.nz = -sz / l; o.kind = 0;
  };
  const sim = new Simulation(VEHICLES[id], env, { x: 0, y: high(0, 0), z: 0, heading: 0 });
  sim.run(2);
  const audio = new FlightAudio();
  audio.setAircraft(VEHICLES[id], {});
  audio.unlock();
  // Every sound baked and none still on its way.
  const bank = audio['bank'];
  for (let seen = -1, still = 0; still < 8; await new Promise((r) => setTimeout(r, 250))) {
    const n = [...bank.values()].reduce((s, t) => s + t.length, 0);
    still = n === seen && bank.has('burner') ? still + 1 : 0;
    seen = n;
  }
  const v = sim.body, dt = 1 / 60, keys = [[2, 'down', 'KeyW'], [13, 'down', 'KeyD'], [15, 'up', 'KeyD'], [18, 'up', 'KeyW'], [18, 'down', 'Space'], [22, 'up', 'Space']];
  let impacts = v.tel.impactCount, contacts = 0;
  const say = audio.impact.bind(audio);
  audio.impact = (s) => { contacts++; say(s); };
  const step = (t) => {
    while (keys.length && keys[0][0] <= t) { const [, how, k] = keys.shift(); how === 'down' ? sim.keyDown(k) : sim.keyUp(k); }
    sim.run(dt);
    const T = v.tel;
    audio.update({ dt, rotorN: v.rotorN, engineOn: true, load: 0, torque: T.torque, airspeed: T.airspeed, slapBoost: 0, vibration: T.vibration, warnings: 0, cockpit: false, precip: 0, snow: false, paused: false, destroyed: v.destroyed, autohover: false, afterburner: false, groundSpeed: T.groundSpeed, servo: 0, steer: v.steer, soft: true });
    if (T.impactCount !== impacts) { impacts = T.impactCount; audio.impact(T.lastImpact); }
  };
  step(0);
  for (let f = 1; f < SECONDS * 60; f++) {
    const at = (Math.round((f * dt * SR) / Q) * Q) / SR;
    void ctx.suspend(at).then(() => { step(at); void ctx.resume(); });
  }
  const d = (await ctx.startRendering()).getChannelData(0), i16 = new Int16Array(d.length);
  for (let i = 0; i < d.length; i++) i16[i] = Math.max(-1, Math.min(1, d[i])) * 32767;
  let s = '';
  const u8 = new Uint8Array(i16.buffer);
  for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768));
  return { b64: btoa(s), contacts, top: v.tel.groundSpeed, dead: v.destroyed };
}

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Loudness, and ticks a second: moments when the treble jumps to over three times what it is around them. */
function measure(x, a, b) {
  const i0 = a * SR, n = (b - a) * SR, W = SR * 0.002, env = [], k = Math.exp((-2 * Math.PI * 1500) / SR);
  let lp = 0, lp2 = 0, acc = 0, sum = 0, treble = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i0 + i] / 32768;
    sum += v * v;
    lp += (1 - k) * (v - lp);
    const h = v - lp;
    lp2 += (1 - k) * (h - lp2);
    const hh = h - lp2;
    treble += hh * hh;
    acc += hh * hh;
    if (i % W === W - 1) { env.push(Math.sqrt(acc / W)); acc = 0; }
  }
  const rms = Math.sqrt(sum / n);
  let ticks = 0;
  for (let i = 25; i < env.length - 25; i++) {
    if (env[i] < env[i - 1] || env[i] <= env[i + 1] || env[i] < rms * 0.06) continue;
    const around = env.slice(i - 25, i + 26).sort((p, q) => p - q)[25];
    if (env[i] > 3 * around) ticks++;
  }
  return { db: 20 * Math.log10(rms + 1e-9), treble: Math.sqrt(treble / n) / rms, ticks: ticks / (b - a) };
}

try {
  const pages = await Promise.all(ids.map(async (id) => {
    const page = await browser.newPage();
    page.on('pageerror', (e) => { console.log('FAIL  page error', id, String(e)); failed = true; });
    await page.route('**/blank.html', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>sound</title>' }));
    await page.goto(base + 'blank.html');
    return [id, await page.evaluate(record, { id, SR, SECONDS })];
  }));
  for (const [id, r] of pages) {
    const pcm = Buffer.from(r.b64, 'base64');
    writeFileSync(join(out, `sound-${tag}-${id}.wav`), wav(pcm));
    const x = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
    const part = Object.entries({ idle: [0.5, 2], pull: [2.5, 7], cruise: [8, 13], brake: [18, 21] }).map(([name, [a, b]]) => [name, measure(x, a, b)]);
    const worst = Math.max(...part.map(([, m]) => m.ticks)), ok = worst < 3 && !r.dead;
    if (!ok) failed = true;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(9)} contacts ${String(r.contacts).padStart(4)}  ${part.map(([n, m]) => `${n} ${m.db.toFixed(0)} dB, treble ${m.treble.toFixed(2)}, ${m.ticks.toFixed(1)} ticks/s`).join('  |  ')}`);
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
