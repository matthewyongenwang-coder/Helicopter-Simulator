import * as THREE from 'three';
import type { Station } from '../data/aircraftVisual';
import type { JetData } from '../data/vehicles';
import { LOADOUTS } from '../data/weapons';
import { airfoilGeo, cutSkin, fineStations, mirrorX, type Section } from './b52Model';
import type { CockpitFrame } from './cockpit';
import { boxUV, skinTextures, stationAt } from './heliDetail';
import { loft } from './heliModel';
import { bombGeometry, merge, paint as tint } from './ordnance';
import { JetCockpit, jetTub } from './vehicleInteriors';
import { finish, Kit, lights, mesh, noRotor, plateGeo, sootMaterial, type VehicleModel } from './vehicleModels';

/**
 * The A-10C, outside and in. Body axes as everywhere: +X right, +Y up, −Z forward, origin at
 * the centre of gravity (about the wing's quarter chord).
 *
 * Everything hangs off the cannon: the seven-barrel gun runs down the middle of the nose, so the
 * nose wheel sits off to its right. A straight, thick, low wing, level inboard and cranked up
 * outboard, with drooped tips and split ailerons; the main wheels fold forward into pods and
 * stay half out. Two fat turbofans ride high on the rear fuselage, screened from below by the
 * wing and tailplane, with a fin at each end of the tail. And the shark's mouth round the gun.
 */

/** Fuselage: [z, half width, half height, centre height, squareness]. */
const FUSELAGE: Station[] = [
  [-8.13, 0.16, 0.18, -0.34, 2],
  [-7.98, 0.31, 0.34, -0.33, 2],
  [-7.65, 0.42, 0.47, -0.29, 2.05],
  [-7.1, 0.52, 0.6, -0.22, 2.15],
  [-6.4, 0.59, 0.71, -0.14, 2.3],
  [-5.5, 0.64, 0.8, -0.06, 2.5],
  [-4.2, 0.68, 0.86, -0.01, 2.7],
  [-2.2, 0.7, 0.84, 0, 2.8],
  [0, 0.7, 0.8, 0.02, 2.8],
  [2.0, 0.68, 0.74, 0.07, 2.7],
  [3.8, 0.62, 0.64, 0.16, 2.6],
  [5.4, 0.52, 0.5, 0.28, 2.4],
  [6.8, 0.38, 0.35, 0.4, 2.2],
  [7.8, 0.22, 0.2, 0.48, 2],
  [8.1, 0.1, 0.1, 0.5, 2],
];

/** The wing: level out to the crank, then dihedral and taper. */
const WING = { y: -0.52, le: -1.42, chord: 3.04, crank: 3.55, tip: 8.35, tipChord: 2.0, dihedral: 7 * (Math.PI / 180), t: 0.15 };
function wingAt(x: number): Section {
  const k = Math.max(0, Math.min(1, (x - WING.crank) / (WING.tip - WING.crank)));
  return { x, y: WING.y + Math.max(0, x - WING.crank) * Math.tan(WING.dihedral), le: WING.le + k * 0.36, c: WING.chord + k * (WING.tipChord - WING.chord), t: WING.t - k * 0.02 };
}
const POD_X = 2.62;
const ENGINE = { x: 1.28, y: 1.3, z: 2.35 };
const TAIL = { y: 0.42, le: 6.35, chord: 1.72, half: 2.85 };

/** A Maverick: a thick white body with a glass seeker, long delta wings and tail fins, 2.5 m long. */
function maverick(): THREE.BufferGeometry {
  const L = 2.45, r = 0.15;
  const along = (g: THREE.BufferGeometry) => g.rotateX(-Math.PI / 2);
  const parts = [
    tint(along(new THREE.CylinderGeometry(r, r, L * 0.84, 16)).translate(0, 0, 0.06), 0xd9d8cf),
    tint(along(new THREE.SphereGeometry(r, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2)).scale(1, 1, 1.25).translate(0, 0, -L * 0.36), 0x2a2622),
    tint(along(new THREE.CylinderGeometry(r * 1.03, r * 1.03, 0.07, 16)).translate(0, 0, -L * 0.32), 0x6f6a55),
    tint(along(new THREE.CylinderGeometry(r * 1.02, r * 1.02, 0.05, 16)).translate(0, 0, -0.45), 0xc9a83a),
    tint(along(new THREE.CylinderGeometry(r * 0.6, r * 0.8, 0.1, 16)).translate(0, 0, L * 0.47), 0x222222),
  ];
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2 + Math.PI / 4;
    const wing = plateGeo([[r * 0.8, -0.35], [r + 0.26, 0.8], [r * 0.8, 0.8]], 0.012);
    const fin = new THREE.BoxGeometry(0.2, 0.014, 0.2).translate(r + 0.13, 0, L * 0.42);
    parts.push(tint(wing.rotateZ(a), 0xcfcec4), tint(fin.rotateZ(a), 0xcfcec4));
  }
  return merge(parts);
}

