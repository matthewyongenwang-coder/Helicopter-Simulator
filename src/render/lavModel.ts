import * as THREE from 'three';
import type { GroundData } from '../data/vehicles';
import { boxUV } from './heliDetail';
import type { CrewGeo } from './vehicleInteriors';
import { Kit, plateGeo } from './vehicleModels';

/** What a ground vehicle's body is built with: its groups, its paints and a few parts they all share. */
export interface BodyKit {
  d: GroundData;
  kit: Kit;
  exterior: THREE.Group;
  shell: THREE.Group;
  turret: THREE.Group;
  gun: THREE.Group;
  cockpit: THREE.Group;
  body: THREE.Material;
  bodyDark: THREE.Material;
  mud: THREE.Material;
  dark: THREE.Material;
  steel: THREE.Material;
  bare: THREE.Material;
  rubber: THREE.Material;
  cloth: THREE.Material;
  glass: THREE.Material;
  optic: THREE.Material;
  lamp: THREE.Material;
  amber: THREE.Material;
  soot: THREE.Material;
  smokeLaunchers: (parent: THREE.Object3D, x: number, y: number, z: number, side: number, n?: number) => void;
  periscope: (parent: THREE.Object3D, x: number, y: number, z: number, ry?: number) => void;
  antenna: (parent: THREE.Object3D, x: number, y: number, z: number, h: number) => void;
}

/** One cross-section of a welded hull: where along it, and its right side from the top down as [x, y]. */
type Rib = [z: number, ...side: [number, number][]];

