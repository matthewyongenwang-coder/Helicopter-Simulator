import * as THREE from 'three';
import type { BodyKit } from './lavModel';
import { plated } from './lavModel';
import { DRONE_TRAYS } from '../data/weapons';
import { droneGeometry } from './ordnance';
import type { CrewGeo } from './vehicleInteriors';

type V3 = [number, number, number];

/** What a truck's body tells the ground-vehicle builder. */
export interface TruckBody {
  crew: CrewGeo;
  muzzleZ: number;
  /** The cab's skin, not drawn from the seat: the interior has its own walls, roof and windows. */
  hide: THREE.Object3D[];
  /** What it launches, in firing order. */
  missiles?: THREE.Object3D[];
}

/**
 * The flat-faced cab of the heavy eight-wheelers, standing ahead of the first axle: a sloped
 * windshield in two panes, deep doors, steps, lights set low in a heavy bumper.
 */
function flatCab(b: BodyKit, zf: number, len: number, y0: number, y1: number): Pick<TruckBody, 'crew' | 'hide'> {
  const { d, kit, shell, body, bodyDark, dark, steel, rubber, glass, lamp, amber } = b;
  const W = d.body.width, hw = W / 2 - 0.02, zr = zf + len, sill = y0 + (y1 - y0) * 0.52;
  const cab = new THREE.Group();
  shell.add(cab);
  // Lower box, then the greenhouse leaning in: flat plates, like the real pressed cab.
  kit.geo(cab, body, plated([
    [zf + 0.06, [hw - 0.12, sill], [hw - 0.04, y0 + 0.3], [hw - 0.16, y0]],
    [zf + 0.2, [hw, sill], [hw, y0 + 0.3], [hw - 0.06, y0]],
    [zr, [hw, sill], [hw, y0 + 0.3], [hw - 0.06, y0]],
  ]));
  kit.geo(cab, body, plated([
    [zf + 0.5, [hw - 0.16, y1 - 0.07], [hw - 0.1, y1 - 0.14]],
    [zf + 0.62, [hw - 0.22, y1], [hw - 0.1, y1 - 0.14]],
    [zr, [hw - 0.22, y1], [hw - 0.1, y1 - 0.14]],
  ]));
  // Pillars and the back wall.
  const post = (a: V3, c: V3, r = 0.045) => kit.rod(cab, body, r, a, c, 8);
  for (const sx of [-1, 1]) {
    post([sx * (hw - 0.08), sill, zf + 0.12], [sx * (hw - 0.14), y1 - 0.1, zf + 0.54], 0.055);
    kit.box(cab, body, 0.07, y1 - sill, 0.1, sx * (hw - 0.05), (y1 + sill) / 2 - 0.05, zf + 1.42, 0, 0, sx * 0.07);
    kit.box(cab, glass, 0.025, y1 - sill - 0.17, 0.82, sx * (hw - 0.05), (y1 + sill) / 2 - 0.05, zf + 0.96, 0, 0, sx * 0.07);
    kit.box(cab, body, 0.07, y1 - sill, len - 1.46, sx * (hw - 0.05), (y1 + sill) / 2 - 0.05, (zf + 1.46 + zr) / 2, 0, 0, sx * 0.07);
    // Door: a proud panel with its handle, hinges, the step under it and a grab rail behind.
    kit.box(shell, bodyDark, 0.05, sill - y0 - 0.12, 1.1, sx * (hw + 0.005), (sill + y0) / 2 + 0.02, zf + 0.86);
    kit.box(shell, steel, 0.04, 0.035, 0.16, sx * (hw + 0.045), sill - 0.18, zf + 1.24);
    for (const y of [y0 + 0.28, sill - 0.12]) kit.cyl(shell, steel, 0.022, 0.022, 0.12, sx * (hw + 0.03), y, zf + 0.34, 'y', 8);
    kit.rod(shell, steel, 0.016, [sx * (hw + 0.07), y0 + 0.35, zf + 1.52], [sx * (hw + 0.07), sill + 0.35, zf + 1.52]);
    for (const k of [0, 1]) {
      kit.box(shell, steel, 0.26, 0.03, 0.5, sx * (hw - 0.08), y0 - 0.12 - k * 0.26, zf + 0.86);
      for (const z of [0.64, 1.08]) kit.box(shell, dark, 0.03, 0.27, 0.03, sx * (hw - 0.08), y0 - 0.02 - k * 0.26, zf + z);
    }
    // Mirrors on their tubular arms.
    kit.rod(shell, dark, 0.014, [sx * (hw - 0.1), y1 - 0.2, zf + 0.42], [sx * (hw + 0.3), y1 - 0.26, zf + 0.3]);
    kit.rod(shell, dark, 0.014, [sx * (hw - 0.03), sill + 0.05, zf + 0.22], [sx * (hw + 0.3), sill + 0.12, zf + 0.3]);
    kit.box(shell, dark, 0.2, 0.42, 0.05, sx * (hw + 0.3), (y1 + sill) / 2 - 0.03, zf + 0.3);
    // Windshield pane and its wiper.
    const pane = new THREE.BufferGeometry(), xi = 0.035 * sx, xl = sx * (hw - 0.13), xt = sx * (hw - 0.19);
    const p0: V3 = [xi, sill + 0.03, zf + 0.13], p1: V3 = [xl, sill + 0.03, zf + 0.13], p2: V3 = [xt, y1 - 0.13, zf + 0.53], p3: V3 = [xi, y1 - 0.13, zf + 0.53];
    const q = sx > 0 ? [p0, p2, p1, p0, p3, p2] : [p0, p1, p2, p0, p2, p3];
    pane.setAttribute('position', new THREE.Float32BufferAttribute(q.flat(), 3));
    pane.setAttribute('uv', new THREE.Float32BufferAttribute(new Array(12).fill(0), 2));
    pane.computeVertexNormals();
    kit.geo(cab, glass, pane);
    kit.rod(cab, dark, 0.008, [sx * 0.5, sill + 0.03, zf + 0.1], [sx * 0.28, sill + 0.42, zf + 0.33]);
    // Lights set into the bumper, a brush guard over them, a towing shackle beside.
    kit.box(shell, dark, 0.36, 0.22, 0.06, sx * (hw - 0.3), y0 + 0.02, zf - 0.1);
    kit.cyl(shell, lamp, 0.085, 0.085, 0.03, sx * (hw - 0.37), y0 + 0.02, zf - 0.14, 'z', 16);
    kit.cyl(shell, amber, 0.045, 0.045, 0.03, sx * (hw - 0.2), y0 + 0.02, zf - 0.14, 'z', 12);
    for (const dx of [-0.13, 0.13]) kit.rod(shell, steel, 0.012, [sx * (hw - 0.3) + dx, y0 - 0.11, zf - 0.17], [sx * (hw - 0.3) + dx, y0 + 0.15, zf - 0.17]);
    kit.geo(shell, steel, new THREE.TorusGeometry(0.06, 0.018, 6, 14), sx * 0.42, y0 - 0.12, zf - 0.17, 0.4);
    kit.box(shell, rubber, 0.42, 0.34, 0.03, sx * (d.running.track / 2), y0 - 0.18, zr + 0.02);
  }
  // The windshield's frame, the back wall, and the face: a ribbed intake with a tow bar stowed across it.
  kit.box(cab, body, 0.07, 0.62, 0.05, 0, (sill + y1) / 2 - 0.04, zf + 0.33, 0.55);
  kit.box(cab, body, W - 0.24, 0.07, 0.07, 0, sill + 0.01, zf + 0.12);
  kit.box(cab, body, W - 0.36, 0.08, 0.08, 0, y1 - 0.1, zf + 0.55);
  kit.box(cab, bodyDark, W - 0.26, y1 - sill - 0.02, 0.05, 0, (y1 + sill) / 2, zr - 0.02);
  kit.box(shell, dark, 1.26, 0.42, 0.04, 0, (sill + y0) / 2 + 0.16, zf + 0.04);
  for (let k = 0; k < 7; k++) kit.box(shell, bodyDark, 1.22, 0.025, 0.05, 0, (sill + y0) / 2 - 0.02 + k * 0.06, zf + 0.02, 0.5);
  kit.box(shell, bodyDark, W, 0.26, 0.2, 0, y0 - 0.0, zf - 0.02);
  kit.box(shell, dark, W - 0.2, 0.1, 0.14, 0, y0 - 0.17, zf);
  for (const sx of [-1, 1]) kit.rod(shell, dark, 0.03, [0, sill - 0.02, zf - 0.03], [sx * 0.62, y0 + 0.2, zf - 0.03], 8);
  // Air horns, clearance lights along the brow, and a hatch.
  for (let k = 0; k < 5; k++) kit.box(shell, amber, 0.07, 0.035, 0.05, -0.7 + k * 0.35, y1 + 0.015, zf + 0.66);
  const xs = hw - 0.12;
  const crew: CrewGeo = {
    cls: d.class, hull: true, eye: new THREE.Vector3(0.46, y1 - 0.42, zf + 1.18), gunY: d.turret.gunY, th: y1 - 0.03, floorY: y0 + 0.05, ringR: 0,
    outline: [[-xs, zf + 0.12], [xs, zf + 0.12], [xs, zr - 0.05], [-xs, zr - 0.05]],
  };
  return { crew, hide: [cab] };
}

