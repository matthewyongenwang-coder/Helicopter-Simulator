import * as THREE from 'three';
import type { Station } from '../data/aircraftVisual';
import type { JetData } from '../data/vehicles';
import { B52_RACKS, LOADOUTS, NUKE_BOMB } from '../data/weapons';
import { buildNuke } from './nukeModel';
import { B52Cockpit } from './b52Cockpit';
import type { CockpitFrame } from './cockpit';
import { boxUV, skinTextures, stationAt } from './heliDetail';
import { loft } from './heliModel';
import { bombGeometryOf } from './ordnance';
import { finish, Kit, lights, mesh, noRotor, plateGeo, sootMaterial, type VehicleModel } from './vehicleModels';

/**
 * The B-52H, outside and in. Body axes as everywhere: +X right, +Y up, −Z forward,
 * origin at the centre of gravity (about the wing's quarter chord).
 *
 * A tall slab-sided fuselage with the flight deck in its nose, the windscreen and
 * eyebrow windows cut through the skin (so the flight deck sees out), two sensor
 * turrets under the chin, a shoulder wing drooping toward its tips with seven
 * spoilers a side for roll, four pods of two TF33s on pylons, tanks near the tips, a
 * tall fin with a narrow rudder, and the ECM tail cone. Under the fuselage: four
 * main gear trucks with the bomb bay between them, its doors opening on a run onto
 * every bomb on its rack; under each wing two stores beams.
 */

const DEG = Math.PI / 180;

/** Fuselage: [z, half width, half height, centre height, squareness]. */
export const B52_FUSELAGE: Station[] = [
  [-23.05, 0.2, 0.22, -0.28, 2],
  [-22.75, 0.68, 0.74, -0.3, 2.1],
  [-22.25, 1.0, 1.08, -0.24, 2.25],
  [-21.5, 1.25, 1.38, -0.12, 2.45],
  [-20.7, 1.4, 1.62, 0.0, 2.6],
  [-19.9, 1.47, 1.86, 0.12, 2.7],
  [-18.8, 1.5, 1.96, 0.13, 2.8],
  [-17.0, 1.52, 1.96, 0.08, 2.85],
  [-14.0, 1.52, 1.92, 0.02, 2.9],
  [-8.0, 1.52, 1.9, 0.0, 2.9],
  [0.0, 1.5, 1.88, 0.0, 2.9],
  [7.0, 1.46, 1.8, 0.04, 2.85],
  [12.5, 1.34, 1.62, 0.2, 2.7],
  [16.5, 1.14, 1.36, 0.38, 2.5],
  [19.8, 0.9, 1.06, 0.56, 2.35],
  [22.4, 0.6, 0.72, 0.7, 2.2],
  [24.1, 0.36, 0.42, 0.8, 2.1],
  [25.1, 0.18, 0.2, 0.84, 2],
];

/** The wing: root and tip, leading edge and chord; it droops toward the tips when parked. */
const WING = { rootX: 1.4, rootY: 1.16, rootLE: -6.6, rootC: 10.2, tipX: 28.2, tipLE: 13.3, tipC: 3.4, droop: 2.4 * DEG, tRoot: 0.105, tTip: 0.08 };
export function wingAt(x: number): { y: number; le: number; c: number; t: number } {
  const ax = Math.abs(x), k = Math.max(0, Math.min(1, (ax - WING.rootX) / (WING.tipX - WING.rootX)));
  return {
    y: WING.rootY - Math.max(0, ax - WING.rootX) * Math.tan(WING.droop),
    le: WING.rootLE + k * (WING.tipLE - WING.rootLE),
    c: WING.rootC + k * (WING.tipC - WING.rootC),
    t: WING.tRoot + k * (WING.tTip - WING.tRoot),
  };
}
const SWEEP = Math.atan((WING.tipLE - WING.rootLE) / (WING.tipX - WING.rootX));
/** Engine pods, inboard and outboard; the two nacelles of a pod sit `NAC` either side of its centre. */
const PODS = [9.7, 18.1];
const NAC = 0.8;
const podAt = (x: number) => {
  const w = wingAt(x);
  return { y: w.y - 1.72, z: w.le - 5.3 };
};

/** Where the flight deck's windows are on the skin: windscreen panes, side windows, eyebrows. */
export function isWindow(x: number, y: number, z: number): boolean {
  const ax = Math.abs(x);
  if (z > -20.95 && z < -19.75 && y > 1.0 && y < 1.92 && ax < 1.3) {
    // Posts between the panes.
    return !(ax < 0.05 || Math.abs(ax - 0.62) < 0.05 || Math.abs(ax - 1.12) < 0.04);
  }
  if (z > -19.65 && z < -17.55 && y > 0.85 && y < 1.62 && ax > 1.2) return Math.abs(z + 18.62) > 0.05;
  if (z > -19.6 && z < -18.85 && y > 1.86 && ax > 0.35 && ax < 1.15) return true;
  return false;
}