/** The shark's mouth and eyes, drawn flat: along it from nose to cheek, up it from the belly to the brow; mirrored for the left side. */
function sharkTexture(): THREE.CanvasTexture {
  const W = 1024, H = 1024, c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  // Up the canvas is round the nose: the middle is the belly line, the halves the two sides.
  const X = (s: number) => s * W, Y = (t: number, side: number) => H / 2 - side * t * (H / 2);
  const upper = (s: number) => 0.46 + 0.02 * s + 0.2 * s * s;
  const lower = (s: number) => 0.2 - 0.1 * s + 0.55 * s * s * s;
  const N = 40, S0 = 0.03, S1 = 0.93;
  for (const side of [1, -1]) {
    const lip = (f: (s: number) => number, grow: number) => Array.from({ length: N + 1 }, (_, i) => {
      const s = S0 + ((S1 - S0) * i) / N;
      return [X(s), Y(Math.min(f(s), 0.7) + grow, side)] as const;
    });
    const mouth = (grow: number, fill: string) => {
      const top = lip((s) => Math.max(upper(s), lower(s)), grow), bottom = lip((s) => Math.min(upper(s), lower(s)), -grow).reverse();
      g.fillStyle = fill;
      g.beginPath();
      for (const [i, [x, y]] of [...top, ...bottom].entries()) i ? g.lineTo(x, y) : g.moveTo(x, y);
      g.closePath();
      g.fill();
    };
    mouth(0.035, '#101113');
    mouth(0.008, '#7d1512');
    // Teeth: down from the top lip and up from the bottom one, shorter toward the corner.
    g.fillStyle = '#ece9dd';
    const n = 11;
    for (const [f, dir] of [[upper, -1], [lower, 1]] as const) {
      for (let i = 0; i < n; i++) {
        const a = S0 + 0.02 + (i / n) * 0.74, b = a + 0.74 / n, mid = (a + b) / 2;
        const gap = Math.max(0, upper(mid) - lower(mid));
        g.beginPath();
        g.moveTo(X(a), Y(f(a), side));
        g.lineTo(X(b), Y(f(b), side));
        g.lineTo(X(mid + 0.012), Y(f(mid) + dir * gap * 0.42, side));
        g.closePath();
        g.fill();
      }
    }
    // The eye, over the mouth.
    const ex = X(0.47), ey = Y(0.83, side);
    g.fillStyle = '#101113';
    g.beginPath(); g.ellipse(ex, ey, 74, 40, side * -0.18, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#ece9dd';
    g.beginPath(); g.ellipse(ex, ey, 60, 29, side * -0.18, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#101113';
    g.beginPath(); g.ellipse(ex - 12, ey, 21, 25, 0, 0, Math.PI * 2); g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** The skin round the nose, a hair outside the fuselage, for the shark's mouth to lie on. */
function sharkPatch(): THREE.BufferGeometry {
  const z0 = -7.86, z1 = -5.55, nz = 40, na = 48, pos: number[] = [], uv: number[] = [], idx: number[] = [];
  // Round from the left brow, under the belly, to the right brow.
  const span = (125 * Math.PI) / 180;
  for (let i = 0; i <= nz; i++) {
    const s = i / nz, z = z0 + (z1 - z0) * s, q = stationAt(FUSELAGE, z), e = 2 / q.p;
    for (let k = 0; k <= na; k++) {
      const u = (k / na) * 2 - 1, a = -Math.PI / 2 + u * span, cs = Math.cos(a), sn = Math.sin(a);
      pos.push(Math.sign(cs) * Math.pow(Math.abs(cs), e) * (q.w + 0.012), q.y + Math.sign(sn) * Math.pow(Math.abs(sn), e) * (q.h + 0.012), z);
      uv.push(s, 0.5 + u / 2);
    }
  }
  const ring = na + 1;
  for (let i = 0; i < nz; i++) for (let k = 0; k < na; k++) {
    const a = i * ring + k, b = a + 1, c = a + ring, d = c + 1;
    idx.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export function buildA10Model(d: JetData): VehicleModel {
  const root = new THREE.Group(), exterior = new THREE.Group(), shell = new THREE.Group(), cockpit = new THREE.Group();
  root.add(exterior, cockpit);
  exterior.add(shell);
  const kit = new Kit();
  const skin = skinTextures();
  const skinned = (p: THREE.MeshStandardMaterialParameters) =>
    new THREE.MeshStandardMaterial({ roughness: 0.68, metalness: 0.18, map: skin.map, bumpMap: skin.bump, bumpScale: 1.1, roughnessMap: skin.rough, ...p });
  // Two greys: the darker one over the top, the lighter underneath and round the nose.
  const GREY = 0x747c82, DARKER = 0x596168;
  const body = skinned({ vertexColors: true });
  const paint = skinned({ color: GREY });
  const accent = skinned({ color: DARKER });
  const dark = skinned({ color: 0x24272b, roughness: 0.7, metalness: 0.35 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x9a9ea2, roughness: 0.35, metalness: 0.85 });
  const gunmetal = new THREE.MeshStandardMaterial({ color: 0x3a3c3e, roughness: 0.42, metalness: 0.9 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xd6dade, roughness: 0.12, metalness: 1 });
  const heat = new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 0.5, metalness: 0.8 });
  const soot = sootMaterial();
  const rubber = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.92, metalness: 0 });
  const white = new THREE.MeshStandardMaterial({ color: 0xd8d8d2, roughness: 0.55, metalness: 0.1 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x39474a, roughness: 0.04, metalness: 0.4, transparent: true, opacity: 0.5, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.7 });
  const pilotMat = new THREE.MeshStandardMaterial({ color: 0x5a5f4a, roughness: 0.8 });
  const helmet = new THREE.MeshStandardMaterial({ color: 0x6b6e66, roughness: 0.5, metalness: 0.1 });
  const visor = new THREE.MeshStandardMaterial({ color: 0x1a1a18, roughness: 0.05, metalness: 0.9 });
  const glowMat = new THREE.MeshBasicMaterial({ color: 0x30ff70, toneMapped: false });

  // ─── Fuselage ─────────────────────────────────────────────────────────────
  const lightC = new THREE.Color(GREY), darkC = new THREE.Color(DARKER), glareC = new THREE.Color(0x23262a);
  const paintSkin = (g: THREE.BufferGeometry) => {
    const pos = g.attributes.position, col = g.attributes.color, c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const edge = 0.12 + 0.16 * Math.sin(z * 0.9);
      c.copy(lightC).lerp(darkC, THREE.MathUtils.smoothstep(y, edge - 0.08, edge + 0.14) * THREE.MathUtils.smoothstep(z, -7.2, -6.2));
      // The anti-glare panel ahead of the windscreen.
      if (z > -7.7 && z < -6.1 && y > -0.05 && Math.abs(x) < 0.34) c.copy(glareC);
      col.setXYZ(i, c.r, c.g, c.b);
    }
    return g;
  };
  const cz = -4.75, canopy = { len: 3.1, w: 0.5, h: 0.62, framed: true };
  const at = stationAt(FUSELAGE, cz), sillY = at.y + at.h * 0.74;
  const fine = [...fineStations(FUSELAGE, -8.13, -2.6, 0.08), ...FUSELAGE.filter((s) => s[0] > -2.55)];
  const fuselage = paintSkin(loft(fine, lightC, lightC, undefined, 48));
  mesh(fuselage, body, shell);
  // From the cockpit: the same skin, opened under the canopy.
  const eye = new THREE.Vector3(0, sillY + 0.33, cz + 0.05);
  const tub = jetTub(eye.z, cz, canopy.len), half = canopy.len / 2;
  const inside = cutSkin(fuselage.clone(), (x, y, z) => z > tub.zFront && z < tub.zBack && y > sillY - 0.1 &&
    Math.abs(x) < canopy.w * Math.sqrt(Math.max(0, 1 - ((z - cz) / half) ** 2)) + 0.03);
  inside.cut.dispose();
  mesh(inside.kept, body, cockpit);
  // The shark's mouth. Not a lit "standard" material: the far-off mesh and the weathering leave it out.
  const shark = mesh(sharkPatch(), new THREE.MeshLambertMaterial({ map: sharkTexture(), transparent: true, alphaTest: 0.35, polygonOffset: true, polygonOffsetFactor: -1 }), exterior);
  shark.renderOrder = 1;

  // ─── The cannon ───────────────────────────────────────────────────────────
  const gunAt = LOADOUTS[d.id].gun!.muzzles[0], barrels = new THREE.Group();
  barrels.position.set(gunAt[0], gunAt[1], gunAt[2] + 0.65);
  exterior.add(barrels);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    kit.cyl(barrels, gunmetal, 0.022, 0.024, 1.3, Math.cos(a) * 0.075, Math.sin(a) * 0.075, 0, 'z', 10);
    kit.geo(barrels, soot, new THREE.CircleGeometry(0.015, 10).rotateY(Math.PI), Math.cos(a) * 0.075, Math.sin(a) * 0.075, -0.655);
  }
  for (const z of [-0.6, -0.36, -0.1]) kit.cyl(barrels, metal, 0.108, 0.108, 0.05, 0, 0, z, 'z', 18);
  kit.cyl(exterior, dark, 0.16, 0.2, 0.5, gunAt[0], gunAt[1], -7.78, 'z', 20);
  // Soot from the gun, back along the belly.
  kit.box(exterior, dark, 0.3, 0.012, 1.4, 0, stationAt(FUSELAGE, -6.6).y - stationAt(FUSELAGE, -6.6).h - 0.004, -6.3, -0.09);

  // ─── Canopy and pilot ─────────────────────────────────────────────────────
  const bubble = mesh(new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), glass, shell, 0, sillY - 0.05, cz);
  bubble.scale.set(canopy.w, canopy.h, half);
  bubble.renderOrder = 2;
  kit.geo(shell, dark, new THREE.TorusGeometry(1, 0.035, 6, 40).rotateX(Math.PI / 2), 0, sillY - 0.04, cz, 0, 0, 0, [canopy.w, 1, half]);
  for (const f of [-0.42, 0.5]) {
    const k = Math.sqrt(1 - f * f);
    kit.geo(shell, dark, new THREE.TorusGeometry(1, 0.045, 6, 24, Math.PI), 0, sillY - 0.05, cz + f * half, 0, 0, 0, [canopy.w * k, canopy.h * k, 1]);
  }
  kit.box(shell, dark, 0.5, 0.95, 0.18, 0, sillY + 0.04, cz + 0.52);
  kit.box(shell, pilotMat, 0.42, 0.42, 0.3, 0, sillY - 0.06, cz + 0.28);
  kit.sphere(shell, helmet, 0.15, 0, sillY + 0.22, cz + 0.22, 1, 1.05, 1.1);
  kit.sphere(shell, visor, 0.13, 0, sillY + 0.2, cz + 0.12, 1, 0.75, 0.75);
  kit.box(shell, dark, 0.62, 0.18, 0.5, 0, sillY - 0.02, cz - 0.62);
  // The spine behind the canopy, and the steps' fold-out ladder door on the left.
  mesh(loft([[cz + 1.25, 0.3, 0.2, sillY - 0.08, 2.2], [-1.2, 0.36, 0.2, sillY - 0.08, 2.4], [2.6, 0.26, 0.12, 0.72, 2.2]], darkC, darkC, undefined, 18), body, exterior);
  for (const s of [-1, 1]) {
    kit.box(exterior, dark, 0.012, 0.5, 0.012, -0.677, -0.15, -4.4 + s * 0.21);
    kit.box(exterior, dark, 0.012, 0.012, 0.42, -0.677, -0.15 + s * 0.25, -4.4);
  }

  // ─── Wings ────────────────────────────────────────────────────────────────
  const right = boxUV(airfoilGeo([0.4, 2, WING.crank, 5.2, 7, WING.tip].map(wingAt), 16)), left = boxUV(mirrorX(right));
  kit.geo(exterior, accent, right);
  kit.geo(exterior, accent, left);
  const elevons: THREE.Object3D[] = [];
  for (const sx of [-1, 1]) {
    // Drooped tips, which cut the wingtip's wash.
    const tip = wingAt(WING.tip);
    const droop = boxUV(airfoilGeo([{ ...tip, x: 0, y: 0 }, { ...tip, x: 0.32, y: -0.1, le: tip.le + 0.05, c: tip.c * 0.95 }, { ...tip, x: 0.44, y: -0.42, le: tip.le + 0.22, c: tip.c * 0.75, t: 0.1 }], 12));
    kit.geo(exterior, accent, sx > 0 ? droop : boxUV(mirrorX(droop)), sx * WING.tip, tip.y, 0);
    // Flaps: drawn closed, a panel line apart.
    const f0 = wingAt(0.9), f1 = wingAt(3.4);
    kit.geo(exterior, paint, plateGeo([[sx * f0.x, f0.le + f0.c * 0.76], [sx * f1.x, f1.le + f1.c * 0.76], [sx * f1.x, f1.le + f1.c - 0.03], [sx * f0.x, f0.le + f0.c - 0.03]], 0.09), 0, WING.y + 0.03, 0);
    // Split ailerons: two leaves that part to brake, hinged along the outer trailing edge.
    const a0 = wingAt(4.9), a1 = wingAt(7.9), hinge = new THREE.Group(), leaf = new THREE.Group();
    hinge.position.set(sx * a0.x, a0.y + 0.03, a0.le + a0.c * 0.76);
    hinge.rotation.z = sx * WING.dihedral;
    leaf.userData = { side: sx, roll: 1.1, pitch: 0 };
    const cut = a1.le + a1.c * 0.76 - (a0.le + a0.c * 0.76), len = (a1.x - a0.x) / Math.cos(WING.dihedral);
    kit.geo(leaf, paint, plateGeo([[0, 0], [sx * len, cut], [sx * len, cut + a1.c * 0.24], [0, a0.c * 0.24]], 0.085));
    hinge.add(leaf);
    exterior.add(hinge);
    elevons.push(leaf);
    // Wheel pods under the wing's leading edge: the tyre stands half out even when folded.
    mesh(loft([[-2.75, 0.1, 0.12, 0, 2], [-2.35, 0.27, 0.3, 0, 2.2], [-1.2, 0.33, 0.37, 0, 2.4], [0.4, 0.31, 0.34, 0.02, 2.3], [2.0, 0.12, 0.14, 0.1, 2]], darkC, lightC, undefined, 20), body, exterior, sx * POD_X, WING.y - 0.18, 0);
    kit.cyl(exterior, rubber, 0.36, 0.36, 0.22, sx * POD_X, WING.y - 0.42, -1.75, 'x', 20);
    kit.cyl(exterior, metal, 0.18, 0.18, 0.24, sx * POD_X, WING.y - 0.42, -1.75, 'x', 14);
    // Pylons.
    for (const x of [1.25, 3.6, 4.85, 6.0]) {
      const w = wingAt(x);
      kit.box(exterior, paint, 0.09, 0.3, 1.5, sx * x, w.y - 0.24, w.le + 1.0);
    }
    kit.box(exterior, glowMat, 0.5, 0.02, 0.05, sx * 7.5, wingAt(7.5).y + 0.16, wingAt(7.5).le + 0.75);
    // Countermeasure buckets in the wingtips and behind the pods.
    for (let k = 0; k < 3; k++) kit.box(exterior, dark, 0.09, 0.012, 0.16, sx * POD_X + (k - 1) * 0.11, WING.y - 0.31, 1.5);
  }

  // ─── Engines: two TF34 turbofans on stub pylons ───────────────────────────
  const cowl: [number, number][] = [[0.5, 0.5], [0.55, 0.16], [0.6, 0], [0.66, -0.02], [0.72, 0.12], [0.77, 0.6], [0.78, 1.4], [0.74, 2.0], [0.66, 2.35], [0.6, 2.36], [0.5, 2.38], [0.47, 2.7], [0.42, 3.2], [0.36, 3.24], [0.22, 3.4], [0.02, 3.75]];
  const nacelle = new THREE.LatheGeometry(cowl.map(([r, s]) => new THREE.Vector2(r, s)), 32).rotateX(Math.PI / 2);
  nacelle.computeVertexNormals();
  const flames: THREE.Mesh[] = [];
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xff8a3a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  for (const sx of [-1, 1]) {
    const x = sx * ENGINE.x, { y, z } = ENGINE;
    kit.geo(exterior, accent, boxUV(nacelle.clone()), x, y, z);
    kit.box(exterior, accent, 0.8, 0.26, 2.1, sx * 0.62, 0.78, z + 1.15, 0, 0, sx * 0.55);
    // The fan, set back in the intake.
    kit.geo(exterior, soot, new THREE.CircleGeometry(0.54, 28).rotateY(Math.PI), x, y, z + 0.46);
    kit.geo(exterior, white, new THREE.ConeGeometry(0.15, 0.34, 16).rotateX(-Math.PI / 2), x, y, z + 0.28);
    for (let k = 0; k < 18; k++) {
      const a = (k / 18) * Math.PI * 2;
      kit.box(exterior, metal, 0.05, 0.36, 0.014, x + Math.cos(a) * 0.32, y + Math.sin(a) * 0.32, z + 0.42, 0, 0.55, a - Math.PI / 2);
    }
    kit.geo(exterior, metal, new THREE.TorusGeometry(0.63, 0.035, 8, 32), x, y, z);
    kit.geo(exterior, heat, new THREE.CylinderGeometry(0.4, 0.46, 0.5, 24, 1, true).rotateX(Math.PI / 2), x, y, z + 2.95);
    const fl = new THREE.Mesh(new THREE.ConeGeometry(0.24, 1.1, 14, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.55), flameMat);
    fl.position.set(x, y, z + 3.3);
    fl.renderOrder = 30;
    exterior.add(fl);
    flames.push(fl);
    for (const s of [0.9, 1.5]) kit.box(exterior, dark, 0.02, 0.06, 0.16, x + sx * 0.775, y - 0.1, z + s);
  }

  // ─── Tail: a slab across the end of the fuselage, a fin and rudder at each tip ─
  const slab = (x: number): Section => ({ x, y: TAIL.y, le: TAIL.le + x * 0.03, c: TAIL.chord - x * 0.03, t: 0.12 });
  const rightTail = boxUV(airfoilGeo([0.1, 1.5, TAIL.half].map(slab), 12));
  kit.geo(exterior, accent, rightTail);
  kit.geo(exterior, accent, boxUV(mirrorX(rightTail)));
  const rudders: THREE.Object3D[] = [];
  for (const sx of [-1, 1]) {
    const el = new THREE.Group();
    el.position.set(sx * 0.35, TAIL.y, TAIL.le + TAIL.chord * 0.72);
    el.userData = { side: sx, roll: 0, pitch: 1 };
    kit.geo(el, paint, plateGeo([[0, 0], [sx * 2.35, 0], [sx * 2.35, 0.5], [0, 0.54]], 0.08));
    exterior.add(el);
    elevons.push(el);
    // The fin stands above and below the tailplane; its corners are cut round.
    const fin = new THREE.Group();
    fin.position.set(sx * TAIL.half, 0, TAIL.le - 0.32);
    kit.geo(fin, accent, plateGeo([[-0.34, 0.5], [-0.15, 0.18], [0.3, 0.02], [1.9, 0.3], [2.35, 0.52], [2.45, 0.8], [2.45, 1.35], [-0.34, 1.35]], 0.11), 0, 0, 0, 0, 0, Math.PI / 2);
    const rud = new THREE.Group();
    rud.position.set(0, 0, 1.35);
    kit.geo(rud, paint, plateGeo([[-0.3, 0.02], [2.4, 0.02], [2.36, 0.42], [2.2, 0.56], [-0.18, 0.62], [-0.3, 0.45]], 0.09), 0, 0, 0, 0, 0, Math.PI / 2);
    fin.add(rud);
    rudders.push(rud);
    kit.box(fin, glowMat, 0.02, 0.6, 0.05, sx * 0.09, 1.3, 0.5);
    exterior.add(fin);
  }

  // ─── Landing gear: the nose leg stands to the right of the gun ─────────────
  const gear = new THREE.Group();
  d.gear.points.forEach((p, i) => {
    const nose = i === 0, x = nose ? 0.34 : p[0], r = nose ? 0.3 : 0.45;
    const wy = p[1] + r - d.gear.stroke * 0.5 + 0.02, top = nose ? -0.75 : WING.y - 0.25, len = top - wy;
    kit.cyl(gear, metal, 0.075, 0.075, len * 0.6, x, top - len * 0.3, p[2]);
    kit.cyl(gear, chrome, 0.052, 0.052, len * 0.55, x, wy + len * 0.28, p[2]);
    kit.box(gear, metal, 0.05, len * 0.42, 0.05, x, wy + len * 0.4, p[2] + 0.12, 0.25);
    kit.cyl(gear, rubber, r, r, nose ? 0.2 : 0.28, x, wy, p[2], 'x', 22);
    kit.cyl(gear, metal, r * 0.55, r * 0.55, nose ? 0.22 : 0.3, x, wy, p[2], 'x', 14);
    kit.box(gear, paint, 0.03, len * 0.6, 0.7, x + (nose ? 0.26 : Math.sign(p[0]) * 0.3), top - len * 0.3, p[2]);
    if (nose) for (const s of [-1, 1]) kit.box(gear, white, 0.13, 0.13, 0.06, x + s * 0.12, wy + len * 0.62, p[2] - 0.1);
  });
  exterior.add(gear);

  // Refuelling slot in the nose, blade antennas, the laser-spot pod, pitot on the right wing.
  kit.box(exterior, dark, 0.22, 0.02, 0.42, 0, stationAt(FUSELAGE, -7.2).y + stationAt(FUSELAGE, -7.2).h, -7.2, 0.2);
  for (const [y, z, h] of [[0.76, -0.6, 0.26], [0.72, 1.1, 0.2], [-0.8, -1.4, -0.22], [-0.7, 2.6, -0.18]] as const) kit.box(exterior, dark, 0.02, Math.abs(h), 0.22, 0, y + h / 2, z, 0.35 * Math.sign(h));
  kit.cyl(exterior, metal, 0.012, 0.022, 0.9, 7.9, wingAt(7.9).y, wingAt(7.9).le - 0.4, 'z', 6);
  kit.cyl(exterior, dark, 0.13, 0.13, 1.7, 3.6, wingAt(3.6).y - 0.52, 0.1, 'z', 16);
  kit.sphere(exterior, glass, 0.13, 3.6, wingAt(3.6).y - 0.52, -0.78, 1, 1, 0.9, 14);

  // ─── Stores ───────────────────────────────────────────────────────────────
  const L = LOADOUTS[d.id], missiles: THREE.Object3D[] = [], bombs: THREE.Object3D[] = [];
  const mg = maverick(), bg = bombGeometry();
  const mmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.2 });
  for (const [x, y, z] of L.missile!.rails) {
    const m = mesh(mg, mmat, exterior, x, y, z + 0.4);
    missiles.push(m);
    kit.box(exterior, dark, 0.07, 0.08, 1.9, x, y + 0.2, z + 0.4);
  }
  for (const sx of [-1, 1]) kit.box(exterior, dark, 0.75, 0.07, 0.5, sx * 4.85, wingAt(4.85).y - 0.38, wingAt(4.85).le + 1.1);
  // Three bombs to a side: one inboard, two on the outer pylon's rack.
  const hang: [number, number][] = [[6.0, 0.55], [5.98, 0.86], [1.25, 0.56]];
  for (let i = 0; i < L.bombs![0].count; i++) {
    const sx = i % 2 ? 1 : -1, [x, drop] = hang[i >> 1];
    const b = mesh(bg, mmat, exterior, sx * x, wingAt(x).y - drop, wingAt(x).le + 1.05);
    b.userData = { type: 0, n: i };
    bombs.push(b);
  }

  const tip = wingAt(WING.tip);
  const L2 = lights(exterior, [[-WING.tip - 0.42, tip.y - 0.1, tip.le + 0.5], [WING.tip + 0.42, tip.y - 0.1, tip.le + 0.5], [0, 0.5, 8.18]], [0, 0.88, 0.3], 0.07);
  L2.landingLight.position.set(0.34, -1.3, -5.1);
  L2.landingLight.target.position.set(0, -6, -40);
  root.add(L2.landingLight, L2.landingLight.target);
  const materials = finish(root, kit);
  let interior: JetCockpit | null = null;
  return {
    kind: 'jet', root, exterior, shell, cockpit, ...noRotor(),
    eye, ...L2, exhaust: new THREE.Vector3(-ENGINE.x, ENGINE.y, ENGINE.z + 3.4), materials, missiles,
    gear, flames, rudders, elevons, bombs, gatlings: [barrels],
    updateCockpit: (f: CockpitFrame) => {
      if (!interior) {
        interior = new JetCockpit({ id: d.id, eye, sillY, cz, canopy, engines: d.engine.count });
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