/** Diagonal warning stripes across a beam. */
function stripes(b: BodyKit, w: number, x: number, y: number, z: number, h = 0.16): void {
  const { kit, shell } = b, n = Math.max(3, Math.round(w / 0.17));
  const red = new THREE.MeshStandardMaterial({ color: 0x9c2f22, roughness: 0.55, metalness: 0.1 }), white = new THREE.MeshStandardMaterial({ color: 0xc9c6b8, roughness: 0.6, metalness: 0.1 });
  for (let k = 0; k < n; k++) kit.box(shell, k % 2 ? white : red, w / n - 0.004, h, 0.02, x - w / 2 + ((k + 0.5) * w) / n, y, z);
}

/** The rear half's chassis furniture both trucks have: engine house behind the cab, fuel tank, fenders, tail. */
function chassis(b: BodyKit, zCab: number, zEng: number, yFrame: number, yTop: number): void {
  const { d, kit, shell, body, bodyDark, dark, steel, bare, rubber, soot } = b, run = d.running, W = d.body.width, zr = d.body.length / 2;
  kit.box(shell, bodyDark, 1.5, yTop - yFrame, zEng - zCab, 0, (yTop + yFrame) / 2, (zCab + zEng) / 2 + 0.03);
  kit.box(shell, dark, 1.32, 0.03, zEng - zCab - 0.2, 0, yTop + 0.01, (zCab + zEng) / 2 + 0.03);
  for (let k = 0; k < 9; k++) kit.box(shell, steel, 1.24, 0.03, 0.035, 0, yTop + 0.03, zCab + 0.2 + (k * (zEng - zCab - 0.34)) / 8);
  for (const sx of [-1, 1]) for (let k = 0; k < 6; k++) kit.box(shell, dark, 0.03, 0.045, zEng - zCab - 0.3, sx * 0.765, yFrame + 0.35 + k * 0.09, (zCab + zEng) / 2 + 0.03, 0, 0, sx * 0.4);
  // Exhaust stack up the right, its heat shield, and the snorkel up the left.
  kit.cyl(shell, steel, 0.07, 0.07, yTop - yFrame + 0.75, W / 2 - 0.27, (yTop + yFrame) / 2 + 0.35, zCab + 0.2, 'y', 14);
  kit.cyl(shell, bare, 0.1, 0.1, 0.62, W / 2 - 0.27, yTop + 0.2, zCab + 0.2, 'y', 14);
  kit.cyl(shell, soot, 0.055, 0.055, 0.02, W / 2 - 0.27, yTop + 0.735, zCab + 0.2, 'y', 14);
  kit.cyl(shell, bodyDark, 0.17, 0.17, 0.55, -W / 2 + 0.32, yTop - 0.05, zCab + 0.28, 'y', 18);
  kit.cyl(shell, bodyDark, 0.21, 0.19, 0.12, -W / 2 + 0.32, yTop + 0.28, zCab + 0.28, 'y', 18);
  // A fuel tank and the battery box between the axle pairs, with their straps.
  const zm = (run.z[1] + run.z[2]) / 2;
  kit.cyl(shell, body, 0.31, 0.31, 1.45, W / 2 - 0.36, yFrame - 0.06, zm, 'z', 22);
  for (const z of [-0.45, 0.45]) kit.cyl(shell, steel, 0.32, 0.32, 0.05, W / 2 - 0.36, yFrame - 0.06, zm + z, 'z', 22);
  kit.cyl(shell, steel, 0.06, 0.06, 0.05, W / 2 - 0.36, yFrame + 0.27, zm - 0.2, 'y', 12);
  kit.box(shell, bodyDark, 0.5, 0.52, 1.3, -W / 2 + 0.34, yFrame - 0.06, zm);
  for (const z of [-0.3, 0.3]) kit.box(shell, steel, 0.03, 0.05, 0.12, -W / 2 + 0.08, yFrame + 0.1, zm + z);
  // Fenders: a flat top and two slanted ends over each pair of wheels.
  for (const sx of [-1, 1]) for (const [a, c] of [[run.z[0], run.z[1]], [run.z[2], run.z[3]]]) {
    const y = run.y + run.radius + 0.17, x = sx * (run.track / 2), r = run.radius;
    if (a > run.z[1]) kit.box(shell, bodyDark, 0.52, 0.04, c - a + 0.7, x, y, (a + c) / 2);
    for (const [z, s] of [[a - r * 0.85, 1], [c + r * 0.85, -1]] as const) if (z > zCab) kit.box(shell, bodyDark, 0.52, 0.04, 0.5, x, y - 0.17, z, s * -0.75);
  }
  // Tail: cross beam, lamps, pintle hook, mud flaps, coiled air lines.
  kit.box(shell, dark, W - 0.1, 0.24, 0.12, 0, yFrame, zr - 0.08);
  stripes(b, W - 0.9, 0, yFrame, zr - 0.012);
  for (const sx of [-1, 1]) {
    kit.box(shell, dark, 0.3, 0.14, 0.06, sx * (W / 2 - 0.24), yFrame + 0.01, zr - 0.02);
    kit.box(shell, rubber, 0.46, 0.5, 0.03, sx * (run.track / 2), yFrame - 0.4, run.z[3] + run.radius + 0.28);
    kit.geo(shell, steel, new THREE.TorusGeometry(0.075, 0.022, 6, 14), sx * 0.5, yFrame - 0.17, zr + 0.02, 0.3);
  }
  kit.box(shell, steel, 0.16, 0.18, 0.2, 0, yFrame - 0.2, zr + 0.02);
  kit.geo(shell, steel, new THREE.TorusGeometry(0.07, 0.028, 8, 16), 0, yFrame - 0.2, zr + 0.15, 0, Math.PI / 2);
}

