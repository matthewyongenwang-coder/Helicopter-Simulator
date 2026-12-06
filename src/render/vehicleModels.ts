import * as THREE from 'three';
import type { Station } from '../data/aircraftVisual';
import { isGround, isJet, type GroundData, type JetData, type VehicleSpec } from '../data/vehicles';
import { buildHeliModel, loft, type HeliModel } from './heliModel';
import { missileGeometry } from './ordnance';

/**
 * Models for the jets and ground vehicles, built from primitives. They return
 * the helicopter model's shape (so shared code can pose, scorch and light any
 * vehicle) with the rotor parts empty, plus their own moving parts.
 */
export interface VehicleModel extends HeliModel {
  kind: 'heli' | 'jet' | 'ground';
  /** Ground: turret (rotation.y), gun cradle (rotation.x), road wheels, and the muzzle point. */
  turret?: THREE.Group;
  gun?: THREE.Group;
  wheels?: { obj: THREE.Object3D; x: number; z: number; y: number; steers: boolean }[];
  /** Jets: gear legs (scaled by travel), afterburner flames, elevons and rudders. */
  gear?: THREE.Group;
  flames?: THREE.Mesh[];
  elevons?: THREE.Object3D[];
  rudders?: THREE.Object3D[];
  /** Bombs under the wings, in release order. */
  bombs?: THREE.Object3D[];
}

const std = (color: number, roughness = 0.62, metalness = 0.15) => new THREE.MeshStandardMaterial({ color, roughness, metalness });

/** An empty rotor set, so the shared animation code has something to touch. */
function noRotor() {
  const hidden = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const g = new THREE.PlaneGeometry(0.01, 0.01);
  return {
    rotor: new THREE.Group(), blades: new THREE.Object3D(), rotorBlur: new THREE.Mesh(g, hidden),
    tailRotor: new THREE.Group(), tailBlades: new THREE.Object3D(), tailBlur: new THREE.Mesh(g, hidden.clone()),
    bladeTilts: [] as THREE.Group[], droop: 0,
  };
}

function lights(parent: THREE.Object3D, wing: number, y: number, z: number) {
  const navLights = [0xff2a1a, 0x1aff4a, 0xffffff].map((c) => new THREE.MeshBasicMaterial({ color: c }));
  const bulb = new THREE.SphereGeometry(0.08, 8, 6);
  const at: [number, number, number][] = [[-wing, y, z], [wing, y, z], [0, y + 0.4, z + 3]];
  at.forEach((p, i) => {
    const m = new THREE.Mesh(bulb, navLights[i]);
    m.position.set(...p);
    parent.add(m);
  });
  const beacon = new THREE.MeshBasicMaterial({ color: 0xff2010 });
  const b = new THREE.Mesh(bulb, beacon);
  b.position.set(0, y + 0.6, 0);
  parent.add(b);
  const landingLight = new THREE.SpotLight(0xfff2d8, 0, 260, 0.5, 0.55, 1.2);
  return { navLights, beacon, landingLight };
}

/** A flat planform (outline in x/z, body axes) given thickness, as a mesh. */
function plate(outline: [number, number][], thick: number, mat: THREE.Material): THREE.Mesh {
  const s = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, z)));
  const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: true, bevelThickness: thick * 0.4, bevelSize: thick * 0.6, bevelSegments: 1, steps: 1 });
  // Shape is in x/y: lay it flat (y → z) and centre the thickness.
  g.rotateX(Math.PI / 2).translate(0, thick / 2, 0);
  g.computeVertexNormals();
  return new THREE.Mesh(g, mat);
}

function finish(root: THREE.Group): THREE.MeshStandardMaterial[] {
  const mats = new Set<THREE.MeshStandardMaterial>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.castShadow = true;
    m.receiveShadow = true;
    const mat = m.material as THREE.Material;
    if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial && !(mat as THREE.MeshStandardMaterial).transparent) mats.add(mat as THREE.MeshStandardMaterial);
  });
  return [...mats];
}

