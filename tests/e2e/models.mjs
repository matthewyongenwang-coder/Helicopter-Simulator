// Pictures of a vehicle's model from every side, and from its own seat, so a new one can be looked at
// without flying it anywhere. Written to tests/e2e/out/; fails if a model cannot be built.
//
//   node tests/e2e/models.mjs <vehicle ...> [--gear=0] [--close=0.4]   (close: come nearer, by this share of the way)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const args = process.argv.slice(2), ids = args.filter((a) => !a.startsWith('--'));
if (!ids.length) ids.push('a10');
const gear = !args.includes('--gear=0'), close = Number(args.find((a) => a.startsWith('--close='))?.slice(8) ?? 0);

const server = await createServer({ root, logLevel: 'error', server: { port: 5242, strictPort: false } });
await server.listen();
const browser = await launch();
let failed = false;

/** In the page: one vehicle on a turntable, six views on a sheet. */
async function sheet({ id, gear, close }) {
  // The same copy of three.js the game's own modules use.
  const src = await (await fetch('/src/render/vehicleModels.ts')).text();
  const THREE = await import(src.match(/from "([^"]*three\.js[^"]*)"/)[1]);
  const { VEHICLES } = await import('/src/data/vehicles.ts');
  const { buildVehicleModel } = await import('/src/render/vehicleModels.ts');
  const W = 760, H = 460, r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  r.setSize(W, H, false);
  r.toneMapping = THREE.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.5;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8d99a3);
  scene.add(new THREE.HemisphereLight(0xe8f0ff, 0x6a5c48, 1.7));
  const sun = new THREE.DirectionalLight(0xfff2dd, 3);
  sun.position.set(8, 14, -6);
  scene.add(sun);
  const spec = VEHICLES[id], m = buildVehicleModel(spec);
  if (m.gear) m.gear.visible = gear;
  m.cockpit.visible = false;
  scene.add(m.root);
  m.root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(m.exterior), c = box.getCenter(new THREE.Vector3()), R = box.getSize(new THREE.Vector3()).length() / 2;
  const cam = new THREE.PerspectiveCamera(28, W / H, 0.05, 500), sheet = document.createElement('canvas');
  sheet.width = W * 3;
  sheet.height = H * 2;
  const g = sheet.getContext('2d');
  const at = (i) => g.drawImage(r.domElement, (i % 3) * W, Math.floor(i / 3) * H);
  [[1, 0.32, -0.9], [-1, 0.25, -0.35], [-0.8, 0.5, 1], [0, 0.05, -1], [0.02, 1, 0.01]].forEach((v, i) => {
    cam.position.copy(c).addScaledVector(new THREE.Vector3(...v).normalize(), R * (i === 4 ? 2.7 : 2.2) * (1 - close));
    cam.lookAt(c);
    r.render(scene, cam);
    at(i);
  });
  let tris = 0, draws = 0;
  m.root.traverse((o) => { if (o.isMesh && o.visible) { draws++; tris += (o.geometry.index ?? o.geometry.attributes.position).count / 3; } });
  // From the crew's seat.
  const veh = { throttle: 0.7, gearPos: 1, gearDown: true, rounds: 100, bombs: 2, bombsMax: 2 };
  const tel = { warnings: 0, fuelFraction: 0.8, fuel: 3000, health: 1, time: 1, gLoad: 1, airspeed: 60, verticalSpeed: 0, radarAlt: 90, altitude: 100, heading: 0, pitch: 0, roll: 0, rotorRpm: 0.8, torque: 0.5, groundSpeed: 60, collective: 0.6 };
  let inside = '';
  try {
    m.updateCockpit({ dt: 0.016, tel, veh, att: { pitch: 0, roll: 0, heading: 0 }, engine: 'running', stickPitch: 0, stickRoll: 0, sun: new THREE.Vector3(0.4, 0.8, -0.4), rain: 0, daylight: 1, nearby: [], missions: [], turretYaw: 0 });
    m.cockpit.visible = true;
    for (const o of m.hideInside ?? [m.shell]) o.visible = false;
    const eye = m.crewEye ?? m.eye;
    cam.fov = 75;
    cam.updateProjectionMatrix();
    cam.position.copy(eye);
    cam.lookAt(eye.x, eye.y - 0.25, eye.z - 1);
    r.render(scene, cam);
    at(5);
  } catch (e) { inside = String(e); }
  return { png: sheet.toDataURL('image/png'), tris: Math.round(tris), draws, inside };
}

try {
  for (const id of ids) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.route('**/blank.html', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>models</title>' }));
    await page.goto(server.resolvedUrls.local[0] + 'blank.html');
    try {
      // The first run on a fresh checkout bundles three.js, and Vite then reloads the page.
      const got = await page.evaluate(sheet, { id, gear, close }).catch(async () => {
        await page.waitForLoadState();
        return page.evaluate(sheet, { id, gear, close });
      });
      writeFileSync(join(out, `model-${id}.png`), Buffer.from(got.png.split(',')[1], 'base64'));
      console.log(`PASS  ${id}: ${got.tris} triangles in ${got.draws} meshes${got.inside ? ` (seat not drawn: ${got.inside})` : ''}`);
    } catch (e) {
      failed = true;
      console.log(`FAIL  ${id}: ${e.message}`);
    }
    if (errors.length) console.log(errors.join('\n'));
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