/** A remote weapon mount on the cab roof: pedestal, cradle, the .50 cal, its sight and ammunition. */
function roofMount(b: BodyKit): number {
  const { d, kit, turret, gun, body, dark, steel, optic } = b, t = d.turret;
  kit.cyl(turret, dark, 0.3, 0.34, 0.1, 0, 0.05, 0, 'y', 24);
  kit.cyl(turret, body, 0.2, 0.26, t.gunY - 0.18, 0, 0.1 + (t.gunY - 0.18) / 2, 0.04, 'y', 18);
  for (const sx of [-1, 1]) kit.box(turret, body, 0.05, 0.34, 0.32, sx * 0.17, t.gunY - 0.04, 0.05);
  kit.box(turret, body, 0.28, 0.26, 0.46, -0.37, t.gunY - 0.04, 0.05);
  kit.box(turret, steel, 0.29, 0.02, 0.47, -0.37, t.gunY + 0.1, 0.05);
  // The sight: a day window beside a thermal one.
  kit.box(turret, body, 0.26, 0.24, 0.3, 0.34, t.gunY + 0.02, -0.02);
  kit.cyl(turret, optic, 0.055, 0.055, 0.02, 0.29, t.gunY + 0.04, -0.18, 'z', 16);
  kit.cyl(turret, optic, 0.035, 0.035, 0.02, 0.4, t.gunY + 0.05, -0.18, 'z', 14);
  kit.box(turret, dark, 0.28, 0.03, 0.12, 0.34, t.gunY + 0.16, -0.14);
  // The gun.
  kit.box(gun, steel, 0.13, 0.15, 0.66, 0, 0, 0.12);
  kit.cyl(gun, dark, 0.045, 0.045, 0.4, 0, 0.01, -0.4, 'z', 12);
  for (let k = 0; k < 4; k++) kit.cyl(gun, steel, 0.05, 0.05, 0.02, 0, 0.01, -0.27 - k * 0.09, 'z', 12);
  kit.cyl(gun, steel, 0.021, 0.026, t.barrel - 0.5, 0, 0.01, -(t.barrel + 0.5) / 2, 'z', 10);
  kit.cyl(gun, dark, 0.036, 0.036, 0.13, 0, 0.01, -t.barrel + 0.06, 'z', 10);
  kit.box(gun, steel, 0.22, 0.04, 0.14, -0.15, 0.03, 0.05, 0, 0, 0.25);
  return -t.barrel;
}

