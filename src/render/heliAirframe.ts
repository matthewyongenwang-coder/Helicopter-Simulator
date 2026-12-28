import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AircraftVisual } from '../data/aircraftVisual';
import { hullSide, PartBatch, stationAt } from './heliDetail';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const lerp = THREE.MathUtils.lerp;
type Surface = (u: number, v: number) => THREE.Vector3;
type Materials = Record<'paint' | 'glass' | 'metal' | 'rubber' | 'dark' | 'soot', THREE.Material>;

/** A fitted panel with shared normals across each row. */
function patch(fn: Surface, nx: number, ny: number, flip: boolean) {
  const xyz: number[] = [], indices: number[] = [], uv: number[] = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const u = i / nx, v = j / ny;
    xyz.push(...fn(u, v).toArray());
    uv.push(u, v);
    if (i === nx || j === ny) continue;
    const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1;
    if (flip) indices.push(a, c, b, b, c, c + 1);
    else indices.push(a, b, c, b, c + 1, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function link(a: THREE.Vector3, b: THREE.Vector3, r: number, end = r, sides = 7) {
  const axis = b.clone().sub(a);
  const geo = new THREE.CylinderGeometry(end, r, axis.length(), sides);
  return geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), axis.normalize()))
    .translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}

function sweep(path: (t: number) => THREE.Vector3, radius: number, steps = 8) {
  const points = Array.from({ length: steps + 1 }, (_, i) => path(i / steps));
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), steps, radius, 6);
}

// Positions along the fuselage of the lower windscreen, header and aft door post.
// The two attack types have a separate raised rear station.
const CABINS: Record<string, [number, number, number, number][]> = {
  scout: [[-2.08, -1.26, -0.30, 0.06]],
  utility: [[-3.91, -3.08, -2.18, 0.08]],
  medium: [[-5.25, -4.28, -2.96, 0.17]],
  heavy: [[-9.02, -7.74, -6.43, 0.16]],
  attack: [[-5.54, -4.77, -3.78, 0.31], [-3.78, -3.05, -1.99, 0.34]],
  gunship: [[-5.89, -5.03, -4.02, 0.32], [-4.02, -3.23, -2.12, 0.37]],
  rescue: [[-4.92, -3.98, -2.47, 0.13]],
};

/** Use the same superellipse as the hull. Continuous sills and caps turn back
 * into the skin so neither the windscreen nor its trim can float off the nose. */
export function addFlightDeck(id: string, v: AircraftVisual, batch: PartBatch, shell: THREE.Group, m: Materials) {
  const cabins = CABINS[id] ?? CABINS.medium;
  const tandem = cabins.length > 1;
  const radius = id === 'heavy' ? 0.046 : tandem || id === 'scout' ? 0.024 : 0.034;
  const add = (g: THREE.BufferGeometry, mat: THREE.Material) => batch.add(g, mat, shell);
  for (const [start, header, end, rise] of cabins) for (const side of [-1, 1]) {
    const surface = (u: number, z: number, offset = 0) => {
      const s = stationAt(v.fuselage, z);
      const a = u * Math.PI / 2, e = 2 / (s.p + (tandem ? 1.3 : 0.38));
      const shoulder = Math.max(0, Math.min(1, (z - start) / (header - start), (end - z) / 0.38));
      const lift = 0.032 + 0.025 * shoulder + offset;
      const x = (s.w + lift) * Math.sin(a) ** e;
      const y = s.y + (s.h + lift + rise * shoulder) * Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** e;
      return V(x * side, y, z);
    };
    const brow = tandem ? 0.33 : 0.46;
    const sill = id === 'scout' ? 1.33 : tandem ? 0.9 : 1.04;
    const panel = (u0: number, u1: number, z0: number, z1: number, mat: THREE.Material) =>
      add(patch((a, b) => surface(lerp(u0, u1, a), lerp(z0, z1, b)), 9, 7, side > 0), mat);
    panel(0, sill, start, header, m.glass);
    panel(0, brow, header, end, m.paint);
    panel(brow, sill, header, end, m.glass);
    for (const z of [start, header, end]) {
      add(sweep(t => surface(sill * t, z), radius * 1.35, 16), m.rubber);
      add(sweep(t => surface(sill * t, z, radius), radius * 0.82, 16), m.paint);
    }
    for (const u of [brow, sill]) {
      const z0 = u === brow ? header : start;
      add(sweep(t => surface(u, lerp(z0, end, t)), radius * 1.24), m.rubber);
      add(sweep(t => surface(u, lerp(z0, end, t), radius), radius * 0.77), m.paint);
    }
    if (side === 1 && !tandem) add(sweep(t => surface(0, lerp(start, header, t)), radius), m.paint);
    if (!tandem && id !== 'scout') {
      const blade = (t: number) => surface(0.09 + 0.54 * t, start + (header - start) * (0.17 + 0.1 * t), 0.029);
      add(sweep(blade, 0.012), m.rubber);
      add(link(surface(0.64, start, 0.046), blade(0.51), 0.013), m.dark);
    }
    // Anchor the wire cutter on the header, clear of the wiper arcs.
    if (side === 1 && start === cabins[0][0] && !v.gloss) {
      const foot = surface(0, header);
      add(link(foot, foot.clone().add(V(0, 0.29, -0.2)), 0.055, 0.013, 5), m.dark);
      add(link(foot.clone().add(V(0, 0.2, -0.14)), foot.clone().add(V(0, 0.26, -0.25)), 0.024, 0.008), m.metal);
    }
    // Follow the taper of the nose around the lower edge of each pilot door.
    const seam = (z: number, t: number) => {
      const s = stationAt(v.fuselage, z);
      const y = lerp(surface(sill, z).y, s.y - s.h * 0.78, t);
      return V(side * (hullSide(v.fuselage, z, y) + 0.006), y, z);
    };
    if (id !== 'scout') {
      for (const z of [header, end]) add(sweep(t => seam(z, t), 0.01), m.soot);
      add(sweep(t => seam(lerp(header, end, t), 1), 0.01), m.soot);
      for (const y of [0.22, 0.79]) {
        const at = seam(header, y);
        add(new THREE.BoxGeometry(0.042, 0.051, 0.106).translate(at.x, at.y, at.z), m.metal);
      }
    }
    // Recessed latch below the door window.
    const z = end - 0.22, y = surface(sill, z).y - 0.13, x = side * hullSide(v.fuselage, z, y);
    if (Math.abs(x) < 0.15) continue;
    add(new THREE.BoxGeometry(0.065, 0.09, 0.24).translate(x, y, z), m.rubber);
    add(link(V(x + side * 0.048, y, z - 0.08), V(x + side * 0.048, y, z + 0.08), 0.02), m.metal);
  }
}

