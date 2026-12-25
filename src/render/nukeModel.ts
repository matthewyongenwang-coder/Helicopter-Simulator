import * as THREE from 'three';
import { merge, paint } from './ordnance';

/**
 * The B53, 3.76 m long and 1.27 m across: a blunt nose that crushes to take the landing, a
 * plain drab case banded where its sections bolt together, four thick fins, and a tail can
 * holding the parachutes. Nose toward −Z like the other bombs.
 *
 * Its paint is one drawn sheet wrapped round the case: panel joints, rivets, stencilling,
 * hoisting marks, scuffs and streaks. Everything that stands proud of the skin is modelled.
 */
export const NUKE_SIZE = { length: 3.76, radius: 0.635 };

export interface NukeModel {
  root: THREE.Group;
  /** The cover on the parachute can, gone once the chutes are out. */
  lid: THREE.Object3D;
  dispose(): void;
}

let shared: { skin: THREE.CanvasTexture; bump: THREE.CanvasTexture; rough: THREE.CanvasTexture; case_: THREE.BufferGeometry; fittings: THREE.BufferGeometry; rack: THREE.BufferGeometry; lid: THREE.BufferGeometry; paint: THREE.MeshStandardMaterial; metal: THREE.MeshStandardMaterial } | null = null;

export function buildNuke(rack = false): NukeModel {
  const S = (shared ??= make());
  const root = new THREE.Group();
  const body = new THREE.Mesh(S.case_, S.paint), fit = new THREE.Mesh(S.fittings, S.metal), lid = new THREE.Mesh(S.lid, S.metal);
  root.add(body, fit, lid);
  if (rack) root.add(new THREE.Mesh(S.rack, S.metal));
  for (const m of root.children) m.castShadow = true;
  // Shared by every bomb there is: nothing of this one's own to let go of.
  return { root, lid, dispose: () => {} };
}

/** The case's outline: distance from the nose tip (m) and radius. */
const OUTLINE: [number, number][] = [
  [0, 0], [0.004, 0.16], [0.02, 0.27], [0.055, 0.375], [0.12, 0.475], [0.21, 0.552], [0.32, 0.602], [0.44, 0.628], [0.5, 0.633],
  [0.505, 0.626], [0.52, 0.626], [0.525, 0.635], [1.18, 0.635], [1.185, 0.643], [1.235, 0.643], [1.24, 0.635], [2.02, 0.635], [2.025, 0.643], [2.075, 0.643],
  [2.08, 0.635], [2.42, 0.632], [2.62, 0.612], [2.86, 0.566], [3.1, 0.506], [3.2, 0.484], [3.205, 0.496], [3.25, 0.496], [3.255, 0.482], [3.7, 0.47],
];