/**
 * The repair truck, after the M984 wrecker: cab, engine, then a workshop on wheels. A folded
 * crane over the middle, open tool lockers down the sides, crates and drums on the bed, and the
 * recovery boom with its hook and tow arms at the tail.
 */
export function wreckerBody(b: BodyKit): TruckBody {
  const { d, kit, shell, body, bodyDark, dark, steel, bare, rubber, cloth, lamp, amber } = b;
  const L = d.body.length, W = d.body.width, zf = -L / 2, zr = L / 2, run = d.running;
  const yFrame = run.y + run.radius * 0.3, y0 = yFrame + 0.12, y1 = d.turret.y - 0.02;
  const zCab = zf + 2.12, zEng = zCab + 1.5, yBed = yFrame + 0.62;
  const cab = flatCab(b, zf, zCab - zf, y0, y1);
  chassis(b, zCab, zEng, yFrame, yFrame + 1.28);
  const muzzleZ = roofMount(b);

  // The spare wheel standing behind the engine, in its cradle.
  const zS = zEng + 0.3;
  kit.cyl(shell, rubber, run.radius * 0.94, run.radius * 0.94, 0.38, -0.62, yBed + 0.62, zS, 'z', 28);
  kit.cyl(shell, dark, run.radius * 0.58, run.radius * 0.58, 0.4, -0.62, yBed + 0.62, zS, 'z', 20);
  kit.cyl(shell, steel, 0.13, 0.16, 0.46, -0.62, yBed + 0.62, zS, 'z', 12);
  for (const x of [-1.05, -0.2]) kit.box(shell, bodyDark, 0.07, 0.7, 0.46, x, yBed + 0.3, zS);

  // The bed and the lockers down both sides: some shut, two on each side open on their shelves.
  const zb0 = zEng + 0.62, zb1 = zr - 0.95, len = zb1 - zb0, h = 0.74;
  kit.box(shell, dark, W - 0.7, 0.08, zr - zEng - 0.25, 0, yBed, (zEng + zr) / 2);
  const n = 4, seg = len / n;
  for (const sx of [-1, 1]) for (let k = 0; k < n; k++) {
    const z = zb0 + (k + 0.5) * seg, x = sx * (W / 2 - 0.27), y = yBed + h / 2, open = sx > 0 ? k === 1 || k === 2 : k === 0 || k === 2;
    if (!open) {
      kit.box(shell, body, 0.54, h, seg - 0.02, x, y, z);
      kit.box(shell, bodyDark, 0.03, h - 0.1, seg - 0.12, sx * (W / 2 + 0.005), y, z);
      kit.box(shell, steel, 0.035, 0.05, 0.14, sx * (W / 2 + 0.03), y + 0.12, z);
      for (const dz of [-1, 1]) kit.cyl(shell, steel, 0.016, 0.016, 0.1, sx * (W / 2 + 0.02), y + h / 2 - 0.06, z + dz * (seg / 2 - 0.16), 'z', 6);
      continue;
    }
    // Open: a shell with two shelves, its shutter rolled up along the top.
    kit.box(shell, dark, 0.04, h, seg - 0.02, sx * (W / 2 - 0.52), y, z);
    for (const dy of [-h / 2 + 0.02, 0, h / 2 - 0.02]) kit.box(shell, body, 0.52, 0.035, seg - 0.02, x, y + dy, z);
    for (const dz of [-1, 1]) kit.box(shell, body, 0.52, h, 0.035, x, y, z + dz * (seg / 2 - 0.02));
    kit.cyl(shell, bodyDark, 0.075, 0.075, seg - 0.08, sx * (W / 2 - 0.07), y + h / 2 - 0.09, z, 'z', 14);
    kit.box(shell, steel, 0.03, 0.05, seg - 0.1, sx * (W / 2 - 0.01), y + h / 2 - 0.18, z);
    // What is on them: gas bottles, tool chests with drawers, shells and oil tins.
    const chest = (k + (sx > 0 ? 0 : 1)) % 2 === 0;
    if (chest) {
      kit.box(shell, amber, 0.34, 0.27, seg - 0.3, x, yBed + 0.19, z);
      for (let q = 0; q < 3; q++) kit.box(shell, steel, 0.02, 0.012, seg - 0.42, x + sx * 0.18, yBed + 0.12 + q * 0.08, z);
      for (let q = 0; q < 4; q++) kit.cyl(shell, q % 2 ? steel : cloth, 0.06, 0.06, 0.2, x, y + 0.14, z - seg / 2 + 0.16 + q * ((seg - 0.32) / 3), 'y', 12);
    } else {
      for (let q = 0; q < 3; q++) kit.cyl(shell, q === 1 ? bodyDark : steel, 0.085, 0.085, 0.4, x, yBed + 0.13 + (q === 1 ? 0.12 : 0), z - 0.16 + q * 0.16, 'x', 14);
      for (let q = 0; q < 5; q++) kit.cyl(shell, bare, 0.028, 0.034, 0.28, x + 0.05 * (q % 2), y + 0.17, z - seg / 2 + 0.14 + q * ((seg - 0.28) / 4), 'y', 10);
    }
  }
  // On the bed: an engine block under a net, missile crates and a coiled fuel hose on its reel.
  kit.box(shell, cloth, 0.95, 0.42, 0.8, 0.05, yBed + 0.26, zb0 + 0.62, 0, 0.08);
  kit.box(shell, bodyDark, 0.5, 0.26, 1.7, -0.26, yBed + 0.18, zb0 + 2.05);
  kit.box(shell, bodyDark, 0.5, 0.26, 1.7, 0.28, yBed + 0.18, zb0 + 2.05);
  kit.box(shell, bodyDark, 0.5, 0.26, 1.7, 0.0, yBed + 0.45, zb0 + 2.05, 0, 0.03);
  for (const z of [1.45, 2.65]) kit.box(shell, steel, 0.52, 0.28, 0.05, 0, yBed + 0.45, zb0 + z);

  // The crane: a column behind the spare, the main arm folded back along the bed, the stick under it.
  const cx = 0.62, cz = zEng + 0.3, cy = yBed + 1.08;
  kit.cyl(shell, bodyDark, 0.27, 0.33, 0.3, cx, yBed + 0.18, cz, 'y', 22);
  kit.cyl(shell, body, 0.19, 0.22, cy - yBed, cx, (cy + yBed) / 2, cz, 'y', 18);
  kit.box(shell, body, 0.4, 0.3, 0.46, cx, cy, cz);
  const tipZ = zr - 1.55, armY = cy + 0.13;
  kit.box(shell, body, 0.24, 0.3, tipZ - cz, cx * 0.6, armY + 0.12, (cz + tipZ) / 2, 0.02, -0.085);
  kit.box(shell, bodyDark, 0.17, 0.21, tipZ - cz - 0.7, cx * 0.52, armY - 0.17, (cz + tipZ) / 2 + 0.3, 0.02, -0.085);
  for (const [z, x] of [[cz + 0.05, cx], [tipZ, cx * 0.24]]) kit.cyl(shell, steel, 0.12, 0.12, 0.36, x, armY + 0.04, z, 'x', 16);
  kit.rod(shell, bare, 0.045, [cx + 0.02, cy - 0.2, cz + 0.24], [cx * 0.72, armY + 0.02, cz + 1.15], 12);
  kit.rod(shell, steel, 0.07, [cx * 0.72, armY + 0.02, cz + 1.05], [cx * 0.62, armY + 0.09, cz + 1.7], 12);
  for (const dx of [-0.15, 0.15]) kit.rod(shell, dark, 0.014, [cx + dx * 0.6, cy + 0.2, cz], [cx * 0.24 + dx, armY + 0.3, tipZ - 0.2]);
  // Its hook, and the control stand with its levers.
  kit.cyl(shell, dark, 0.07, 0.07, 0.16, cx * 0.35, armY - 0.42, tipZ - 0.5, 'x', 14);
  kit.geo(shell, steel, new THREE.TorusGeometry(0.075, 0.022, 8, 16, 4.6), cx * 0.35, armY - 0.56, tipZ - 0.5);
  kit.box(shell, dark, 0.3, 0.16, 0.18, W / 2 - 0.3, yBed + 0.98, cz + 0.02);
  for (let k = 0; k < 5; k++) kit.rod(shell, k === 2 ? amber : steel, 0.01, [W / 2 - 0.41 + k * 0.055, yBed + 1.05, cz + 0.02], [W / 2 - 0.41 + k * 0.055, yBed + 1.21, cz - 0.01]);

  // Recovery gear at the tail: an A-frame and boom over the end, winch drum, cable, hook, and two tow arms.
  const tz = zr - 0.55, top = yBed + 1.42;
  for (const sx of [-1, 1]) {
    kit.rod(shell, body, 0.075, [sx * 0.72, yBed, tz - 0.35], [sx * 0.2, top, tz + 0.25], 10);
    kit.rod(shell, body, 0.055, [sx * 0.72, yBed, tz + 0.3], [sx * 0.2, top, tz + 0.25], 10);
    kit.box(shell, bodyDark, 0.16, 0.18, 1.15, sx * 0.55, yFrame + 0.2, zr - 0.35);
    kit.box(shell, steel, 0.12, 0.34, 0.12, sx * 0.55, yFrame + 0.32, zr + 0.16);
    kit.cyl(shell, steel, 0.05, 0.05, 0.26, sx * 0.55, yFrame + 0.52, zr + 0.16, 'x', 10);
    kit.cyl(shell, amber, 0.075, 0.08, 0.12, sx * (W / 2 - 0.27), yBed + h + 0.08, sx > 0 ? zb1 - 0.2 : zb0 + seg * 1.5, 'y', 14);
    // Work lamps looking down on whatever is being mended.
    kit.box(shell, dark, 0.2, 0.15, 0.1, sx * 0.4, top + 0.08, tz + 0.2, 0.5);
    kit.box(shell, lamp, 0.16, 0.11, 0.02, sx * 0.4, top + 0.055, tz + 0.255, 0.5);
  }
  kit.box(shell, body, 0.52, 0.16, 0.2, 0, top, tz + 0.25);
  kit.cyl(shell, steel, 0.13, 0.13, 0.08, 0, top - 0.06, tz + 0.42, 'x', 18);
  kit.cyl(shell, steel, 0.17, 0.17, 0.66, 0, yBed + 0.3, tz - 0.1, 'x', 20);
  for (const sx of [-1, 1]) kit.cyl(shell, dark, 0.25, 0.25, 0.04, sx * 0.35, yBed + 0.3, tz - 0.1, 'x', 20);
  kit.rod(shell, bare, 0.012, [0, yBed + 0.46, tz - 0.05], [0, top + 0.02, tz + 0.36]);
  kit.rod(shell, bare, 0.012, [0, top - 0.1, tz + 0.55], [0, yBed + 0.55, tz + 0.55]);
  kit.box(shell, amber, 0.12, 0.2, 0.1, 0, yBed + 0.46, tz + 0.55);
  kit.geo(shell, steel, new THREE.TorusGeometry(0.085, 0.024, 8, 16, 4.6), 0, yBed + 0.28, tz + 0.55, 0, Math.PI / 2);
  b.antenna(shell, -W / 2 + 0.2, y1 - 0.1, zCab - 0.15, 2.2);
  return { ...cab, muzzleZ };
}