/** `isWindow` in GLSL, on a point given in body axes. */
const WINDOW_GLSL = `
bool b52Window(vec3 p) {
  float ax = abs(p.x);
  if (p.z > -20.95 && p.z < -19.75 && p.y > 1.0 && p.y < 1.92 && ax < 1.3)
    return !(ax < 0.05 || abs(ax - 0.62) < 0.05 || abs(ax - 1.12) < 0.04);
  if (p.z > -19.65 && p.z < -17.55 && p.y > 0.85 && p.y < 1.62 && ax > 1.2) return abs(p.z + 18.62) > 0.05;
  if (p.z > -19.6 && p.z < -18.85 && p.y > 1.86 && ax > 0.35 && ax < 1.15) return true;
  return false;
}
`;

/**
 * Cut the flight deck's windows out of a material per pixel, from its geometry's own positions (body axes):
 * 'skin' drops the window panes, 'glass' keeps only them. A lining set `k` inside the skin (scaled about the
 * height `c`) is mapped back out to the skin first, so its openings line up with the skin's.
 */
export function windowCut<T extends THREE.Material>(mat: T, keep: 'skin' | 'glass', k = 1, c = 0.1): T {
  const before = mat.onBeforeCompile, key = mat.customProgramCacheKey();
  mat.onBeforeCompile = (sh, renderer) => {
    before.call(mat, sh, renderer);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vB52Pos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvB52Pos = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vB52Pos;\n${WINDOW_GLSL}`)
      .replace(
        'void main() {',
        `void main() {\n  vec3 wq = vec3(vB52Pos.x / ${k.toFixed(4)}, ${c.toFixed(4)} + (vB52Pos.y - ${c.toFixed(4)}) / ${k.toFixed(4)}, vB52Pos.z);\n  if (b52Window(wq) ${keep === 'skin' ? '==' : '!='} true) discard;`,
      );
  };
  mat.customProgramCacheKey = () => `${key}|b52win-${keep}-${k}-${c}`;
  return mat;
}

export type Section = { x: number; y: number; le: number; c: number; t: number };
/** A tapered panel: an airfoil lofted through spanwise sections along +X, capped at both ends. */
export function airfoilGeo(sections: Section[], n = 16): THREE.BufferGeometry {
  const half = (u: number, t: number) => 5 * t * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u ** 3 - 0.1036 * u ** 4);
  const us: number[] = [];
  for (let i = 0; i <= n; i++) us.push((1 - Math.cos((Math.PI * i) / n)) / 2);
  // Around each section: the upper surface from the trailing edge forward, then the lower surface back.
  const ring: [number, number][] = [];
  for (let i = n; i >= 0; i--) ring.push([us[i], 1]);
  for (let i = 1; i < n; i++) ring.push([us[i], -1]);
  const m = ring.length;
  const pos: number[] = [], idx: number[] = [];
  for (const s of sections) {
    for (const [u, side] of ring) {
      const camber = 0.012 * s.c * 4 * u * (1 - u);
      pos.push(s.x, s.y + camber + side * half(u, s.t) * s.c, s.le + u * s.c);
    }
  }
  for (let j = 0; j < sections.length - 1; j++) {
    for (let i = 0; i < m; i++) {
      const a = j * m + i, b = j * m + ((i + 1) % m), c = a + m, d = b + m;
      idx.push(a, c, b, b, c, d);
    }
  }
  for (const [j, root] of [[0, true], [sections.length - 1, false]] as const) {
    const s = sections[j], centre = pos.length / 3;
    pos.push(s.x, s.y + 0.012 * s.c, s.le + s.c * 0.4);
    for (let i = 0; i < m; i++) {
      const a = j * m + i, b = j * m + ((i + 1) % m);
      if (root) idx.push(centre, a, b);
      else idx.push(centre, b, a);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Mirror a geometry across x = 0, keeping its faces outward. */
export function mirrorX(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = g.clone();
  out.scale(-1, 1, 1);
  const idx = out.index;
  if (idx) {
    for (let i = 0; i < idx.count; i += 3) {
      const b = idx.getX(i + 1);
      idx.setX(i + 1, idx.getX(i + 2));
      idx.setX(i + 2, b);
    }
  }
  out.computeVertexNormals();
  return out;
}

/** Split a skin into the triangles kept and those a predicate (on each triangle's centre) cuts out. */
export function cutSkin(skin: THREE.BufferGeometry, cut: (x: number, y: number, z: number) => boolean): { kept: THREE.BufferGeometry; cut: THREE.BufferGeometry } {
  const s = skin.index ? skin.toNonIndexed() : skin;
  const pos = s.attributes.position;
  const keep: number[] = [], gone: number[] = [];
  for (let i = 0; i < pos.count; i += 3) {
    const x = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
    const y = (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3;
    const z = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
    (cut(x, y, z) ? gone : keep).push(i, i + 1, i + 2);
  }
  const take = (list: number[]) => {
    const g = new THREE.BufferGeometry();
    for (const name of Object.keys(s.attributes)) {
      const a = s.attributes[name];
      const arr = new Float32Array(list.length * a.itemSize);
      list.forEach((v, n) => {
        for (let k = 0; k < a.itemSize; k++) arr[n * a.itemSize + k] = a.getComponent(v, k);
      });
      g.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
    }
    return g;
  };
  const out = { kept: take(keep), cut: take(gone) };
  if (s !== skin) s.dispose();
  skin.dispose();
  return out;
}

/** Fuselage stations resampled every `step` metres between two points (for clean cut-outs). */
export function fineStations(st: Station[], z0: number, z1: number, step: number, scale = 1): Station[] {
  const out: Station[] = [];
  for (let z = z0; z <= z1 + 1e-6; z += step) {
    const s = stationAt(st, z);
    out.push([z, s.w * scale, s.h * scale, s.y, s.p]);
  }
  return out;
}

export function buildB52Model(d: JetData): VehicleModel {
  const root = new THREE.Group(), exterior = new THREE.Group(), shell = new THREE.Group(), cockpit = new THREE.Group();
  root.add(exterior, cockpit);
  exterior.add(shell);
  const kit = new Kit();
  const skin = skinTextures();
  const skinned = (p: THREE.MeshStandardMaterialParameters) =>
    new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.25, map: skin.map, bumpMap: skin.bump, bumpScale: 1.1, roughnessMap: skin.rough, ...p });
  // Gunship grey all over; the radome, control surfaces and anti-glare panel darker.
  const GREY = 0x5c6267, DARKER = 0x4b5156;
  const body = skinned({ vertexColors: true });
  const paint = skinned({ color: GREY });
  const accent = skinned({ color: DARKER });
  const dark = skinned({ color: 0x25282b, roughness: 0.7, metalness: 0.35 });
  const black = new THREE.MeshStandardMaterial({ color: 0x141517, roughness: 0.8, metalness: 0.2 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x9a9ea2, roughness: 0.35, metalness: 0.85 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xd6dade, roughness: 0.12, metalness: 1 });
  const heat = new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 0.5, metalness: 0.8 });
  const soot = sootMaterial();
  const rubber = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.92, metalness: 0 });
  const white = new THREE.MeshStandardMaterial({ color: 0xd8d8d2, roughness: 0.55, metalness: 0.1 });
  const bayMat = new THREE.MeshStandardMaterial({ color: 0x7d8277, roughness: 0.8, metalness: 0.2, side: THREE.DoubleSide });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x2a3a40, roughness: 0.05, metalness: 0.4, transparent: true, opacity: 0.55, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.8, side: THREE.DoubleSide });
  const glowMat = new THREE.MeshBasicMaterial({ color: 0x30ff70, toneMapped: false });
  const pilotMat = new THREE.MeshStandardMaterial({ color: 0x5a5f4a, roughness: 0.8 });
  const helmet = new THREE.MeshStandardMaterial({ color: 0x6b6e66, roughness: 0.5, metalness: 0.1 });
  const visorMat = new THREE.MeshStandardMaterial({ color: 0x1a1a18, roughness: 0.05, metalness: 0.9 });

  // ─── Fuselage ─────────────────────────────────────────────────────────────
  const paintC = new THREE.Color(GREY), radomeC = new THREE.Color(0x40454a), glareC = new THREE.Color(0x1d1f21);
  const lightC = paintC.clone().lerp(new THREE.Color(0xffffff), 0.06);
  const paintSkin = (g: THREE.BufferGeometry) => {
    const pos = g.attributes.position, col = g.attributes.color, c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      c.copy(paintC);
      if (y < -0.6) c.lerp(lightC, 0.6);
      if (z < -22.0) c.copy(radomeC);
      if (z > -21.95 && z < -20.85 && y > 0.6 && Math.abs(x) < 1.15) c.copy(glareC);
      // Walkway lines along the top.
      if (y > 1.7 && Math.abs(Math.abs(x) - 0.42) < 0.03 && z > -15 && z < 14) c.multiplyScalar(0.55);
      col.setXYZ(i, c.r, c.g, c.b);
    }
    return g;
  };
  const NOSE_END = -15.4;
  const B = B52_RACKS.bay;
  const bayCut = (x: number, y: number, z: number) => Math.abs(x) < B.half + 0.02 && y < -1.2 && z > B.z0 && z < B.z1;
  // Forward: sliced finely, the windows cut out (they become the glass); the flight deck sees the same skin, windows open.
  // The windows are cut per pixel (see windowCut), so their edges are exact however close the eye.
  const fwd = paintSkin(loft(fineStations(B52_FUSELAGE, -23.05, NOSE_END, 0.1), paintC, paintC, undefined, 96));
  const framed = windowCut(body.clone(), 'skin');
  mesh(fwd, framed, shell);
  const glassMesh = new THREE.Mesh(fwd.clone(), windowCut(glass, 'glass'));
  glassMesh.renderOrder = 2;
  shell.add(glassMesh);
  mesh(fwd.clone(), framed, cockpit);
  // The rest, with the bomb bay cut out of its belly.
  const aftSt = [
    ...fineStations(B52_FUSELAGE, NOSE_END, NOSE_END, 1),
    ...B52_FUSELAGE.filter((s) => s[0] > NOSE_END + 0.5 && (s[0] < B.z0 - 0.4 || s[0] > B.z1 + 0.4)),
    ...fineStations(B52_FUSELAGE, B.z0 - 0.4, B.z1 + 0.4, 0.2),
  ].sort((a, b) => a[0] - b[0]);
  const aft = cutSkin(paintSkin(loft(aftSt, paintC, paintC, undefined, 64)), bayCut);
  aft.cut.dispose();
  mesh(aft.kept, body, exterior);

  // Chin turrets: the steerable TV and infrared sensors under the nose.
  for (const sx of [-1, 1]) {
    kit.sphere(exterior, accent, 0.36, sx * 0.62, -1.0, -21.2, 1, 0.85, 1.25, 18);
    kit.sphere(exterior, glass, 0.15, sx * 0.62, -1.16, -21.6, 1, 1, 0.6, 12);
    kit.box(exterior, black, 0.18, 0.12, 0.04, sx * 0.62, -1.16, -21.66);
  }
  // Pitot probes and static ports; the refuelling receptacle and its guide lines behind the flight deck.
  for (const sx of [-1, 1]) {
    kit.cyl(exterior, metal, 0.015, 0.03, 0.55, sx * 1.12, 0.1, -21.65, 'z', 6);
    kit.sphere(exterior, dark, 0.04, sx * 1.48, 0.2, -19.0, 0.3, 1, 1, 6);
  }
  kit.box(exterior, black, 0.62, 0.04, 0.9, 0, 2.06, -15.9);
  kit.box(exterior, white, 0.03, 0.012, 2.4, -0.33, 2.07, -14.6);
  kit.box(exterior, white, 0.03, 0.012, 2.4, 0.33, 2.07, -14.6);
  // Ejection hatches: four up top, two underneath (the navigators go down).
  for (const [x, y, z, w, l] of [[-0.55, 2.08, -18.1, 0.75, 0.7], [0.55, 2.08, -18.1, 0.75, 0.7], [-0.55, 2.06, -16.7, 0.7, 0.75], [0.55, 2.06, -16.7, 0.7, 0.75], [-0.55, -1.84, -17.4, 0.7, 0.75], [0.55, -1.84, -17.4, 0.7, 0.75]] as const) {
    for (const s of [-1, 1]) {
      kit.box(exterior, dark, w, 0.014, 0.03, x, y, z + (s * l) / 2);
      kit.box(exterior, dark, 0.03, 0.014, l, x + (s * w) / 2, y, z);
    }
  }
  // Crew entry door under the left side.
  for (const s of [-1, 1]) {
    kit.box(exterior, dark, 0.8, 0.014, 0.03, -0.85, -1.84, -14.2 + s * 0.55);
    kit.box(exterior, dark, 0.03, 0.014, 1.1, -0.85 + s * 0.4, -1.84, -14.2);
  }
  // Blade antennas above and below; the dorsal fairing; the star tracker's port.
  for (const [y, z, h] of [[1.95, -12.5, 0.5], [1.92, -4.5, 0.4], [1.86, 4.5, 0.55], [-1.92, -13.0, 0.45], [-1.88, 6.4, 0.38], [-1.78, 9.5, 0.3]] as const) {
    const up = y > 0 ? 1 : -1;
    kit.box(exterior, dark, 0.035, h, 0.5, 0, y + (up * h) / 2, z, up * 0.35);
  }
  kit.box(exterior, paint, 0.22, 0.14, 7.5, 0, 1.96, 0.0);
  kit.sphere(exterior, glass, 0.12, 0, 2.08, -14.8, 1, 0.45, 1, 10);
  // ECM antenna blisters along the rear fuselage, formation light strips, the tail cone's ECM radome.
  for (const sx of [-1, 1]) {
    kit.sphere(exterior, accent, 1, sx * 1.22, 0.45, 15.6, 0.22, 0.32, 2.6, 14);
    kit.sphere(exterior, accent, 1, sx * 0.95, -0.5, 19.2, 0.18, 0.26, 1.6, 12);
    kit.box(exterior, glowMat, 0.02, 0.05, 1.0, sx * 1.53, 0.4, -10.0);
    kit.box(exterior, glowMat, 0.02, 0.05, 1.0, sx * 1.47, 0.6, 9.0);
    // Ram-air scoops on the flanks.
    kit.box(exterior, paint, 0.14, 0.26, 1.0, sx * 1.55, -0.6, -12.0, 0, 0, sx * 0.05);
    kit.box(exterior, soot, 0.02, 0.2, 0.05, sx * 1.62, -0.6, -12.5);
  }
  kit.sphere(exterior, accent, 1, 0, 0.84, 25.0, 0.3, 0.33, 1.1, 18);
  kit.box(exterior, dark, 0.9, 0.014, 1.6, 0, 1.7, 20.8);

  // Pilots in their seats, seen through the windscreen.
  for (const sx of [-1, 1]) {
    const px = sx * 0.55, sz = -18.45;
    kit.box(shell, dark, 0.52, 0.95, 0.2, px, 1.1, sz + 0.42);
    kit.box(shell, pilotMat, 0.44, 0.5, 0.32, px, 0.92, sz + 0.16);
    kit.sphere(shell, helmet, 0.15, px, 1.4, sz + 0.1, 1, 1.05, 1.1);
    kit.sphere(shell, visorMat, 0.13, px, 1.38, sz, 1, 0.75, 0.75);
  }

  // ─── Bomb bay: walls, ribs, racks, and the doors ──────────────────────────
  const bayLen = B.z1 - B.z0, bayMid = (B.z0 + B.z1) / 2, bayH = B.top - B.doors, bayY = (B.top + B.doors) / 2;
  for (const sx of [-1, 1]) kit.box(exterior, bayMat, 0.04, bayH, bayLen, sx * B.half, bayY, bayMid);
  kit.box(exterior, bayMat, B.half * 2, 0.04, bayLen, 0, B.top, bayMid);
  for (const z of [B.z0, B.z1]) kit.box(exterior, bayMat, B.half * 2, bayH, 0.05, 0, bayY, z);
  for (let z = B.z0 + 0.6; z < B.z1; z += 0.75) {
    for (const sx of [-1, 1]) kit.box(exterior, metal, 0.08, bayH, 0.06, sx * (B.half - 0.05), bayY, z);
    kit.box(exterior, metal, B.half * 2, 0.08, 0.06, 0, B.top - 0.05, z);
  }
  // Lamps in the bay roof, and the rack beams the bombs hang from.
  for (const z of [B.z0 + 1.5, bayMid, B.z1 - 1.5]) kit.box(exterior, white, 0.25, 0.03, 0.12, 0, B.top - 0.04, z);
  for (const x of [-0.5, -0.17, 0.17, 0.5]) for (const dz of [-1.1, 1.1]) kit.box(exterior, dark, 0.05, 1.95, 0.08, x, -0.55, -7.05 + dz);
  for (const z of [-3.55, -0.1]) for (const dz of [-1.3, 1.3]) kit.box(exterior, dark, 1.4, 0.08, 0.08, 0, 0.0, z + dz);
  for (const x of [-0.46, 0, 0.46]) for (const dz of [-0.9, 0.9]) kit.box(exterior, dark, 0.05, 1.95, 0.08, x, -0.55, 2.95 + dz);
  const bayDoors: THREE.Object3D[] = [];
  for (const sx of [-1, 1]) {
    const hinge = new THREE.Group();
    hinge.position.set(sx * B.half, -1.8, bayMid);
    hinge.userData = { side: sx };
    // Painted outside, stiffened inside, on a piano hinge.
    kit.box(hinge, paint, B.half, 0.05, bayLen - 0.05, -sx * B.half * 0.5, -0.04, 0);
    for (let z = -bayLen / 2 + 0.5; z < bayLen / 2; z += 1.1) kit.box(hinge, bayMat, B.half * 0.9, 0.05, 0.05, -sx * B.half * 0.5, 0.01, z);
    kit.cyl(hinge, metal, 0.035, 0.035, bayLen - 0.1, 0, -0.02, 0, 'z', 8);
    exterior.add(hinge);
    bayDoors.push(hinge);
  }

  // ─── Wings ────────────────────────────────────────────────────────────────
  const wingSections = [WING.rootX, 5, 9.7, 14, 18.1, 23, WING.tipX].map((x) => ({ x, ...wingAt(x) }));
  const rightWing = boxUV(airfoilGeo(wingSections, 18));
  const leftWing = boxUV(mirrorX(rightWing));
  kit.geo(exterior, paint, rightWing);
  kit.geo(exterior, paint, leftWing);
  // Fairing where the wing meets the fuselage.
  kit.box(exterior, paint, 3.0, 0.42, 10.0, 0, 1.68, wingAt(0).le + 5.0);
  const elevons: THREE.Object3D[] = [];
  const tip = wingAt(WING.tipX);
  for (const sx of [-1, 1]) {
    // Flaps along the inboard trailing edge (closed).
    for (const [x0, x1] of [[2.0, 9.0], [10.4, 17.3]]) {
      const a = wingAt(x0), b = wingAt(x1), fc = 0.22;
      const outline: [number, number][] = [[sx * x0, a.le + a.c * (1 - fc)], [sx * x1, b.le + b.c * (1 - fc)], [sx * x1, b.le + b.c - 0.05], [sx * x0, a.le + a.c - 0.05]];
      kit.geo(exterior, accent, plateGeo(outline, 0.05), 0, (a.y + b.y) / 2 + 0.01, 0);
    }
    // Spoilers: seven a side on the upper surface, hinged along a swept line; they rise on the wing going down.
    for (let i = 0; i < 7; i++) {
      const x = 4.2 + i * 2.5, w = wingAt(x + 1.1);
      const hinge = new THREE.Group();
      hinge.position.set(sx * x, wingAt(x).y + w.t * w.c * 0.42, wingAt(x).le + wingAt(x).c * 0.58);
      hinge.rotation.y = -sx * SWEEP;
      const flap = new THREE.Group();
      flap.userData = { side: sx, roll: 1, pitch: 0 };
      kit.box(flap, accent, 2.2, 0.04, 0.8, sx * 1.15, 0.0, 0.4);
      hinge.add(flap);
      exterior.add(hinge);
      elevons.push(flap);
    }
    // Formation light, static dischargers and the tip fairing.
    const w24 = wingAt(24.5);
    kit.box(exterior, glowMat, 1.2, 0.03, 0.06, sx * 24.5, w24.y + 0.14, w24.le + 0.8);
    for (let k = 0; k < 4; k++) {
      const x = WING.tipX - 0.4 - k * 1.1, w = wingAt(x);
      kit.cyl(exterior, dark, 0.01, 0.01, 0.35, sx * x, w.y, w.le + w.c + 0.12, 'z', 5);
    }
    kit.sphere(exterior, paint, 0.22, sx * (WING.tipX + 0.02), tip.y, tip.le + tip.c * 0.45, 0.6, 0.6, tip.c * 1.8, 10);
  }

  // ─── Engines: four pods of two TF33 turbofans ─────────────────────────────
  // A nacelle from its intake (s = 0) back: inner lip, cowl, fan exit, core cowl and nozzle, the plug.
  const profile: [number, number][] = [
    [0.42, 0.45], [0.5, 0.15], [0.54, 0.0], [0.6, -0.03], [0.66, 0.08], [0.71, 0.45], [0.72, 2.2], [0.7, 3.4], [0.64, 4.25],
    [0.6, 4.3], [0.5, 4.32], [0.49, 4.6], [0.46, 5.7], [0.4, 6.35], [0.32, 6.38], [0.2, 6.6], [0.02, 6.9],
  ];
  const nacelle = new THREE.LatheGeometry(profile.map(([r, s]) => new THREE.Vector2(r, s)), 28).rotateX(Math.PI / 2);
  nacelle.computeVertexNormals();
  const flames: THREE.Mesh[] = [];
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xff8a3a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const flameGeo = new THREE.ConeGeometry(0.3, 2.2, 12, 1, true).rotateX(Math.PI / 2).translate(0, 0, 1.1);
  for (const sx of [-1, 1]) {
    for (const px of PODS) {
      const P = podAt(px), w = wingAt(px), cx = sx * px;
      // Pylon: a deep blade from the pod's back up into the wing's underside.
      kit.box(exterior, paint, 0.34, w.y - P.y - 0.5, 4.4, cx, (w.y + P.y + 0.5) / 2, w.le + 0.6);
      kit.box(exterior, paint, 0.34, 0.5, 2.0, cx, P.y + 0.75, P.z + 3.2);
      for (const nx of [-NAC, NAC]) {
        const x = cx + nx;
        kit.geo(exterior, paint, nacelle.clone(), x, P.y, P.z);
        // The fan, set back in the intake: dark face, spinner, a ring of blades, the lip.
        kit.geo(exterior, soot, new THREE.CircleGeometry(0.46, 24).rotateY(Math.PI), x, P.y, P.z + 0.46);
        kit.geo(exterior, metal, new THREE.ConeGeometry(0.14, 0.32, 14).rotateX(-Math.PI / 2), x, P.y, P.z + 0.3);
        for (let k = 0; k < 14; k++) {
          const a = (k / 14) * Math.PI * 2;
          kit.box(exterior, heat, 0.04, 0.3, 0.015, x + Math.cos(a) * 0.27, P.y + Math.sin(a) * 0.27, P.z + 0.42, 0, 0.5, a - Math.PI / 2);
        }
        kit.geo(exterior, metal, new THREE.TorusGeometry(0.57, 0.03, 6, 28), x, P.y, P.z);
        // Hot section: the core nozzle with soot inside, and the glow the game turns up with the spool.
        kit.geo(exterior, heat, new THREE.CylinderGeometry(0.4, 0.43, 0.6, 20, 1, true).rotateX(Math.PI / 2), x, P.y, P.z + 6.1);
        kit.geo(exterior, soot, new THREE.CircleGeometry(0.33, 18), x, P.y, P.z + 6.25);
        const fl = new THREE.Mesh(flameGeo, flameMat);
        fl.position.set(x, P.y, P.z + 6.5);
        fl.renderOrder = 30;
        exterior.add(fl);
        flames.push(fl);
        // Cowl latches.
        for (let k = 0; k < 3; k++) kit.box(exterior, dark, 0.02, 0.05, 0.18, x + Math.sign(nx) * 0.72, P.y - 0.15 + k * 0.15, P.z + 1.8);
      }
      // The fairing between the two nacelles.
      kit.box(exterior, paint, 0.5, 0.9, 4.0, cx, P.y, P.z + 2.4);
    }
    // External tank near the tip, on its pylon, with its little fins.
    const tx = sx * 22.8, tw = wingAt(22.8), tz = tw.le + tw.c * 0.45, ty = tw.y - 1.05;
    const tankSt: Station[] = [[-3.6, 0.2, 0.2, 0, 2], [-2.4, 0.44, 0.44, 0, 2], [0, 0.5, 0.5, 0, 2], [2.0, 0.46, 0.46, 0, 2], [3.6, 0.15, 0.15, 0, 2]];
    const tank = loft(tankSt, paintC, paintC, undefined, 18);
    tank.deleteAttribute('color');
    kit.geo(exterior, paint, tank, tx, ty, tz);
    kit.box(exterior, paint, 0.18, 0.7, 2.4, tx, tw.y - 0.45, tz);
    for (const a of [0, Math.PI / 2]) kit.box(exterior, paint, 0.7, 0.03, 0.7, tx, ty, tz + 3.3, 0, 0, a + Math.PI / 4);
  }

  // ─── Tail: stabiliser with elevators, the fin and its rudder ──────────────
  const stab = (x: number): Section => {
    const k = x / 7.8;
    return { x, y: 1.0, le: 16.2 + k * 5.0, c: 6.2 - k * 3.6, t: 0.09 };
  };
  const rightStab = boxUV(airfoilGeo([0.5, 3.5, 7.8].map(stab), 14));
  const leftStab = boxUV(mirrorX(rightStab));
  kit.geo(exterior, paint, rightStab);
  kit.geo(exterior, paint, leftStab);
  for (const sx of [-1, 1]) {
    const a = stab(1.0), b = stab(7.4), ec = 0.9;
    const hinge = new THREE.Group();
    hinge.position.set(sx * 1.0, 1.0, a.le + a.c - ec);
    hinge.rotation.y = -sx * Math.atan((b.le + b.c - (a.le + a.c)) / 6.4);
    const el = new THREE.Group();
    el.userData = { side: sx, roll: 0, pitch: 1 };
    kit.geo(el, accent, plateGeo([[0, 0], [sx * 6.3, 0], [sx * 6.3, 0.6], [0, ec]], 0.06));
    hinge.add(el);
    exterior.add(hinge);
    elevons.push(el);
  }
  // Fin: a swept airfoil standing on the rear fuselage, 8 m tall.
  const FIN_Y = 1.25;
  const fin = (h: number): Section => {
    const k = h / 8.0;
    return { x: h, y: 0, le: 12.2 + k * 6.6, c: 9.6 - k * 6.2, t: 0.1 };
  };
  kit.geo(exterior, paint, boxUV(airfoilGeo([0, 3, 6, 8].map(fin), 14).rotateZ(Math.PI / 2)), 0, FIN_Y, 0);
  const rudders: THREE.Object3D[] = [];
  {
    const a = fin(0.6), b = fin(7.6), rc = 0.85;
    const hinge = new THREE.Group();
    hinge.position.set(0, FIN_Y + 0.6, a.le + a.c - rc);
    hinge.rotation.x = -Math.atan((b.le + b.c - (a.le + a.c)) / 7.0);
    const rud = new THREE.Group();
    kit.geo(rud, accent, plateGeo([[0, 0], [0, rc], [7.0, 0.55], [7.0, 0]], 0.07), 0, 0, 0, 0, 0, Math.PI / 2);
    hinge.add(rud);
    exterior.add(hinge);
    rudders.push(rud);
    // Antennas at the top, formation lights down both sides.
    kit.box(exterior, dark, 0.12, 0.3, 1.4, 0, FIN_Y + 8.05, fin(8).le + 0.9);
    for (const sx of [-1, 1]) kit.box(exterior, glowMat, 0.02, 1.4, 0.06, sx * 0.13, FIN_Y + 4.0, fin(4).le + 1.0);
  }

  // ─── Landing gear: four main trucks in tandem, outriggers near the tips ───
  const gear = new THREE.Group();
  const gp = d.gear.points, stroke = d.gear.stroke, groundY = gp[0][1];
  for (const z of [gp[0][2], gp[1][2]]) {
    for (const sx of [-1, 1]) {
      const x = sx * 1.25, r = 0.57;
      const wy = groundY + r - stroke * 0.5 + 0.02, top = -1.7, len = top - wy;
      kit.cyl(gear, metal, 0.13, 0.13, len * 0.6, x, top - len * 0.3, z);
      kit.cyl(gear, chrome, 0.095, 0.095, len * 0.45, x, wy + len * 0.3, z);
      kit.box(gear, metal, 0.06, len * 0.4, 0.06, x, wy + len * 0.4, z + 0.2, 0.3);
      kit.box(gear, metal, 0.85, 0.16, 0.2, x, wy, z);
      for (const s of [-0.34, 0.34]) {
        kit.cyl(gear, rubber, r, r, 0.36, x + s, wy, z, 'x', 22);
        kit.cyl(gear, metal, r * 0.55, r * 0.55, 0.38, x + s, wy, z, 'x', 14);
        kit.cyl(gear, dark, r * 0.2, r * 0.2, 0.4, x + s, wy, z, 'x', 8);
      }
      kit.box(gear, paint, 0.04, 1.1, 1.6, x + sx * 0.62, -2.15, z);
    }
    // The forward trucks carry the landing and taxi lights.
    if (z < 0) for (const sx of [-1, 1]) kit.box(gear, white, 0.2, 0.14, 0.08, sx * 0.6, -2.3, z - 0.3);
  }
  for (const sx of [-1, 1]) {
    const w = wingAt(21.4), x = sx * 21.4, z = w.le + w.c * 0.45, r = 0.38;
    const wy = groundY + 0.33 + r, top = w.y - 0.15;
    kit.cyl(gear, metal, 0.08, 0.08, top - wy, x, (top + wy) / 2, z);
    kit.cyl(gear, chrome, 0.06, 0.06, 0.5, x, wy + 0.4, z);
    kit.cyl(gear, rubber, r, r, 0.22, x, wy, z, 'x', 18);
    kit.cyl(gear, metal, r * 0.55, r * 0.55, 0.24, x, wy, z, 'x', 12);
    kit.box(gear, paint, 0.04, 1.0, 1.1, x + sx * 0.2, top - 0.6, z);
  }
  exterior.add(gear);

  // ─── Bombs on their racks: in the bay and on the stores beams under each wing ─
  const bombs: THREE.Object3D[] = [];
  const bombMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65, metalness: 0.15 });
  const geos = new Map<string, THREE.BufferGeometry>();
  (LOADOUTS[d.id]?.bombs ?? []).forEach((spec) => {
    let g = geos.get(spec.kind);
    if (!g) geos.set(spec.kind, (g = bombGeometryOf(spec.kind)));
    (spec.from ?? []).forEach((p, n) => {
      if (n >= spec.count) return;
      const b = new THREE.Mesh(g, bombMat);
      b.position.set(p[0], p[1], p[2]);
      b.userData = { kind: spec.kind, n };
      exterior.add(b);
      bombs.push(b);
    });
  });
  // The admin special, in the bay's middle in place of the bombs there: out of sight until it is loaded.
  const nuke = buildNuke(true);
  const [nx, ny, nz] = NUKE_BOMB.from![0];
  nuke.root.position.set(nx, ny, nz);
  nuke.root.userData = { kind: 'nuke', n: 0 };
  nuke.root.visible = false;
  exterior.add(nuke.root);
  bombs.push(nuke.root);
  for (const sx of [-1, 1]) {
    for (const [beam, len] of [[B52_RACKS.mk82Beam, 9.4], [B52_RACKS.jdamBeam, 7.6]] as const) {
      const x = sx * beam.x, zc = (beam.z[0] + beam.z[beam.z.length - 1]) / 2, w = wingAt(beam.x);
      kit.box(exterior, paint, 0.3, 0.22, len, x, beam.y + 0.12, zc);
      kit.box(exterior, paint, 0.26, w.y - beam.y - 0.1, 2.6, x, (w.y + beam.y) / 2, w.le + 1.8);
      for (const z of beam.z) kit.box(exterior, dark, 0.7, 0.05, 0.08, x, beam.y + 0.02, z);
    }
  }

  // ─── Lights ───────────────────────────────────────────────────────────────
  const L2 = lights(exterior, [[-WING.tipX - 0.2, tip.y, tip.le + tip.c * 0.4], [WING.tipX + 0.2, tip.y, tip.le + tip.c * 0.4], [0, 0.9, 25.9]], [0, 2.05, -6.0], 0.12);
  const under = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), L2.beacon);
  under.position.set(0, -1.96, 8.0);
  exterior.add(under);
  L2.landingLight.position.set(0, -2.3, gp[0][2] - 0.5);
  L2.landingLight.target.position.set(0, -8, gp[0][2] - 40);
  root.add(L2.landingLight, L2.landingLight.target);

  const materials = finish(root, kit);
  // The eye: the aircraft commander's seat, on the left.
  const eye = new THREE.Vector3(-0.55, 1.36, -18.55);
  let interior: B52Cockpit | null = null;
  return {
    kind: 'jet', root, exterior, shell, cockpit, ...noRotor(),
    eye, ...L2, exhaust: new THREE.Vector3(-PODS[0], podAt(PODS[0]).y, podAt(PODS[0]).z + 6.8), materials, missiles: [],
    gear, flames, rudders, elevons, bombs, bayDoors,
    updateCockpit: (f: CockpitFrame) => {
      if (!interior) {
        interior = new B52Cockpit({ eye, stations: B52_FUSELAGE, isWindow, engines: d.engine.count });
        cockpit.add(interior.group);
      }
      interior.update(f);
    },
    dispose: () => {
      interior?.dispose();
      root.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    },
  };
}