function make() {
  const { length: L, radius: R } = NUKE_SIZE;
  const z0 = -L / 2;
  // ── The case: turned on a lathe, with UVs of its own (u round it, v along it).
  const seg = 72;
  const pts = OUTLINE.map(([z, r]) => new THREE.Vector2(r, z));
  const lathe = new THREE.LatheGeometry(pts, seg);
  const pos = lathe.attributes.position, uv = lathe.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, uv.getX(i), pos.getY(i) / L);
  // Lathe turns about +Y; lay it down with the nose at −Z.
  lathe.rotateX(Math.PI / 2).translate(0, 0, z0);

  // ── Fittings, vertex coloured.
  const DRAB = 0x59604a, DARK = 0x23251f, STEEL = 0x8b8e8c, ALU = 0xa9aca8, WHITE = 0xd6d4c8, RED = 0xa8281e, YELLOW = 0xd2a723;
  const along = (g: THREE.BufferGeometry) => g.rotateX(Math.PI / 2);
  const f: THREE.BufferGeometry[] = [];
  /** Put a part on the skin: `a` round from the top, `z` from the nose tip, `r` out from the axis. */
  const on = (g: THREE.BufferGeometry, a: number, z: number, r: number, hex: number) => f.push(paint(g.translate(0, r, 0).rotateZ(-a).translate(0, 0, z0 + z), hex));

  // Nose: the crush plate's edge ring and its ring of bolts, and the capped trailing-fuze plug.
  f.push(paint(new THREE.TorusGeometry(0.29, 0.007, 6, 48).translate(0, 0, z0 + 0.028), DARK));
  f.push(paint(along(new THREE.CylinderGeometry(0.07, 0.085, 0.03, 24)).translate(0, 0, z0 - 0.004), STEEL));
  f.push(paint(along(new THREE.CylinderGeometry(0.035, 0.035, 0.02, 6)).translate(0, 0, z0 - 0.026), DARK));
  for (let k = 0; k < 16; k++) on(along(new THREE.CylinderGeometry(0.009, 0.009, 0.014, 6)), (k / 16) * Math.PI * 2, 0.012, 0.225, STEEL);
  // Joint rings: a bolt every 11¼°, sunk between the flanges.
  for (const z of [0.513, 1.21, 2.05, 3.228]) {
    const r = z > 3 ? 0.497 : z < 1 ? 0.632 : 0.645;
    for (let k = 0; k < 32; k++) on(new THREE.CylinderGeometry(0.0105, 0.0105, 0.012, 6), ((k + 0.5) / 32) * Math.PI * 2, z, r, STEEL);
  }
  // Suspension lugs, 30 in apart: forged saddles, each with its eye and four bolts.
  for (const z of [1.3, 2.06]) {
    on(new THREE.BoxGeometry(0.17, 0.035, 0.25), 0, z, R + 0.012, DARK);
    on(new THREE.TorusGeometry(0.055, 0.02, 8, 20).rotateY(Math.PI / 2), 0, z, R + 0.075, STEEL);
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) on(new THREE.CylinderGeometry(0.014, 0.014, 0.02, 6).translate(sx * 0.063, 0, sz * 0.1), 0, z, R + 0.036, STEEL);
  }
  // Sway-brace pads either side of the lugs.
  for (const s of [-1, 1]) for (const z of [1.3, 2.06]) on(new THREE.CylinderGeometry(0.075, 0.085, 0.02, 20), s * 0.62, z, R + 0.008, DARK);
  // The umbilical: a bayonet connector, its cable and clamps running back in a raceway to the tail.
  on(along(new THREE.CylinderGeometry(0.045, 0.045, 0.02, 20)).rotateX(Math.PI / 2), 0.32, 1.62, R + 0.01, STEEL);
  on(new THREE.CylinderGeometry(0.03, 0.036, 0.075, 16), 0.32, 1.62, R + 0.045, DARK);
  on(new THREE.BoxGeometry(0.085, 0.034, 1.0), 0.32, 2.2, R + 0.006, DRAB);
  for (let k = 0; k < 6; k++) on(new THREE.BoxGeometry(0.12, 0.012, 0.03), 0.32, 1.76 + k * 0.18, R + 0.022, STEEL);
  // Access doors: the arming panel with its window and dial, the tritium reservoir's cover, the battery hatch.
  const door = (a: number, z: number, w: number, d: number, hex: number) => {
    // Bent to the case: a slice of a slightly larger cylinder.
    const span = w / R;
    on(along(new THREE.CylinderGeometry(R + 0.007, R + 0.007, d, 14, 1, true, Math.PI - span / 2, span)), a, z, 0, hex);
    for (const sx of [-1, 1]) for (let k = 0; k < 5; k++) on(new THREE.CylinderGeometry(0.0075, 0.0075, 0.008, 6), a + (sx * (w / 2 - 0.02)) / R, z + (k / 4 - 0.5) * (d - 0.04), R + 0.009, STEEL);
    for (const sz of [-1, 1]) for (let k = 1; k < 4; k++) on(new THREE.CylinderGeometry(0.0075, 0.0075, 0.008, 6), a + ((k / 4 - 0.5) * (w - 0.04)) / R, z + sz * (d / 2 - 0.02), R + 0.009, STEEL);
  };
  door(1.32, 1.6, 0.42, 0.34, 0x646b54);
  on(new THREE.CylinderGeometry(0.062, 0.066, 0.016, 28), 1.24, 1.55, R + 0.014, DARK);
  on(new THREE.CylinderGeometry(0.05, 0.05, 0.004, 28), 1.24, 1.55, R + 0.0235, WHITE);
  on(new THREE.BoxGeometry(0.008, 0.006, 0.042).translate(0, 0, -0.018).rotateY(0.7), 1.24, 1.55, R + 0.027, RED);
  on(new THREE.CylinderGeometry(0.022, 0.024, 0.02, 12), 1.42, 1.5, R + 0.016, RED);
  on(new THREE.CylinderGeometry(0.018, 0.018, 0.026, 6), 1.42, 1.6, R + 0.018, YELLOW);
  on(new THREE.CylinderGeometry(0.03, 0.03, 0.014, 20), 1.42, 1.7, R + 0.013, STEEL);
  door(-1.32, 1.66, 0.5, 0.5, 0x5e6550);
  on(new THREE.BoxGeometry(0.03, 0.02, 0.16), -1.18, 1.66, R + 0.02, STEEL);
  door(2.5, 0.86, 0.34, 0.3, 0x5e6550);
  door(-2.4, 2.28, 0.3, 0.26, 0x646b54);
  // Earth stud and hoisting eyes.
  for (const s of [-1, 1]) for (const z of [0.78, 2.5]) {
    on(new THREE.CylinderGeometry(0.035, 0.04, 0.012, 16), s * Math.PI * 0.5, z, (z > 2.4 ? 0.624 : R) + 0.004, STEEL);
    on(new THREE.TorusGeometry(0.022, 0.006, 6, 14), s * Math.PI * 0.5, z, (z > 2.4 ? 0.624 : R) + 0.02, STEEL);
  }

  // ── Four fins: thick wedges on the diagonals, swept in front and square behind, with end plates and root fairings.
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + (k * Math.PI) / 2;
    const shape = new THREE.Shape();
    shape.moveTo(2.52, 0.6).lineTo(2.98, 0.985).lineTo(3.62, 0.985).lineTo(3.62, 0.44).lineTo(3.0, 0.5).closePath();
    const fin = new THREE.ExtrudeGeometry(shape, { depth: 0.036, bevelEnabled: true, bevelThickness: 0.016, bevelSize: 0.012, bevelSegments: 2, steps: 1 });
    // Drawn in (z, r): stand it up along the radius.
    fin.translate(0, 0, -0.018).applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0), new THREE.Vector3(-1, 0, 0)));
    f.push(paint(fin.rotateZ(-a).translate(0, 0, z0), DRAB));
    // End plate, spoiler wedge on the trailing edge, and two rows of fasteners.
    on(new THREE.BoxGeometry(0.15, 0.022, 0.66), a, 3.3, 0.99, 0x4f5642);
    on(new THREE.BoxGeometry(0.1, 0.4, 0.028), a, 3.63, 0.75, DARK);
    for (const s of [-1, 1]) {
      on(new THREE.BoxGeometry(0.035, 0.05, 0.86).rotateX(-0.13).translate(s * 0.045, 0, 0), a, 3.1, 0.52, 0x4f5642);
      for (let j = 0; j < 7; j++) on(new THREE.SphereGeometry(0.009, 6, 4).translate(s * 0.036, 0, 0), a, 2.96 + j * 0.1, 0.9, STEEL);
      for (let j = 0; j < 8; j++) on(new THREE.SphereGeometry(0.009, 6, 4).translate(s * 0.036, 0, 0), a, 2.84 + j * 0.1, 0.62, STEEL);
    }
  }
  // The parachute can: stiffening hoops, and the attachment ring the risers pull on.
  for (const z of [3.36, 3.48, 3.6]) f.push(paint(new THREE.TorusGeometry(0.478 - (z - 3.255) * 0.027, 0.009, 6, 56).translate(0, 0, z0 + z), 0x4f5642));
  f.push(paint(new THREE.TorusGeometry(0.45, 0.022, 8, 56).translate(0, 0, z0 + 3.7), STEEL));
  f.push(paint(along(new THREE.CylinderGeometry(0.44, 0.44, 0.02, 48)).translate(0, 0, z0 + 3.62), DARK));
  for (let k = 0; k < 8; k++) on(new THREE.BoxGeometry(0.05, 0.06, 0.07), (k / 8) * Math.PI * 2, 3.7, 0.455, ALU);

  // ── The can's cover: a dished lid with a pull handle, red streamers, and shear pins.
  const lid = merge([
    paint(along(new THREE.CylinderGeometry(0.42, 0.45, 0.05, 48)).translate(0, 0, z0 + 3.735), 0x646b54),
    paint(new THREE.TorusGeometry(0.3, 0.012, 6, 40).translate(0, 0, z0 + 3.762), 0x4f5642),
    paint(new THREE.TorusGeometry(0.09, 0.014, 8, 24, Math.PI).rotateX(-Math.PI / 2).translate(0, 0, z0 + 3.765), STEEL),
    ...Array.from({ length: 12 }, (_, k) => paint(along(new THREE.CylinderGeometry(0.012, 0.012, 0.02, 6)).translate(0.38 * Math.cos(k * 0.5236), 0.38 * Math.sin(k * 0.5236), z0 + 3.765), STEEL)),
    ...[-1, 1].map((s) => paint(new THREE.BoxGeometry(0.05, 0.004, 0.36).rotateX(0.5).translate(s * 0.2, -0.3, z0 + 3.88), RED)),
  ]);

  // ── The rack in the bomb bay: two yokes from the roof, with a hook and braces for each lug.
  const r: THREE.BufferGeometry[] = [];
  const mid = 1.68;
  r.push(paint(new THREE.BoxGeometry(0.2, 0.2, 1.7).translate(0, 1.02, z0 + mid), 0x3a3e3c));
  for (const z of [1.3, 2.06]) {
    r.push(paint(new THREE.BoxGeometry(1.36, 0.1, 0.13).translate(0, 1.16, z0 + z), 0x2e3130));
    r.push(paint(new THREE.BoxGeometry(0.09, 0.2, 0.12).translate(0, 0.83, z0 + z), 0x5c605e));
    for (const s of [-1, 1]) {
      const p0 = new THREE.Vector3(s * 0.12, 1.0, z0 + z), p1 = new THREE.Vector3(s * 0.62 * 0.64, 0.64 * Math.cos(0.62) + 0.02, z0 + z);
      const d = p1.clone().sub(p0), g = new THREE.CylinderGeometry(0.026, 0.026, d.length(), 10);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()));
      r.push(paint(g.translate((p0.x + p1.x) / 2, (p0.y + p1.y) / 2, p0.z), 0x8b8e8c));
      r.push(paint(new THREE.CylinderGeometry(0.022, 0.022, 0.42, 8).translate(s * 0.5, 1.28, z0 + z), 0x5c605e));
    }
  }

  const { map, bump, rough } = skin();
  return {
    skin: map, bump, rough,
    case_: lathe, fittings: merge(f), rack: merge(r), lid,
    paint: new THREE.MeshStandardMaterial({ map, bumpMap: bump, bumpScale: 1.4, roughnessMap: rough, roughness: 1, metalness: 0.12, side: THREE.DoubleSide }),
    metal: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.38 }),
  };
}