/** A hull welded from flat plates between ribs, the left side mirrored from the right, closed at both ends. */
export function plated(ribs: Rib[]): THREE.BufferGeometry {
  const rings = ribs.map(([z, ...side]) => [
    ...side.map(([x, y]) => new THREE.Vector3(x, y, z)),
    ...[...side].reverse().map(([x, y]) => new THREE.Vector3(-x, y, z)),
  ]);
  const pos: number[] = [], n = rings[0].length;
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < n; k++) {
    const a = rings[i][k], b = rings[i][(k + 1) % n], c = rings[i + 1][k], d = rings[i + 1][(k + 1) % n];
    tri(a, c, b);
    tri(b, c, d);
  }
  const first = rings[0], last = rings[rings.length - 1];
  for (let k = 1; k + 1 < n; k++) {
    tri(first[0], first[k], first[k + 1]);
    tri(last[0], last[k + 1], last[k]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return boxUV(g);
}

/**
 * The LAV-25: a boat with eight wheels. A long shallow bow over the front axles, sides that
 * lean in from the sponsons, a swim vane folded on the nose, and two shrouded propellers with
 * rudders under the rear doors. A small two-man turret sits a little behind the middle.
 */
export function lavBody(b: BodyKit): { crew: CrewGeo; muzzleZ: number; screws: THREE.Object3D[] } {
  const { d, kit, shell, turret, gun, cockpit, body, bodyDark, dark, steel, bare, rubber, cloth, optic, lamp, amber, soot, glass } = b;
  const L = d.body.length, W = d.body.width, run = d.running, t = d.turret;
  const zf = -L / 2, zr = L / 2, hw = W / 2, yd = t.y - 0.03;
  /** Where the roof begins behind the bow, the sponsons' floor and their widest line. */
  const zd = zf + 2.0, ys = run.y + 0.66, yw = ys + 0.16;

  // The upper hull: bow, roof and leaning sides; and the tub between the wheels, cut up at both ends to ride up a bank.
  const at = (z: number, y: number, top: number, wide: number): Rib => [z, [top, y], [wide, yw], [wide - 0.02, ys]];
  kit.geo(shell, body, plated([
    [zf, [0.92, yw + 0.02], [1.0, yw - 0.04], [0.95, ys - 0.04]],
    at(zf + 0.85, yw + 0.24, 0.92, hw - 0.06),
    at(zd, yd, 0.9, hw),
    at(zr - 0.12, yd, 0.9, hw),
    [zr, [0.88, yd - 0.1], [hw - 0.03, yw], [hw - 0.05, ys]],
  ]));
  const tub = 0.8;
  kit.geo(shell, bodyDark, plated([
    [zf + 0.06, [tub, ys + 0.02], [tub, ys - 0.1]],
    [zf + 0.8, [tub, ys + 0.02], [tub - 0.12, run.y + 0.16]],
    [zr - 0.55, [tub, ys + 0.02], [tub - 0.12, run.y + 0.16]],
    [zr - 0.03, [tub, ys + 0.02], [tub, run.y + 0.42]],
  ]));
  // Half shafts and trailing arms out to the wheels.
  for (const z of run.z) for (const sx of [-1, 1]) {
    kit.cyl(shell, dark, 0.05, 0.05, 0.36, sx * 0.86, run.y, z, 'x', 8);
    kit.rod(shell, steel, 0.05, [sx * 0.74, run.y + 0.32, z + 0.3], [sx * 0.86, run.y + 0.02, z]);
    kit.cyl(shell, bare, 0.045, 0.045, 0.42, sx * 0.82, run.y + 0.32, z - 0.05, 'y', 8, 0.15);
  }
  // Mudguards along the sponsons, with rubber flaps behind the last wheel.
  for (const sx of [-1, 1]) {
    kit.box(shell, bodyDark, 0.05, 0.05, L * 0.86, sx * (hw - 0.02), ys - 0.01, 0.1);
    kit.box(shell, rubber, 0.42, 0.34, 0.03, sx * (hw - 0.24), ys - 0.17, zr - 0.12, 0.08);
  }

  // The bow: swim vane folded back on its rods, headlights in guards, tow eyes, winch fairlead.
  const bow = -Math.atan2(yw + 0.24 - (yw + 0.02), 0.85);
  kit.box(shell, bodyDark, 1.72, 0.04, 0.66, 0, yw + 0.19, zf + 0.5, bow);
  for (const x of [-0.7, -0.23, 0.23, 0.7]) kit.box(shell, body, 0.05, 0.035, 0.62, x, yw + 0.225, zf + 0.5, bow);
  for (const sx of [-1, 1]) {
    kit.rod(shell, steel, 0.018, [sx * 0.6, yw + 0.1, zf + 0.12], [sx * 0.6, yw + 0.36, zf + 0.95]);
    const hx = sx * 0.98, hy = yw + 0.2, hz = zf + 0.42;
    kit.box(shell, bodyDark, 0.3, 0.2, 0.2, hx, hy, hz);
    for (const o of [-0.07, 0.07]) {
      kit.cyl(shell, steel, 0.062, 0.062, 0.05, hx + o, hy + 0.01, hz - 0.11, 'z', 14);
      kit.cyl(shell, o * sx > 0 ? amber : lamp, 0.05, 0.05, 0.02, hx + o, hy + 0.01, hz - 0.14, 'z', 14);
    }
    kit.rod(shell, steel, 0.014, [hx - 0.17, hy - 0.08, hz - 0.12], [hx - 0.17, hy + 0.2, hz - 0.08]);
    kit.rod(shell, steel, 0.014, [hx + 0.17, hy - 0.08, hz - 0.12], [hx + 0.17, hy + 0.2, hz - 0.08]);
    kit.rod(shell, steel, 0.014, [hx - 0.17, hy + 0.2, hz - 0.08], [hx + 0.17, hy + 0.2, hz - 0.08]);
    kit.geo(shell, steel, new THREE.TorusGeometry(0.075, 0.024, 6, 12), sx * 0.62, ys - 0.02, zf + 0.0, 0, Math.PI / 2);
    kit.geo(shell, steel, new THREE.TorusGeometry(0.075, 0.024, 6, 12), sx * 0.95, ys + 0.06, zr + 0.03, 0, Math.PI / 2);
  }
  kit.box(shell, dark, 0.34, 0.12, 0.08, 0, ys, zf - 0.02);

  // The glacis: the driver's hatch on the left with its three blocks, the engine deck's grilles on the right.
  const slope = -Math.atan2(yd - yw - 0.24, zd - zf - 0.85), gz = (zf + 0.85 + zd) / 2, gy = (yd + yw + 0.24) / 2;
  kit.box(shell, bodyDark, 0.78, 0.03, 0.84, 0.44, gy + 0.02, gz + 0.02, slope);
  for (let k = 0; k < 9; k++) kit.box(shell, dark, 0.7, 0.03, 0.05, 0.44, gy + 0.045 + (k - 4) * -0.088 * Math.sin(slope), gz + 0.02 + (k - 4) * 0.088 * Math.cos(slope), slope - 0.5);
  kit.cyl(shell, body, 0.33, 0.35, 0.09, -0.44, yd + 0.02, zd + 0.02, 'y', 18, 0.12);
  kit.cyl(shell, bodyDark, 0.24, 0.27, 0.04, -0.44, yd + 0.08, zd + 0.02, 'y', 18, 0.12);
  for (const a of [-0.6, 0, 0.6]) b.periscope(shell, -0.44 + Math.sin(a) * 0.37, yd + 0.04, zd + 0.02 - Math.cos(a) * 0.37, a);

  // Sides: the exhaust under its perforated shield on the right, vision ports, tools, jerrycans and a step.
  const lean = Math.atan2(hw - 0.9, yd - yw), onSide = (y: number) => hw - (y - yw) * Math.tan(lean);
  for (const sx of [-1, 1]) {
    const y = (yd + yw) / 2 + 0.03, x = sx * (onSide(y) + 0.01);
    for (const z of [zr - 0.75, zr - 1.45]) {
      kit.box(shell, bodyDark, 0.05, 0.22, 0.34, x, y, z, 0, 0, sx * lean);
      kit.box(shell, optic, 0.03, 0.07, 0.2, x + sx * 0.025, y + 0.03, z, 0, 0, sx * lean);
    }
    // Weld seams and lifting eyes along the plates.
    for (const z of [zd + 0.05, 0.05, zr - 1.9]) kit.box(shell, body, 0.02, 0.6, 0.03, x, y - 0.03, z, 0, 0, sx * lean);
    for (const z of [zd + 0.25, zr - 0.3]) kit.geo(shell, steel, new THREE.TorusGeometry(0.06, 0.018, 6, 10), sx * 0.84, yd + 0.04, z, 0, Math.PI / 2);
    kit.box(shell, steel, 0.24, 0.03, 0.34, sx * (hw - 0.02), ys - 0.24, -0.18);
    for (const o of [-0.15, 0.15]) kit.rod(shell, steel, 0.014, [sx * (hw - 0.04), ys, -0.18 + o], [sx * (hw - 0.04), ys - 0.24, -0.18 + o]);
  }
  {
    const y = (yd + yw) / 2 + 0.08, x = onSide(y) + 0.07;
    kit.cyl(shell, soot, 0.075, 0.075, 1.0, x, y, zd + 0.7, 'z', 14);
    kit.box(shell, dark, 0.05, 0.2, 0.86, x + 0.07, y, zd + 0.66, 0, 0, lean);
    for (let k = 0; k < 7; k++) kit.box(shell, steel, 0.02, 0.16, 0.03, x + 0.1, y, zd + 0.32 + k * 0.115, 0, 0, lean);
    kit.cyl(shell, soot, 0.07, 0.07, 0.26, x + 0.06, y + 0.05, zd + 1.28, 'x', 12);
    // Shovel and axe strapped to the left side.
    const lx = -onSide(y) - 0.04;
    kit.rod(shell, cloth, 0.018, [lx, y - 0.05, zd + 0.3], [lx, y - 0.02, zd + 1.35]);
    kit.box(shell, steel, 0.02, 0.17, 0.26, lx, y - 0.02, zd + 1.46, 0, 0, -lean);
    kit.rod(shell, cloth, 0.018, [lx - 0.01, y + 0.1, zd + 0.4], [lx - 0.01, y + 0.11, zd + 1.15]);
    kit.box(shell, steel, 0.03, 0.18, 0.09, lx - 0.01, y + 0.09, zd + 0.42, 0, 0, -lean);
  }

  // The back: two doors that open outward, each with a block, the jerrycans, and the drive that makes it a boat.
  const dy = (yd + ys) / 2 - 0.05, dh = yd - ys - 0.1;
  for (const sx of [-1, 1]) {
    kit.box(shell, body, 0.62, dh, 0.07, sx * 0.33, dy, zr + 0.02);
    kit.box(shell, bodyDark, 0.5, dh - 0.16, 0.03, sx * 0.33, dy, zr + 0.06);
    kit.box(shell, optic, 0.2, 0.07, 0.02, sx * 0.33, dy + dh * 0.28, zr + 0.08);
    kit.rod(shell, steel, 0.016, [sx * 0.09, dy - 0.12, zr + 0.1], [sx * 0.09, dy + 0.12, zr + 0.1]);
    for (const y of [-0.28, 0.28]) kit.cyl(shell, steel, 0.025, 0.025, 0.1, sx * 0.66, dy + y * dh, zr + 0.05, 'y', 8);
    kit.box(shell, cloth, 0.2, 0.42, 0.16, sx * 0.9, dy + 0.02, zr + 0.09);
    kit.box(shell, steel, 0.24, 0.04, 0.2, sx * 0.9, dy - 0.2, zr + 0.09);
    kit.box(shell, steel, 0.24, 0.03, 0.19, sx * 0.9, dy + 0.08, zr + 0.09);
    kit.box(shell, dark, 0.1, 0.1, 0.05, sx * (hw - 0.12), yw + 0.02, zr + 0.02);
  }
  const screws: THREE.Object3D[] = [];
  for (const sx of [-1, 1]) {
    const x = sx * 0.62, y = run.y + 0.32, z = zr + 0.06;
    kit.cyl(shell, dark, 0.045, 0.06, 0.4, x, y, z - 0.2, 'z', 10);
    kit.geo(shell, bodyDark, new THREE.CylinderGeometry(0.235, 0.215, 0.18, 24, 1, true).rotateX(Math.PI / 2), x, y, z + 0.04);
    kit.geo(shell, bodyDark, new THREE.CylinderGeometry(0.2, 0.2, 0.18, 24, 1, true).rotateX(Math.PI / 2).scale(-1, 1, 1), x, y, z + 0.04);
    kit.geo(shell, steel, new THREE.TorusGeometry(0.22, 0.02, 6, 24), x, y, z + 0.13);
    kit.geo(shell, steel, new THREE.TorusGeometry(0.22, 0.02, 6, 24), x, y, z - 0.05);
    for (const o of [-0.09, 0.09]) kit.box(shell, body, 0.02, 0.4, 0.17, x + o, y, z + 0.24);
    kit.rod(shell, steel, 0.018, [x, ys, zr - 0.05], [x, y + 0.2, z + 0.03]);
    const screw = new THREE.Group();
    screw.position.set(x, y, z + 0.03);
    kit.cyl(screw, bare, 0.035, 0.045, 0.12, 0, 0, 0, 'z', 10);
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2;
      kit.box(screw, bare, 0.075, 0.15, 0.014, -Math.sin(a) * 0.105, Math.cos(a) * 0.105, 0, 0, 0.55, a);
    }
    shell.add(screw);
    screws.push(screw);
  }

  // The roof behind the turret: the squad's two hatches, a rack of packs, antennas.
  const tw = 1.44, tl = 1.72, th = 0.6, tf = -0.92, tr = tf + tl;
  const zh = (t.z + tr + zr) / 2 + 0.03;
  for (const sx of [-1, 1]) {
    kit.box(shell, bodyDark, 0.62, 0.05, zr - t.z - tr - 0.35, sx * 0.36, yd + 0.03, zh);
    kit.rod(shell, steel, 0.014, [sx * 0.2, yd + 0.09, zh + 0.2], [sx * 0.5, yd + 0.09, zh + 0.2]);
    for (const o of [-0.22, 0.22]) kit.cyl(shell, steel, 0.024, 0.024, 0.12, sx * 0.68, yd + 0.05, zh + o, 'z', 8);
  }
  for (const [x, w, k] of [[-0.6, 0.42, 0], [-0.1, 0.5, 1], [0.48, 0.55, 0]] as const) {
    if (k) kit.cyl(shell, cloth, 0.15, 0.15, w, x, yd + 0.18, zr - 0.3, 'x', 12);
    else kit.box(shell, cloth, w, 0.26, 0.32, x, yd + 0.17, zr - 0.3, 0, 0.06);
  }
  b.antenna(shell, -0.8, yd, zr - 0.6, 2.6);
  b.antenna(shell, 0.8, yd, zd + 0.7, 2.0);

  // The turret: wedge-fronted, two hatches side by side, the gunner's sight, a bustle rack.
  const outline: [number, number][] = [[-0.36, tf], [0.36, tf], [0.68, tf + 0.55], [0.72, tr - 0.35], [0.56, tr], [-0.56, tr], [-0.72, tr - 0.35], [-0.68, tf + 0.55]];
  kit.geo(turret, body, plateGeo(outline, th));
  kit.cyl(turret, dark, 0.64, 0.67, 0.1, 0, -0.03, 0, 'y', 28);
  const cupX = 0.31, cupZ = 0.2;
  for (const [x, z, r] of [[cupX, cupZ, 0.32], [-0.34, 0.12, 0.29]] as const) {
    kit.cyl(turret, body, r, r + 0.02, 0.18, x, th - 0.2 + 0.09, z, 'y', 18);
    kit.cyl(turret, bodyDark, r - 0.05, r - 0.03, 0.05, x, th - 0.2 + 0.205, z, 'y', 18);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      b.periscope(turret, x + Math.sin(a) * (r - 0.01), th - 0.1, z - Math.cos(a) * (r - 0.01), a);
    }
  }
  const roof = th / 2 + 0.02;
  kit.box(turret, body, 0.34, 0.26, 0.4, -0.36, roof + 0.13, tf + 0.62);
  kit.box(turret, optic, 0.24, 0.14, 0.02, -0.36, roof + 0.15, tf + 0.41);
  kit.box(turret, dark, 0.12, 0.12, 0.3, 0.3, roof + 0.1, tf + 0.6);
  for (const sx of [-1, 1]) b.smokeLaunchers(turret, sx * 0.72, roof - 0.22, tf + 0.62, sx, 4);
  for (const sx of [-1, 1]) for (const y of [-0.1, 0.2]) kit.rod(turret, steel, 0.018, [sx * 0.56, y, tr - 0.05], [sx * 0.52, y, tr + 0.4]);
  for (const y of [-0.1, 0.2]) kit.rod(turret, steel, 0.018, [-0.52, y, tr + 0.4], [0.52, y, tr + 0.4]);
  for (const x of [-0.52, -0.17, 0.17, 0.52]) kit.rod(turret, steel, 0.014, [x, -0.1, tr + 0.4], [x, 0.2, tr + 0.4]);
  kit.box(turret, cloth, 0.46, 0.28, 0.32, -0.25, 0.06, tr + 0.2, 0, 0.05);
  kit.cyl(turret, cloth, 0.14, 0.14, 0.42, 0.27, 0.05, tr + 0.2, 'x', 12);
  b.antenna(turret, -0.5, roof - 0.05, tr - 0.12, 1.8);

  // The 25 mm: mantlet, a recoil sleeve, the ribbed barrel and its brake; the coaxial gun beside it.
  const muzzleZ = -t.barrel;
  kit.box(gun, body, 0.46, 0.4, 0.42, 0, -0.06, tf + 0.02);
  kit.cyl(gun, dark, 0.085, 0.1, 0.45, 0, 0, tf - 0.36, 'z', 16);
  kit.cyl(gun, steel, 0.042, 0.052, -muzzleZ + tf - 0.3, 0, 0, (muzzleZ + tf - 0.3) / 2, 'z', 14);
  for (let k = 0; k < 6; k++) kit.cyl(gun, steel, 0.058, 0.058, 0.03, 0, 0, tf - 0.7 - k * 0.11, 'z', 14);
  kit.cyl(gun, steel, 0.066, 0.066, 0.24, 0, 0, muzzleZ + 0.12, 'z', 12);
  for (const z of [0.07, 0.15]) kit.box(gun, soot, 0.15, 0.03, 0.045, 0, 0, muzzleZ + z);
  kit.cyl(gun, soot, 0.035, 0.035, 0.012, 0, 0, muzzleZ - 0.004, 'z', 12);
  kit.cyl(gun, steel, 0.022, 0.022, 0.5, 0.18, -0.02, tf - 0.4, 'z', 10);

  // From the commander's seat the hull is hidden, as its roof would cover the basket: the deck and bow the blocks look out on.
  {
    const hole = new THREE.Path();
    hole.absarc(0, -t.z, 0.72, 0, Math.PI * 2, false);
    const deck = new THREE.Shape([[-0.9, -zd], [0.9, -zd], [0.9, -zr + 0.12], [-0.9, -zr + 0.12]].map(([x, z]) => new THREE.Vector2(x, z)));
    deck.holes.push(hole);
    kit.geo(cockpit, body, new THREE.ShapeGeometry(deck, 24).rotateX(-Math.PI / 2), 0, yd, 0);
    kit.geo(cockpit, body, plated([
      [zf, [0.92, yw + 0.02], [1.0, yw - 0.04], [0.95, ys - 0.04]],
      at(zf + 0.85, yw + 0.24, 0.92, hw - 0.06),
      at(zd, yd, 0.9, hw),
    ]));
    for (const sx of [-1, 1]) kit.geo(cockpit, body, new THREE.PlaneGeometry(Math.hypot(hw - 0.9, yd - yw), zr - zd).rotateX(-Math.PI / 2), sx * (hw + 0.9) / 2, (yd + yw) / 2, (zd + zr) / 2, 0, 0, -sx * (Math.PI / 2 - lean));
  }
  void glass;
  return {
    crew: { cls: d.class, eye: new THREE.Vector3(cupX, roof + 0.14, cupZ), outline: outline.map(([x, z]) => [x, z]), th: roof, floorY: -0.95, ringR: 0.62, gunY: t.gunY, skin: body },
    muzzleZ, screws,
  };
}