// ---- Jets ------------------------------------------------------------------------------

const JET_LOOK: Record<string, { paint: number; accent: number; twin: boolean; cant: number; nozzles: number; chin: boolean }> = {
  f16: { paint: 0x8d949b, accent: 0x737a82, twin: false, cant: 0, nozzles: 1, chin: true },
  f22: { paint: 0x7f878f, accent: 0x6c747c, twin: true, cant: 0.45, nozzles: 2, chin: false },
  f35: { paint: 0x6f767c, accent: 0x5e656b, twin: true, cant: 0.4, nozzles: 1, chin: false },
};

export function buildJetModel(d: JetData): VehicleModel {
  const look = JET_LOOK[d.id] ?? JET_LOOK.f16;
  const L = d.body.length, span = d.wing.span;
  const root = new THREE.Group(), exterior = new THREE.Group(), shell = new THREE.Group(), cockpit = new THREE.Group();
  root.add(exterior, cockpit);
  exterior.add(shell);
  const paint = new THREE.Color(look.paint), accent = new THREE.Color(look.accent);
  const skin = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.25 });
  const flat = std(look.paint, 0.5, 0.25);
  const dark = std(0x2a2d31, 0.6, 0.4);
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x3a3218, roughness: 0.05, metalness: 0.6, transparent: true, opacity: 0.75, clearcoat: 1 });

  // Fuselage: a slim nose swelling to the intakes and the engine bay, ending at the nozzles.
  const z0 = -L * 0.5, w = look.twin ? 0.95 : 0.7;
  const st: Station[] = [
    [z0 + 0.4, 0.12, 0.12, 0.05, 2],
    [z0 + 1.6, 0.36, 0.38, 0.05, 2.2],
    [z0 + 3.2, 0.55, 0.62, 0.15, 2.4],
    [z0 + 5.0, w, 0.72, 0.1, 3],
    [z0 + L * 0.55, w * 1.15, 0.7, 0.05, 3.6],
    [z0 + L * 0.8, w * 1.05, 0.62, 0.05, 3.2],
    [z0 + L - 0.6, w * (look.nozzles > 1 ? 0.95 : 0.62), 0.55, 0.05, 2.6],
  ];
  const body = new THREE.Mesh(loft(st, paint, accent, [z0 + L * 0.45, z0 + L * 0.6], 24), skin);
  shell.add(body);
  // Canopy.
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), glass);
  canopy.scale.set(0.46, 0.55, 1.5);
  canopy.position.set(0, 0.62, z0 + 3.4);
  shell.add(canopy);
  // Intakes: under the chin (F-16) or on the cheeks.
  if (look.chin) {
    const intake = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.7, 2.6), flat);
    intake.position.set(0, -0.62, z0 + 5.4);
    shell.add(intake);
    const lip = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.6, 0.06), dark);
    lip.position.set(0, -0.62, z0 + 4.08);
    shell.add(lip);
  } else {
    for (const sx of [-1, 1]) {
      const intake = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.8, 3.2), flat);
      intake.position.set(sx * (w + 0.18), -0.05, z0 + 6.0);
      intake.rotation.z = sx * 0.12;
      shell.add(intake);
      const lip = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.7, 0.06), dark);
      lip.position.set(sx * (w + 0.18), -0.05, z0 + 4.4);
      shell.add(lip);
    }
  }
  // Wings: a cropped delta.
  const root_c = L * 0.42, tip_c = L * 0.1, le = z0 + L * 0.38;
  for (const sx of [-1, 1]) {
    const wing = plate([[0, 0], [sx * span * 0.5, root_c * 0.62], [sx * span * 0.5, root_c * 0.62 + tip_c], [0, root_c]], 0.09, flat);
    wing.position.set(sx * w * 0.6, -0.05, le);
    shell.add(wing);
    // Horizontal stabilator.
    const tail = plate([[0, 0], [sx * span * 0.22, L * 0.1], [sx * span * 0.22, L * 0.16], [0, L * 0.16]], 0.06, flat);
    tail.position.set(sx * w * 0.8, 0, z0 + L * 0.82);
    shell.add(tail);
  }
  // Fins.
  const rudders: THREE.Object3D[] = [];
  const fins = look.twin ? [-1, 1] : [0];
  for (const sx of fins) {
    const fin = new THREE.Group();
    const h = look.twin ? 2.1 : 2.6;
    const blade = plate([[0, 0], [h, L * 0.12], [h, L * 0.2], [0, L * 0.26]], 0.07, flat);
    blade.rotation.z = Math.PI / 2;
    fin.add(blade);
    fin.position.set(sx * w * 0.75, 0.45, z0 + L * 0.66);
    fin.rotation.z = -sx * look.cant;
    shell.add(fin);
    rudders.push(fin);
  }
  // Nozzles and afterburner flames.
  const flames: THREE.Mesh[] = [];
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xff9a40, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const nx = look.nozzles > 1 ? [-0.55, 0.55] : [0];
  for (const x of nx) {
    const noz = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.55, 1.1, 18, 1, true).rotateX(Math.PI / 2), dark);
    noz.position.set(x, 0.05, z0 + L - 0.25);
    shell.add(noz);
    const fl = new THREE.Mesh(new THREE.ConeGeometry(0.42, 3.4, 16, 1, true).rotateX(Math.PI / 2), flameMat.clone());
    fl.position.set(x, 0.05, z0 + L + 1.6);
    fl.renderOrder = 30;
    exterior.add(fl);
    flames.push(fl);
  }
  // Landing gear.
  const gear = new THREE.Group();
  const tyre = new THREE.CylinderGeometry(0.33, 0.33, 0.22, 14).rotateZ(Math.PI / 2);
  for (const p of d.gear.points) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, -p[1] - 0.3, 8), std(0xb8bcc0, 0.4, 0.6));
    leg.position.set(p[0], (p[1] + 0.3) / 2 - 0.15, p[2]);
    gear.add(leg);
    const wheel = new THREE.Mesh(tyre, std(0x1b1c1e, 0.9, 0));
    wheel.position.set(p[0], p[1] + 0.33 - d.gear.stroke * 0.5 + 0.02, p[2]);
    gear.add(wheel);
  }
  exterior.add(gear);
  // Missiles on the wingtips and pylons, bombs inboard.
  const mg = missileGeometry();
  const mmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.3 });
  const missiles: THREE.Object3D[] = [];
  const nM = d.id === 'f22' ? 6 : 4;
  for (let i = 0; i < nM; i++) {
    const sx = i % 2 ? 1 : -1, k = Math.floor(i / 2);
    const m = new THREE.Mesh(mg, mmat);
    m.scale.setScalar(1.6);
    m.position.set(sx * (span * 0.5 - k * 1.1 - 0.1), -0.22, le + root_c * 0.62 + 0.3 - k * 0.3);
    exterior.add(m);
    missiles.push(m);
  }
  const bombs: THREE.Object3D[] = [];
  const bombGeo = new THREE.CapsuleGeometry(0.17, 1.6, 4, 10).rotateX(Math.PI / 2);
  const nB = d.id === 'f35' ? 4 : 2;
  for (let i = 0; i < nB; i++) {
    const sx = i % 2 ? 1 : -1, k = Math.floor(i / 2);
    const b = new THREE.Mesh(bombGeo, std(0x4a5040, 0.7, 0.1));
    b.position.set(sx * (w + 0.9 + k * 0.9), -0.45, le + root_c * 0.55);
    exterior.add(b);
    bombs.push(b);
  }
  const L2 = lights(exterior, span * 0.5, 0, le + root_c * 0.7);
  L2.landingLight.position.set(0, -0.8, z0 + 5);
  L2.landingLight.target.position.set(0, -6, z0 - 30);
  exterior.add(L2.landingLight, L2.landingLight.target);
  const materials = finish(root);
  const eye = new THREE.Vector3(0, 0.95, z0 + 3.3);
  return {
    kind: 'jet', root, exterior, shell, cockpit, ...noRotor(),
    eye, ...L2, exhaust: new THREE.Vector3(0, 0.05, z0 + L + 0.3), materials, missiles,
    gear, flames, rudders, elevons: [], bombs,
    updateCockpit: () => {},
    dispose: () => root.traverse((o) => (o as THREE.Mesh).geometry?.dispose()),
  };
}