/** The paint, 4 m round by 3.76 m along: colour, relief and gloss, drawn together so the marks line up. */
function skin(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture; rough: THREE.CanvasTexture } {
  const W = 2048, H = 2048, L = NUKE_SIZE.length;
  const sheet = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    return c.getContext('2d')!;
  };
  const g = sheet(), b = sheet(), q = sheet();
  let seed = 53;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  // Along the case, metres from the nose: canvas y runs the other way.
  const Y = (z: number) => H - (z / L) * H;
  const X = (a: number) => (((a / (Math.PI * 2)) % 1) + 1) % 1 * W;
  g.fillStyle = '#58604a';
  g.fillRect(0, 0, W, H);
  b.fillStyle = q.fillStyle = '#808080';
  b.fillRect(0, 0, W, H);
  q.fillStyle = '#a0a0a0';
  q.fillRect(0, 0, W, H);
  // Uneven coats of paint, brushed round the case.
  for (let i = 0; i < 2600; i++) {
    const x = rnd() * W, y = rnd() * H, w = 60 + rnd() * 340, h = 2 + rnd() * 12;
    g.fillStyle = rnd() < 0.5 ? `rgba(38,42,30,${0.012 + rnd() * 0.035})` : `rgba(140,146,118,${0.01 + rnd() * 0.03})`;
    g.fillRect(x, y, w, h);
    g.fillRect(x - W, y, w, h);
  }
  // The nose section is bare honeycomb under a paler coat, its cells just showing through.
  g.fillStyle = 'rgba(120,122,104,0.55)';
  g.fillRect(0, Y(0.5), W, Y(0) - Y(0.5));
  for (let y = Y(0.5); y < H; y += 13) for (let x = (Math.round(y / 13) % 2) * 9; x < W; x += 18) {
    b.fillStyle = 'rgba(70,70,70,0.4)';
    b.fillRect(x, y, 2, 9);
  }
  const line = (z: number, w = 3) => {
    g.fillStyle = 'rgba(20,22,16,0.75)';
    g.fillRect(0, Y(z) - w / 2, W, w);
    g.fillStyle = 'rgba(180,184,160,0.18)';
    g.fillRect(0, Y(z) + w / 2, W, 1.5);
    b.fillStyle = '#3a3a3a';
    b.fillRect(0, Y(z) - w / 2, W, w);
  };
  for (const z of [0.52, 1.18, 1.24, 2.02, 2.08, 2.64, 3.2, 3.26]) line(z);
  // Seams along the case, and rivets beside every joint.
  for (const [a, z1, z2] of [[Math.PI, 0.52, 1.18], [Math.PI * 0.5, 1.24, 2.02], [Math.PI * 1.5, 1.24, 2.02], [Math.PI, 2.08, 2.64], [0.2, 2.64, 3.2]]) {
    for (const [c, s] of [[g, 'rgba(20,22,16,0.7)'], [b, '#404040']] as const) {
      c.fillStyle = s;
      c.fillRect(X(a) - 1.5, Y(z2), 3, Y(z1) - Y(z2));
    }
  }
  const rivet = (x: number, y: number) => {
    b.fillStyle = '#c8c8c8';
    b.beginPath(); b.arc(x, y, 4, 0, 7); b.fill();
    g.strokeStyle = 'rgba(18,20,14,0.5)';
    g.lineWidth = 1.4;
    g.beginPath(); g.arc(x, y, 4.6, 0, 7); g.stroke();
    if (rnd() < 0.3) {
      g.fillStyle = 'rgba(150,150,144,0.75)';
      g.beginPath(); g.arc(x, y, 2.4, 0, 7); g.fill();
    }
  };
  for (const z of [0.56, 1.14, 1.28, 1.98, 2.12, 2.6, 2.68, 3.16]) for (let k = 0; k < 64; k++) rivet((k + 0.5) * (W / 64), Y(z));

  // ── Stencils. Written so they read upright from the side the bomb is looked at.
  const stencil = (text: string, a: number, z: number, size: number, color = '#d9d6c4', turn = 0, weight = 700) => {
    g.save();
    g.translate(X(a), Y(z));
    g.rotate(turn);
    g.font = `${weight} ${size}px "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = color;
    g.fillText(text, 0, 0);
    // The stencil's bridges.
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = 'rgba(88,96,74,0.8)';
    const w = g.measureText(text).width;
    for (let x = -w / 2 + size * 0.28; x < w / 2; x += size * 0.62) g.fillRect(x, -size / 2, Math.max(1.5, size * 0.045), size);
    g.restore();
  };
  // Both flanks, reading along the case.
  for (const [a, t] of [[Math.PI * 0.5, Math.PI / 2], [Math.PI * 1.5, -Math.PI / 2]] as const) {
    stencil('B53-Y1', a, 0.83, 84, '#dcd9c8', t);
    stencil('MOD 1', a + (t > 0 ? 0.24 : -0.24), 0.83, 40, '#dcd9c8', t);
    stencil('SER 0319  LOT 62-A', a - (t > 0 ? 0.2 : -0.2), 0.83, 24, '#dcd9c8', t);
    stencil('GROSS WT 8850 LB', a + (t > 0 ? 0.36 : -0.36), 1.6, 26, '#dcd9c8', t);
    stencil('U.S. AIR FORCE', a - (t > 0 ? 0.3 : -0.3), 2.36, 34, '#dcd9c8', t);
    stencil('PARACHUTE COMPARTMENT', a, 2.93, 26, '#dcd9c8', t);
    stencil('DO NOT STEP', a + (t > 0 ? 0.32 : -0.32), 2.93, 20, '#c9a634', t);
  }
  stencil('HOIST HERE', 0, 1.08, 26);
  stencil('HOIST HERE', 0, 2.28, 26);
  stencil('NO HANDHOLD', 1.32, 1.9, 22, '#c9a634');
  stencil('ARM   SAFE', 1.32, 1.46, 20);
  stencil('C.G.', 0.95, 1.68, 24);
  stencil('C.G.', -0.95, 1.68, 24);
  // Centre-of-gravity marks: a quartered disc.
  for (const a of [0.8, -0.8]) {
    const x = X(a), y = Y(1.68);
    for (let k = 0; k < 4; k++) {
      g.fillStyle = k % 2 ? '#1b1c17' : '#dcd9c8';
      g.beginPath(); g.moveTo(x, y); g.arc(x, y, 20, (k * Math.PI) / 2, ((k + 1) * Math.PI) / 2); g.fill();
    }
  }
  // The trefoil, in magenta on yellow, on each flank and underneath.
  for (const a of [Math.PI * 0.5 - 0.62, Math.PI * 1.5 + 0.62, Math.PI]) {
    const x = X(a), y = Y(1.68), R = 58;
    g.fillStyle = '#d4ab22';
    g.fillRect(x - 84, y - 84, 168, 168);
    g.strokeStyle = '#231c14';
    g.lineWidth = 5;
    g.strokeRect(x - 80, y - 80, 160, 160);
    g.fillStyle = '#7a1546';
    for (let k = 0; k < 3; k++) {
      const m = -Math.PI / 2 + (k * Math.PI * 2) / 3 + Math.PI / 3;
      g.beginPath(); g.arc(x, y, R, m - Math.PI / 6, m + Math.PI / 6); g.arc(x, y, R * 0.3, m + Math.PI / 6, m - Math.PI / 6, true); g.fill();
    }
    g.beginPath(); g.arc(x, y, R * 0.19, 0, 7); g.fill();
  }
  // Colour bands: a pair round the nose section, a thin one ahead of the chutes.
  g.fillStyle = 'rgba(196,158,36,0.92)';
  g.fillRect(0, Y(0.62), W, 26);
  g.fillStyle = 'rgba(150,34,26,0.9)';
  g.fillRect(0, Y(0.665), W, 12);
  g.fillRect(0, Y(2.72), W, 12);

  // ── Wear: paint rubbed through at the joints and the lugs, scratches, drips of oil and rust, dirt from the bay.
  for (let i = 0; i < 700; i++) {
    const z = [0.52, 1.2, 2.05, 3.23][Math.floor(rnd() * 4)] + (rnd() - 0.5) * 0.05, x = rnd() * W;
    g.fillStyle = `rgba(158,158,150,${0.25 + rnd() * 0.5})`;
    g.fillRect(x, Y(z), 2 + rnd() * 16, 1 + rnd() * 2.6);
    q.fillStyle = 'rgba(70,70,70,0.7)';
    q.fillRect(x, Y(z), 2 + rnd() * 16, 2);
  }
  for (let i = 0; i < 190; i++) {
    const x = rnd() * W, y = rnd() * H, a = (rnd() - 0.5) * 0.7 + (rnd() < 0.6 ? Math.PI / 2 : 0), l = 12 + rnd() * 130;
    for (const [c, s] of [[g, `rgba(150,150,138,${0.12 + rnd() * 0.34})`], [b, 'rgba(84,84,84,0.8)']] as const) {
      c.strokeStyle = s;
      c.lineWidth = 0.7 + rnd() * 1.1;
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); c.stroke();
    }
  }
  for (let i = 0; i < 150; i++) {
    // Down is round the case: streaks run away from the top on both sides.
    const y = Y([0.52, 1.24, 1.3, 2.06, 2.08, 2.64, 3.2][Math.floor(rnd() * 7)]) + (rnd() - 0.5) * 16, side = rnd() < 0.5 ? 1 : -1;
    const x = side > 0 ? rnd() * W * 0.3 : W - rnd() * W * 0.3, l = side * (60 + rnd() * 260);
    const gr = g.createLinearGradient(x, 0, x + l, 0), rust = rnd() < 0.35;
    gr.addColorStop(0, rust ? 'rgba(96,52,24,0.4)' : 'rgba(18,17,12,0.36)');
    gr.addColorStop(1, 'rgba(18,17,12,0)');
    g.fillStyle = gr;
    g.fillRect(Math.min(x, x + l), y, Math.abs(l), 1.5 + rnd() * 5);
  }
  for (let i = 0; i < 9000; i++) {
    const x = rnd() * W, y = rnd() * H, v = rnd() < 0.5 ? 30 : 170;
    g.fillStyle = `rgba(${v},${v},${v - 12},0.07)`;
    g.fillRect(x, y, 1 + rnd() * 3, 1 + rnd() * 3);
    q.fillStyle = `rgba(${v},${v},${v},0.16)`;
    q.fillRect(x, y, 2 + rnd() * 7, 2 + rnd() * 4);
  }
  // Grime darkens the belly.
  const belly = g.createLinearGradient(0, 0, W, 0);
  belly.addColorStop(0.25, 'rgba(20,19,14,0)');
  belly.addColorStop(0.5, 'rgba(20,19,14,0.34)');
  belly.addColorStop(0.75, 'rgba(20,19,14,0)');
  g.fillStyle = belly;
  g.fillRect(0, 0, W, H);

  const tex = (c: CanvasRenderingContext2D, color = false) => {
    const t = new THREE.CanvasTexture(c.canvas);
    t.wrapS = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (color) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: tex(g, true), bump: tex(b), rough: tex(q) };
}

/**
 * The B53's main parachute: a 14.6 m ribbon canopy. Rings of ribbon with daylight between them,
 * 24 gores in bone white and signal orange, a vent at the crown, and a line from every seam to
 * the ring on the bomb's tail. `open` (0–1) fills it, from a streaming bundle to the full bell;
 * the skirt breathes and the ribbons flutter in the shader.
 *
 * The root is the ring on the bomb: the canopy stands up +Y from it.
 */
export class NukeChute {
  readonly root = new THREE.Group();
  private uniforms = { uOpen: { value: 0 }, uTime: { value: 0 } };
  private mats: THREE.Material[] = [];

  constructor() {
    const gores = 24, rings = 15, per = 4, cols = gores * per;
    const R = 7.3;
    const pos: number[] = [], info: number[] = [], col: number[] = [], idx: number[] = [];
    const white = new THREE.Color(0xe4dfd0), orange = new THREE.Color(0xe06a1c), grey = new THREE.Color(0xb9b3a2), c = new THREE.Color();
    // Each ring is a ribbon of its own, so there is sky between it and the next.
    for (let i = 0; i < rings; i++) {
      const s0 = 0.1 + (0.9 * i) / rings, s1 = s0 + (0.9 / rings) * 0.8;
      const base = pos.length / 3;
      for (const s of [s0, s1]) for (let k = 0; k <= cols; k++) {
        const u = k / cols, gore = Math.floor((k % cols) / per);
        pos.push(u, s, 0);
        // Between seams the cloth billows out: 0 at a seam, 1 in the middle of a gore.
        info.push(s, Math.sin((((k % per) / per) * Math.PI)), (i * 0.37) % 1);
        c.copy(gore % 4 === 0 ? orange : gore % 2 ? white : grey);
        if (i > rings - 3) c.lerp(orange, 0.55);
        col.push(c.r, c.g, c.b);
      }
      for (let k = 0; k < cols; k++) {
        const a = base + k, b = base + cols + 1 + k;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0), 3));
    geo.setIndex(idx);

    // Where a point of the canopy is: s runs crown (0) to skirt (1), u round it.
    const SHAPE = /* glsl */ `
      uniform float uOpen;
      uniform float uTime;
      vec3 chutePoint(float u, float s, float puff) {
        float a = u * 6.2831853;
        float open = uOpen;
        float breathe = 1.0 + 0.045 * sin(uTime * 2.6) * open + 0.02 * sin(uTime * 7.0 + a * 3.0) * s;
        // Streaming: a long thin bundle. Full: a bell a little deeper than it is wide.
        float r = ${R.toFixed(2)} * mix(0.07 + 0.05 * s, sin(min(s * 1.62, 1.5708)) * (1.0 - 0.05 * s), pow(open, 0.8)) * breathe;
        r *= 1.0 + puff * 0.07 * open * s;
        float up = 15.5 + ${R.toFixed(2)} * mix(1.5 * (1.0 - s), 0.78 * cos(min(s * 1.62, 1.5708)), open);
        up += 0.12 * sin(uTime * 11.0 + a * 5.0 + s * 9.0) * (1.0 - 0.6 * open) * s;
        return vec3(cos(a) * r, up, sin(a) * r);
      }`;
    const cloth = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    cloth.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.uniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>\nattribute vec3 aInfo;\n${SHAPE}`)
        .replace('#include <beginnormal_vertex>', `
          vec3 cp = chutePoint(position.x, position.y, aInfo.y);
          vec3 cu = chutePoint(position.x + 0.004, position.y, aInfo.y), cs = chutePoint(position.x, position.y + 0.01, aInfo.y);
          vec3 objectNormal = normalize(cross(cu - cp, cs - cp) + 1e-5);`)
        .replace('#include <begin_vertex>', 'vec3 transformed = cp;');
      // Sunlight comes through nylon.
      sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.12;');
    };
    const canopy = new THREE.Mesh(geo, cloth);
    canopy.frustumCulled = false;
    canopy.castShadow = true;
    this.root.add(canopy);

    // A line down every seam to the ring, and the seams' own tapes over the canopy.
    const lp: number[] = [];
    for (let g = 0; g < gores; g++) {
      const u = g / gores;
      lp.push(u, 1, 0, u, 1, 1);
      for (let k = 0; k < 10; k++) lp.push(u, 0.1 + k * 0.09, 0, u, 0.1 + (k + 1) * 0.09, 0);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    const lm = new THREE.LineBasicMaterial({ color: 0xcfcab8 });
    lm.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.uniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>\n${SHAPE}`)
        .replace('#include <begin_vertex>', `
          vec3 transformed = chutePoint(position.x, min(position.y, 1.0), 0.0);
          // The foot of a line: on the ring, on its own side of it.
          if (position.z > 0.5) { float a = position.x * 6.2831853; transformed = vec3(cos(a) * 0.45, 0.0, sin(a) * 0.45); }`);
    };
    const lines = new THREE.LineSegments(lg, lm);
    lines.frustumCulled = false;
    this.root.add(lines);
    this.mats.push(cloth, lm);
  }

  update(open: number, time: number): void {
    this.uniforms.uOpen.value = open;
    this.uniforms.uTime.value = time;
    this.root.visible = open > 0.01;
  }

  dispose(): void {
    for (const o of this.root.children) (o as THREE.Mesh).geometry.dispose();
    for (const m of this.mats) m.dispose();
  }
}