/**
 * The drone carrier, after the M977 cargo truck: the same cab and engine, then the pilots' shelter
 * with its mast, and behind it four launch steps going down to the tail, two drones on each, so
 * that every one has open sky above it.
 */
export function carrierBody(b: BodyKit): TruckBody {
  const { d, kit, shell, turret, gun, body, bodyDark, dark, steel, bare, cloth, glass, optic, amber } = b;
  const L = d.body.length, W = d.body.width, zf = -L / 2, zr = L / 2, run = d.running, t = d.turret;
  const yFrame = run.y + run.radius * 0.3, y0 = yFrame + 0.12, zCab = zf + 2.12, zEng = zCab + 1.5, yBed = yFrame + 0.62;
  const cab = flatCab(b, zf, zCab - zf, y0, 1.22);
  chassis(b, zCab, zEng, yFrame, yFrame + 1.28);

  // The shelter: a ribbed box with a door and a ladder on the right, an air conditioner on its brow, a shaded window.
  const zs0 = zEng + 0.22, zs1 = zs0 + 1.95, top = 1.6, zs = (zs0 + zs1) / 2, hs = top - yBed;
  kit.box(shell, dark, W - 0.5, 0.1, zr - zs0, 0, yBed - 0.03, (zs0 + zr) / 2);
  kit.box(shell, body, W - 0.06, hs, zs1 - zs0, 0, yBed + hs / 2, zs);
  kit.box(shell, bodyDark, W, 0.07, zs1 - zs0 + 0.05, 0, top, zs);
  for (const sx of [-1, 1]) {
    for (const z of [zs0 + 0.05, zs1 - 0.05]) kit.box(shell, bodyDark, 0.06, hs, 0.08, sx * (W / 2 - 0.02), yBed + hs / 2, z);
    for (let k = 0; k < 4; k++) kit.box(shell, bodyDark, 0.035, 0.03, zs1 - zs0 - 0.2, sx * (W / 2 - 0.02), yBed + 0.22 + k * 0.38, zs);
    for (const z of [zs0 + 0.1, zs1 - 0.1]) kit.cyl(shell, steel, 0.05, 0.05, 0.05, sx * (W / 2 - 0.12), top + 0.05, z, 'y', 10);
  }
  kit.box(shell, bodyDark, 0.04, 1.36, 0.74, W / 2 - 0.01, yBed + 0.78, zs + 0.28);
  kit.box(shell, dark, 0.05, 0.03, 0.8, W / 2, yBed + 1.49, zs + 0.28);
  kit.box(shell, steel, 0.05, 0.16, 0.05, W / 2 + 0.03, yBed + 0.76, zs + 0.02);
  kit.box(shell, glass, 0.03, 0.26, 0.34, W / 2 + 0.012, yBed + 1.18, zs + 0.28);
  for (let k = 0; k < 4; k++) kit.box(shell, steel, 0.05, 0.03, 0.5, W / 2 + 0.03, yBed - 0.12 - k * 0.24, zs + 0.28);
  for (const dz of [-0.26, 0.26]) kit.rod(shell, steel, 0.018, [W / 2 + 0.03, yBed, zs + 0.28 + dz], [W / 2 + 0.03, yBed - 0.88, zs + 0.28 + dz]);
  kit.box(shell, cloth, 0.86, 0.44, 0.5, -0.55, top + 0.24, zs0 + 0.36);
  kit.cyl(shell, dark, 0.17, 0.17, 0.03, -0.55, top + 0.47, zs0 + 0.36, 'y', 20);
  for (let k = 0; k < 3; k++) kit.box(shell, steel, 0.34, 0.01, 0.02, -0.55, top + 0.49, zs0 + 0.36, 0, (k * Math.PI) / 3);
  // Cable drums on the left wall, and a rolled net along the roof.
  for (const z of [zs - 0.42, zs + 0.42]) {
    kit.cyl(shell, dark, 0.27, 0.27, 0.05, -W / 2 - 0.02, yBed + 0.62, z, 'x', 22);
    kit.cyl(shell, steel, 0.19, 0.19, 0.06, -W / 2 - 0.02, yBed + 0.62, z, 'x', 20);
    kit.cyl(shell, dark, 0.07, 0.07, 0.09, -W / 2 - 0.02, yBed + 0.62, z, 'x', 12);
  }
  kit.cyl(shell, cloth, 0.14, 0.14, 1.7, W / 2 - 0.3, top + 0.15, zs, 'z', 12);
  for (const dz of [-0.5, 0.5]) kit.cyl(shell, dark, 0.147, 0.147, 0.05, W / 2 - 0.3, top + 0.15, zs + dz, 'z', 12);

  // The mast through the roof, stayed at three corners, and its head: a flat aerial that follows the drone, two rods, and a camera.
  kit.cyl(shell, bodyDark, 0.15, 0.18, 0.2, 0, top + 0.1, t.z, 'y', 18);
  kit.cyl(shell, steel, 0.075, 0.085, t.y - top - 0.1, 0, (t.y + top) / 2, t.z, 'y', 16);
  kit.cyl(shell, dark, 0.1, 0.1, 0.06, 0, (t.y + top) / 2 + 0.05, t.z, 'y', 16);
  for (const [x, z] of [[-W / 2 + 0.14, zs1 - 0.12], [W / 2 - 0.5, zs1 - 0.12], [0.7, zs0 + 0.12]]) kit.rod(shell, bare, 0.007, [x, top + 0.04, z], [0, t.y - 0.12, t.z], 5);
  kit.cyl(turret, dark, 0.14, 0.14, 0.12, 0, 0.0, 0, 'y', 18);
  kit.box(turret, body, 0.12, 0.34, 0.14, 0, 0.2, 0.06);
  kit.box(gun, body, 0.62, 0.46, 0.07, 0, 0, -0.08);
  kit.box(gun, dark, 0.56, 0.4, 0.02, 0, 0, -0.12);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) kit.box(gun, bare, 0.075, 0.075, 0.012, -0.2 + i * 0.133, -0.13 + j * 0.13, -0.133);
  for (const sx of [-1, 1]) {
    kit.box(gun, steel, 0.05, 0.05, 0.05, sx * 0.36, 0.1, -0.05);
    kit.cyl(gun, dark, 0.014, 0.018, 0.7, sx * 0.36, 0.45, -0.05, 'y', 8);
  }
  kit.box(gun, body, 0.17, 0.15, 0.24, 0, 0.34, -0.06);
  kit.cyl(gun, optic, 0.045, 0.045, 0.02, 0, 0.34, -0.185, 'z', 16);

  // The steps: a sloping frame, a tray for each drone with its rails, clamps and a hazard edge.
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.3 }), shape = droneGeometry(true);
  const missiles: THREE.Object3D[] = [];
  for (let k = 0; k < 4; k++) {
    const [, ty, z] = DRONE_TRAYS[(3 - k) * 2], y = ty - 0.17, h = y - yBed;
    kit.box(shell, body, W - 0.1, h - 0.03, 0.84, 0, yBed + h / 2 - 0.015, z);
    kit.box(shell, bodyDark, W - 0.04, 0.05, 0.86, 0, y - 0.02, z);
    // Louvres in the riser, and a drawer for spare batteries in each side.
    for (let q = 0; q < 3; q++) kit.box(shell, dark, W - 0.7, 0.03, 0.02, 0, y - 0.11 - q * 0.065, z + 0.425, 0.5);
    for (const sx of [-1, 1]) {
      if (h > 0.4) {
        kit.box(shell, bodyDark, 0.03, h - 0.22, 0.66, sx * (W / 2 - 0.045), yBed + h / 2 - 0.02, z);
        kit.box(shell, steel, 0.03, 0.03, 0.2, sx * (W / 2 - 0.02), yBed + h / 2 + 0.02, z);
      }
      const x = sx * 0.62;
      kit.box(shell, dark, 0.94, 0.02, 0.74, x, y + 0.012, z);
      for (const dx of [-0.2, 0.2]) kit.box(shell, steel, 0.03, 0.06, 0.66, x + dx, y + 0.05, z);
      for (const dz of [-0.3, 0.3]) for (const dx of [-0.42, 0.42]) kit.box(shell, amber, 0.1, 0.012, 0.035, x + dx * 0.92, y + 0.025, z + dz);
    }
  }
  for (const [x, y, z] of DRONE_TRAYS) {
    const m = new THREE.Mesh(shape, material);
    m.position.set(x, y, z);
    m.scale.setScalar(1.25);
    shell.add(m);
    missiles.push(m);
  }
  stripes(b, W - 0.3, 0, DRONE_TRAYS[0][1] - 0.25, zr - 0.02, 0.1);
  b.antenna(shell, -W / 2 + 0.2, 1.12, zCab - 0.15, 2.2);
  return { ...cab, muzzleZ: -t.barrel, missiles };
}