/** Streamlined engine cowls with rolled intake shoulders instead of pointed ends. */
export function engineCowl(rx: number, ry: number, rz: number) {
  const profile = [[0.03, -1], [0.74, -0.97], [0.91, -0.81], [1, -0.54], [1, 0.22], [0.9, 0.66], [0.69, 0.91], [0.22, 0.985], [0.001, 1]];
  const geo = new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(r, z)), 20);
  return geo.rotateX(Math.PI / 2).scale(rx, ry, rz);
}

/** Hardware visible even when the blades have faded into the spinning disc. */
export function addTransmission(batch: PartBatch, rotor: THREE.Group, radius: number, mast: number, m: Materials) {
  const r = Math.max(0.22, radius * 0.045);
  const ring = (y: number, scale: number, h: number, mat: THREE.Material) =>
    batch.add(new THREE.CylinderGeometry(r * scale, r * scale, h, 20), mat, rotor, V(0, y, 0));
  ring(-0.122, 0.87, 0.05, m.metal);
  ring(-0.24, 0.56, 0.14, m.rubber);
  ring(-0.328, 1.06, 0.029, m.metal);
  ring(0.12, 0.89, 0.032, m.metal);
  for (let i = 0; i < 6; i++) {
    const angle = i * Math.PI / 3;
    const pt = (distance: number, y: number, offset = 0) => V(Math.cos(angle + offset) * r * distance, y, Math.sin(angle + offset) * r * distance);
    batch.add(link(pt(0.84, 0.125), pt(0.84, 0.164), 0.023, 0.023, 6), m.dark, rotor);
    batch.add(link(pt(0.95, -0.325), pt(0.85, -0.111, 0.22), 0.018), m.metal, rotor);
    if (mast > 0.55 && i % 2 === 0) {
      batch.add(link(pt(1.27, -mast), pt(1.09, -0.46), 0.042, 0.029), m.dark, rotor);
      batch.add(link(pt(1.1, -0.48), pt(1.07, -0.39), 0.022), m.metal, rotor);
    }
  }
}

const markings: Record<string, [string, number, number, number]> = {
  // Fleet number, number centre on the hull (z,y), stencil height.
  scout: ['12', 0.17, 0.13, 0.24], utility: ['37', 1.65, 0.05, 0.46],
  medium: ['62', 1.91, -0.12, 0.52], heavy: ['84', 4.35, 0, 0.69],
  attack: ['31', -2.52, -0.28, 0.38], gunship: ['49', -2.69, -0.32, 0.39],
  rescue: ['06', 1.97, 0.01, 0.47],
};