// ---- Ground vehicles -----------------------------------------------------------------------

const CAMO = { olive: 0x4f5638, sand: 0xa08c62, dark: 0x2c2f2a, steel: 0x3a3d40 };

/** A hull from a side profile (z, y pairs, front first) extruded across its width. */
function hullFromProfile(profile: [number, number][], width: number, mat: THREE.Material): THREE.Mesh {
  const s = new THREE.Shape(profile.map(([z, y]) => new THREE.Vector2(z, y)));
  const g = new THREE.ExtrudeGeometry(s, { depth: width, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 1 });
  // Shape x is along the hull: turn so it lies along z, extrusion across x.
  g.rotateY(-Math.PI / 2).translate(width / 2, 0, 0);
  g.computeVertexNormals();
  return new THREE.Mesh(g, mat);
}

export function buildGroundModel(d: GroundData): VehicleModel {
  const root = new THREE.Group(), exterior = new THREE.Group(), shell = new THREE.Group(), cockpit = new THREE.Group();
  root.add(exterior, cockpit);
  exterior.add(shell);
  const L = d.body.length, W = d.body.width, H = d.body.height, run = d.running, t = d.turret;
  const desert = d.class === 'mbt' || d.class === 'light';
  const body = std(desert ? CAMO.sand : CAMO.olive, 0.78, 0.08);
  const dark = std(CAMO.dark, 0.85, 0.1);
  const steel = std(CAMO.steel, 0.5, 0.55);
  const rubber = std(0x161616, 0.92, 0);
  const wheels: NonNullable<VehicleModel['wheels']> = [];
  const yBelly = run.y + 0.15;
  const turret = new THREE.Group();
  const gun = new THREE.Group();
  turret.position.set(0, t.y, t.z);
  gun.position.set(0, t.gunY, 0);
  turret.add(gun);
  exterior.add(turret);
  let muzzleZ = -t.barrel;

  if (d.tracked) {
    // Hull: a sloped glacis at the front, flat deck, angled rear.
    const top = H * 0.42 + run.y;
    const hw = W - 1.0;
    const hull = hullFromProfile([[-L / 2, yBelly + 0.4], [-L / 2 + 0.6, top], [L / 2 - 0.3, top], [L / 2, top - 0.4], [L / 2, yBelly], [-L / 2 + 0.9, yBelly]], hw, body);
    shell.add(hull);
    // Fenders and side skirts over the tracks.
    for (const sx of [-1, 1]) {
      const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.75, L * 0.92), body);
      skirt.position.set(sx * (W / 2 - 0.06), run.y + 0.32, 0);
      shell.add(skirt);
      const fender = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.06, L * 0.98), body);
      fender.position.set(sx * (W / 2 - 0.31), top - 0.05, 0);
      shell.add(fender);
      // The track: a dark band round the road wheels, with sprocket and idler.
      const trackLen = run.z[run.z.length - 1] - run.z[0] + run.radius * 2.6;
      const band = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.1, trackLen), rubber);
      band.position.set(sx * (run.track / 2), run.y - run.radius - 0.02, (run.z[0] + run.z[run.z.length - 1]) / 2);
      exterior.add(band);
      const upper = band.clone();
      upper.position.y = run.y + run.radius + 0.12;
      exterior.add(upper);
    }
    const rw = new THREE.CylinderGeometry(run.radius, run.radius, 0.5, 16).rotateZ(Math.PI / 2);
    for (const z of run.z) {
      for (const sx of [-1, 1]) {
        const wobj = new THREE.Mesh(rw, dark);
        wobj.position.set(sx * run.track / 2, run.y, z);
        exterior.add(wobj);
        wheels.push({ obj: wobj, x: sx * run.track / 2, z, y: run.y, steers: false });
      }
    }
    // Turret: a wide faceted box; IFV a smaller one offset with the TOW launcher.
    const tw = d.class === 'mbt' ? W * 0.72 : W * 0.5, tl = d.class === 'mbt' ? L * 0.5 : L * 0.32, th = d.class === 'mbt' ? 0.85 : 0.75;
    const tshape = hullFromProfile([[-tl * 0.5, 0], [-tl * 0.5 + 0.4, th], [tl * 0.5, th], [tl * 0.5, 0.1], [tl * 0.4, 0]], tw, body);
    turret.add(tshape);
    const hatch = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 0.15, 12), body);
    hatch.position.set(tw * 0.22, th + 0.05, tl * 0.1);
    turret.add(hatch);
    // The gun: mantlet, barrel with a fume extractor.
    const mantlet = new THREE.Mesh(new THREE.BoxGeometry(d.class === 'mbt' ? 0.8 : 0.45, 0.5, 0.5), body);
    mantlet.position.set(0, 0, -tl * 0.5 - 0.05);
    gun.add(mantlet);
    const r0 = d.class === 'mbt' ? 0.1 : 0.055;
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(r0 * 0.85, r0, t.barrel, 12).rotateX(Math.PI / 2), steel);
    barrel.position.set(0, 0, -tl * 0.5 - t.barrel / 2);
    gun.add(barrel);
    if (d.class === 'mbt') {
      const ex = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.9, 14).rotateX(Math.PI / 2), steel);
      ex.position.set(0, 0, -tl * 0.5 - t.barrel * 0.45);
      gun.add(ex);
    } else {
      const tow = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.42, 1.2), body);
      tow.position.set(-tw * 0.5 - 0.3, th * 0.6, 0);
      turret.add(tow);
    }
    muzzleZ = -tl * 0.5 - t.barrel;
  } else {
    // Wheeled: chassis rails, a cab at the front, and the mission body behind.
    const cabL = d.class === 'light' ? L * 0.62 : 2.1;
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(W * 0.75, 0.4, L * 0.96), dark);
    chassis.position.set(0, run.y + 0.35, 0);
    shell.add(chassis);
    if (d.class === 'light') {
      // A low, wide body with a sloped hood and a boxy cabin.
      const lower = hullFromProfile([[-L / 2, run.y + 0.4], [-L / 2 + 0.15, run.y + 1.0], [-L / 2 + 1.5, run.y + 1.12], [L / 2, run.y + 1.12], [L / 2, run.y + 0.3], [-L / 2 + 0.2, run.y + 0.3]], W - 0.1, body);
      shell.add(lower);
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(W - 0.25, 0.75, cabL * 0.75), body);
      cabin.position.set(0, run.y + 1.5, 0.35);
      shell.add(cabin);
      const glassMat = std(0x1c2228, 0.1, 0.6);
      const ws = new THREE.Mesh(new THREE.BoxGeometry(W - 0.4, 0.5, 0.05), glassMat);
      ws.position.set(0, run.y + 1.55, 0.35 - cabL * 0.375 - 0.01);
      ws.rotation.x = -0.15;
      shell.add(ws);
    } else {
      const cab = new THREE.Mesh(new THREE.BoxGeometry(W, 1.35, cabL), body);
      cab.position.set(0, run.y + 1.25, -L / 2 + cabL / 2);
      shell.add(cab);
      const ws = new THREE.Mesh(new THREE.BoxGeometry(W - 0.3, 0.55, 0.05), std(0x1c2228, 0.1, 0.6));
      ws.position.set(0, run.y + 1.55, -L / 2 - 0.01);
      shell.add(ws);
      const bed = new THREE.Mesh(new THREE.BoxGeometry(W, 0.9, L - cabL - 0.2), body);
      bed.position.set(0, run.y + 1.0, cabL / 2 + 0.1);
      shell.add(bed);
    }
    const tyre = new THREE.CylinderGeometry(run.radius, run.radius, 0.42, 18).rotateZ(Math.PI / 2);
    for (const z of run.z) {
      for (const sx of [-1, 1]) {
        const wobj = new THREE.Mesh(tyre, rubber);
        wobj.position.set(sx * run.track / 2, run.y, z);
        exterior.add(wobj);
        wheels.push({ obj: wobj, x: sx * run.track / 2, z, y: run.y, steers: z === run.z[0] });
      }
    }
    if (d.class === 'spaa') {
      const tur = new THREE.Mesh(new THREE.BoxGeometry(2.0, 1.1, 2.2), body);
      tur.position.y = 0.4;
      turret.add(tur);
      const dish = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 0.1, 20).rotateX(Math.PI / 2), dark);
      dish.position.set(0, 1.4, 0.7);
      turret.add(dish);
      for (const sx of [-1, 1]) {
        const b = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, t.barrel, 10).rotateX(Math.PI / 2), steel);
        b.position.set(sx * 1.25, 0, -t.barrel / 2 + 0.6);
        gun.add(b);
        const pod = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.5, 1.3), body);
        pod.position.set(sx * 1.25, 0, 0.4);
        gun.add(pod);
      }
      muzzleZ = -t.barrel + 0.6;
    } else if (d.class === 'sam') {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.8, 0.5, 14), dark);
      turret.add(base);
      const radar = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.9, 0.12), dark);
      radar.position.set(0, 1.4, 0.3);
      turret.add(radar);
      // Two four-round launcher boxes either side of the elevation axis.
      for (const sx of [-1, 1]) {
        const box = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 3.2), body);
        box.position.set(sx * 1.05, 0, -0.4);
        gun.add(box);
        for (let k = 0; k < 4; k++) {
          const cap = new THREE.Mesh(new THREE.CircleGeometry(0.17, 12), dark);
          cap.position.set(sx * 1.05 + ((k % 2) - 0.5) * 0.42, ((k >> 1) - 0.5) * 0.42, -2.01);
          cap.rotation.y = Math.PI;
          gun.add(cap);
        }
      }
      muzzleZ = -2.0;
    } else {
      // Roof ring with a gun shield and the heavy machine gun.
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.05, 6, 18).rotateX(Math.PI / 2), dark);
      turret.add(ring);
      const shield = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.55, 0.05), body);
      shield.position.set(0, 0.35, -0.42);
      turret.add(shield);
      const mg = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, t.barrel, 8).rotateX(Math.PI / 2), steel);
      mg.position.set(0, 0, -t.barrel / 2);
      gun.add(mg);
      const recv = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.18, 0.6), steel);
      recv.position.set(0, 0, 0.1);
      gun.add(recv);
    }
  }
  const lt = lights(exterior, W / 2, H * 0.3 + run.y, L / 2 - 0.2);
  lt.landingLight.position.set(0, run.y + 1, -L / 2);
  lt.landingLight.target.position.set(0, run.y - 1, -L / 2 - 30);
  exterior.add(lt.landingLight, lt.landingLight.target);
  const materials = finish(root);
  return {
    kind: 'ground', root, exterior, shell, cockpit, ...noRotor(),
    eye: new THREE.Vector3(0, t.y + 1.2, t.z),
    ...lt, exhaust: new THREE.Vector3(0, H * 0.3 + run.y, L / 2), materials, missiles: [],
    turret, gun, wheels,
    updateCockpit: () => {},
    dispose: () => root.traverse((o) => (o as THREE.Mesh).geometry?.dispose()),
    // The muzzle in gun-cradle axes, for flashes.
    ...{ muzzleZ },
  } as VehicleModel;
}

/** Model for any vehicle. */
export function buildVehicleModel(spec: VehicleSpec): VehicleModel {
  if (isJet(spec)) return buildJetModel(spec);
  if (isGround(spec)) return buildGroundModel(spec);
  return { ...buildHeliModel(spec), kind: 'heli' };
}