let stencil: THREE.CanvasTexture | undefined;
function markingsAtlas() {
  if (stencil) return stencil;
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const [i, [id, [number]]] of Object.entries(markings).entries()) {
    const x = 128 + i % 4 * 256, y = 64 + Math.floor(i / 4) * 128;
    ctx.fillStyle = id === 'rescue' ? '#19374a' : id === 'scout' ? '#831915' : '#e4dfc7';
    ctx.font = '900 145px Arial';
    ctx.fillText(number, x, y + 6);
    ctx.clearRect(x - 110, y - 6, 220, 5);
  }
  ctx.fillStyle = '#b62116';
  ctx.fillRect(4, 260, 504, 120);
  ctx.strokeStyle = '#ffe7c5';
  ctx.lineWidth = 6;
  ctx.strokeRect(10, 266, 492, 108);
  ctx.fillStyle = '#ffe7c5';
  ctx.font = 'bold 54px Arial';
  ctx.fillText('DANGER', 256, 304);
  ctx.font = 'bold 28px Arial';
  ctx.fillText('TAIL  ROTOR', 256, 351);
  ctx.fillStyle = '#f1ab29';
  ctx.fillRect(514, 258, 508, 124);
  ctx.fillStyle = '#171b1e';
  ctx.font = 'bold 78px Arial';
  ctx.fillText('RESCUE', 820, 325);
  ctx.beginPath();
  ctx.moveTo(543, 320); ctx.lineTo(609, 278); ctx.lineTo(609, 305);
  ctx.lineTo(649, 305); ctx.lineTo(649, 335); ctx.lineTo(609, 335);
  ctx.lineTo(609, 362); ctx.fill();
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = i === 1 ? '#eae9db' : '#c6341a';
    ctx.fillRect(i * 128, 384, 128, 128);
  }
  ctx.fillStyle = '#b32919';
  ctx.font = '900 92px Arial';
  ctx.fillText('AIR  RESCUE', 710, 452, 595);
  stencil = new THREE.CanvasTexture(canvas);
  stencil.colorSpace = THREE.SRGBColorSpace;
  stencil.anisotropy = 4;
  return stencil;
}

/** Wrap the stencils around the hull and tapered boom. All use one texture and draw. */
export function aircraftMarkings(id: string, v: AircraftVisual) {
  const number = markings[id] ?? markings.medium;
  const index = Object.values(markings).indexOf(number);
  const parts: THREE.BufferGeometry[] = [];
  const stamp = (fn: Surface, x: number, y: number, w: number, h: number, flip: boolean) => {
    const geo = patch(fn, flip ? 1 : 8, flip ? 24 : 6, flip);
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (x + 2 + uv.getX(i) * (w - 4)) / 1024, 1 - (y + 2 + (1 - uv.getY(i)) * (h - 4)) / 512);
    }
    parts.push(geo);
  };
  const [z0, y0, r0, z1, y1, r1] = v.boom;
  const boom = (z: number, angle: number) => {
    const f = (z - z0) / (z1 - z0), r = lerp(r0, r1, f) + 0.009;
    return V(r * Math.cos(angle), lerp(y0, y1, f) + r * Math.sin(angle), z);
  };
  for (const side of [-1, 1]) {
    const hull = (z: number, y: number, width: number, height: number): Surface => (u, t) => {
      const pz = z - side * (u - 0.5) * width, py = y + (t - 0.5) * height;
      return V(side * (hullSide(v.fuselage, pz, py) + 0.014), py, pz);
    };
    const [, z, y, height] = number;
    stamp(hull(z, y, 1.75 * height, height), index % 4 * 256, Math.floor(index / 4) * 128, 256, 128, false);
    if (v.door) {
      const [a, b, lo] = v.door;
      stamp(hull((a + b) * 0.5, lo + 0.48, 0.49, 0.126), 512, 256, 512, 128, false);
    }
    const onBoom = (at: number, width: number, arc: number): Surface => (u, t) =>
      boom(lerp(z0, z1, at) - side * (u - 0.5) * width, (side < 0 ? Math.PI : 0) + side * (t - 0.5) * arc);
    stamp(onBoom(0.69, (z1 - z0) * 0.135, 0.92), 0, 256, 512, 128, false);
    if (id === 'rescue') stamp(onBoom(0.34, 1.59, 1.28), 384, 384, 640, 128, false);
  }
  const t = lerp(z0, z1, 0.82), w = Math.min(0.13, r1 * 0.62);
  for (let i = 0; i < 3; i++) stamp((u, a) => boom(t + (i + u - 1.5) * w, a * Math.PI * 2), i * 128, 384, 128, 128, true);
  const geometry = mergeGeometries(parts)!;
  for (const part of parts) part.dispose();
  const material = new THREE.MeshStandardMaterial({ map: markingsAtlas(), roughness: 0.73, alphaTest: 0.35 });
  return { geometry, material };
}
