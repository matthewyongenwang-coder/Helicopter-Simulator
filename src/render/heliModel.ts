import { exhaustTrim, Trim, trimUV } from './exhaustTrim';
import * as THREE from 'three';
import type { AircraftData } from '../data/aircraft';
import { AIRCRAFT_VISUAL, type Station } from '../data/aircraftVisual';
import { LOADOUTS } from '../data/weapons';
import { bevelBox, bladeGeometry, boxUV, cabinPane, hullSide, PartBatch, skinTextures, stationAt, SKIN_TILE, tailSurface } from './heliDetail';
import { Cockpit, type CockpitFrame } from './cockpit';
import { addFlightDeck, addTransmission, aircraftMarkings, engineCowl, link } from './heliAirframe';
import { missileGeometry } from './ordnance';

/** A built aircraft model with its moving parts exposed for animation. */
export interface HeliModel {
  root: THREE.Group;
  /** Everything except the cockpit frame. Hidden parts are chosen per camera. */
  exterior: THREE.Group;
  /** Fuselage shell, hidden from the cockpit camera so it does not block the view. */
  shell: THREE.Group;
  /** Cockpit interior, shown only from the cockpit camera. */
  cockpit: THREE.Group;
  rotor: THREE.Group;
  blades: THREE.Object3D;
  rotorBlur: THREE.Mesh;
  tailRotor: THREE.Group;
  tailBlades: THREE.Object3D;
  tailBlur: THREE.Mesh;
  /** Pilot eye point in body axes. */
  eye: THREE.Vector3;
  /** Emissive materials for the lights, so the game can flash them. */
  beacon: THREE.MeshBasicMaterial;
  navLights: THREE.MeshBasicMaterial[];
  landingLight: THREE.SpotLight;
  /** Per-blade flap hinges (rotation.x is the flap angle, negative = droop). */
  bladeTilts: THREE.Group[];
  /** Blade droop at rest, rad. */
  droop: number;
  /** Engine exhaust point in body axes, for smoke and fire. */
  exhaust: THREE.Vector3;
  /** Painted and metal materials, so a wreck can be scorched. */
  materials: THREE.MeshStandardMaterial[];
  /** Missiles on the rails, in firing order; hidden as they are fired. */
  missiles: THREE.Object3D[];
  /** Pose the controls and refresh the instruments; builds the interior the first time. */
  updateCockpit(f: CockpitFrame): void;
  dispose(): void;
}

/**
 * Skin a fuselage through a list of cross-sections. Each section is a
 * superellipse, so one parameter takes the shape from round to slab-sided.
 * Vertex colours take the accent colour inside the optional band.
 */
export function loft(stations: Station[], paint: THREE.Color, accent: THREE.Color, band: [number, number] | undefined, segs = 32): THREE.BufferGeometry {
  // Close both ends with a point.
  const first = stations[0], last = stations[stations.length - 1];
  const all: Station[] = [[first[0] - first[1] * 0.6, 0.001, 0.001, first[3], 2], ...stations, [last[0] + last[1] * 0.6, 0.001, 0.001, last[3], 2]];
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  for (const [z, w, h, y, p] of all) {
    const c = band && z >= band[0] && z <= band[1] ? accent : paint;
    for (let k = 0; k <= segs; k++) {
      const a = ((k % segs) / segs - 0.25) * Math.PI * 2;
      // Snap cardinal points before the fractional power magnifies round-off.
      const cs = (4 * k) % (2 * segs) === 0 ? 0 : Math.cos(a);
      const sn = (4 * k) % (2 * segs) === segs ? 0 : Math.sin(a);
      const e = 2 / p;
      pos.push(Math.sign(cs) * Math.pow(Math.abs(cs), e) * w, y + Math.sign(sn) * Math.pow(Math.abs(sn), e) * h, z);
      col.push(c.r, c.g, c.b);
    }
  }
  const ring = segs + 1;
  for (let i = 0; i < all.length - 1; i++) {
    for (let k = 0; k < segs; k++) {
      const a = i * ring + k, b = a + 1, c = a + ring, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // Unroll the skin from the belly. Measure arc length on the broadest
  // section so a panel line can follow the hull without changing projection.
  const ref = all.reduce((a, b) => a[1] + a[2] > b[1] + b[2] ? a : b);
  const start = all.indexOf(ref) * ring * 3;
  const arc = [0];
  for (let k = 1; k <= segs; k++) {
    const j = start + 3 * k;
    arc.push(arc[k - 1] + Math.hypot(pos[j] - pos[j - 3], pos[j + 1] - pos[j - 2]));
  }
  const n = geo.attributes.normal, seam = new THREE.Vector3(), uv = [];
  for (let i = 0; i < all.length; i++) {
    const a = i * ring, b = a + segs;
    seam.set(n.getX(a) + n.getX(b), n.getY(a) + n.getY(b), n.getZ(a) + n.getZ(b)).normalize();
    for (const v of [a, b]) n.setXYZ(v, seam.x, seam.y, seam.z);
    for (const distance of arc) uv.push(all[i][0] / SKIN_TILE, distance / SKIN_TILE);
  }
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return geo;
}

/**
 * Rotor disc as the eye sees it at speed: faint near the hub, denser toward the
 * tips, a smear behind each blade so it shimmers as it turns, and a thin
 * tip-path ring. `bold` makes a heavier disc whose painted tips draw a yellow ring.
 */
export function blurTexture(radius: number, blades: number, bold = false): THREE.CanvasTexture {
  const S = 256, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const img = g.createImageData(S, S);
  for (let j = 0; j < S; j++) {
    for (let i = 0; i < S; i++) {
      const x = (i + 0.5) / S - 0.5, y = (j + 0.5) / S - 0.5;
      const r = Math.hypot(x, y) * 2;
      if (r > 1) continue;
      const a = Math.atan2(y, x);
      // Each blade leaves a smear that fades round toward the next one, trailing further back near the root.
      const turn = (((a * blades) / (Math.PI * 2) + (bold ? 0.35 : 0.065) * (1 - r)) % 1 + 1) % 1;
      const smear = 0.22 + 0.78 * Math.pow(turn, 2.2) * Math.min(1, (1 - turn) * 9);
      // Preserve the darker leading edge within each swept arc. This keeps
      // the individual blades readable in bright, backlit skies.
      const blade = Math.pow(turn, 7) * Math.min(1, (1 - turn) * 32);
      const body = 0.56 + 0.30 * r;
      const tip = Math.exp(-Math.pow((r - 0.965) / 0.014, 2));
      const alpha = Math.min(1, ((body * smear + 1.2 * blade) * (r > 0.05 ? 1 : 0) + tip * 0.45) * (1 - Math.pow(r, 24)));
      const k = (j * S + i) * 4;
      if (bold) {
        const ring = Math.exp(-Math.pow((r - 0.94) / 0.03, 2)) * (0.45 + 0.55 * smear);
        img.data[k] = 14 + 225 * ring; img.data[k + 1] = 15 + 150 * ring; img.data[k + 2] = 18 + 8 * ring;
        img.data[k + 3] = Math.min(1, 0.2 + 0.95 * smear * (0.55 + 0.45 * r) + 0.4 * ring) * (1 - Math.pow(r, 40)) * 255;
        continue;
      }
      // A trace of the yellow tip paint on the spinning disc.
      img.data[k] = 26 + 132 * tip; img.data[k + 1] = 28 + 96 * tip; img.data[k + 2] = 30 + 12 * tip; img.data[k + 3] = alpha * 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = radius > 2 ? 4 : 2;
  t.center.set(0.5, 0.5);
  return t;
}

/** Move the streaks at a slower apparent speed to avoid strobing. The same
 * clock drives all copies of a shared fleet texture, even across angle wrap. */
export function spinDiscs(main: THREE.MeshBasicMaterial, tail: THREE.MeshBasicMaterial,
  rpm: number, rotorOk: boolean, tailOk: boolean, time: number): void {
  const fade = THREE.MathUtils.smoothstep(rpm, 0.3, 0.8);
  main.opacity = rotorOk ? 0.58 * fade : 0;
  tail.opacity = tailOk ? 0.36 * fade : 0;
  if (main.map) main.map.rotation = time * 3.8;
  if (tail.map) tail.map.rotation = time * 6.2;
}

/** Build the procedural model for one aircraft. */
export function buildHeliModel(d: AircraftData): HeliModel {
  const v = AIRCRAFT_VISUAL[d.id] ?? AIRCRAFT_VISUAL.medium;
  const root = new THREE.Group(), exterior = new THREE.Group(), shell = new THREE.Group(), cockpit = new THREE.Group();
  root.add(exterior, cockpit);
  exterior.add(shell);
  cockpit.visible = false;
  const R = d.rotor.diameter / 2, hub = d.rotor.hubHeight;
  const gearY = Math.min(...d.gear.points.map((p) => p[1]));
  const owned: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(o: T): T => {
    owned.push(o);
    return o;
  };

  const paintCol = new THREE.Color(v.paint), accentCol = new THREE.Color(v.accent);
  // Paint over a panelled, riveted, weathered skin: glossy clear coat on civilian
  // machines, flat and a little dusty on military ones.
  const skin = skinTextures();
  const gloss = v.gloss ?? 0;
  const skinned = (p: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial => {
    const base = { ...p, ...skin };
    return gloss > 0
      ? new THREE.MeshPhysicalMaterial({ ...base, roughness: 0.42, metalness: 0.12, clearcoat: gloss, clearcoatRoughness: 0.12 })
      : new THREE.MeshStandardMaterial({ ...base, roughness: 0.78, metalness: 0.15 });
  };
  const body = keep(skinned({ vertexColors: true }));
  const paint = keep(skinned({ color: v.paint }));
  const accent = keep(skinned({ color: v.accent }));
  const dark = keep(new THREE.MeshStandardMaterial({ color: 0x17191b, roughness: 0.6, metalness: 0.35, ...skin }));
  const glass = keep(new THREE.MeshPhysicalMaterial({ color: new THREE.Color(v.glass).multiplyScalar(1.55), roughness: 0.115, metalness: 0.32, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.45 }));
  const metal = keep(new THREE.MeshStandardMaterial({ color: 0x8b9095, roughness: 0.36, metalness: 0.85 }));
  const heat = keep(new THREE.MeshStandardMaterial({ ...exhaustTrim(), roughness: 1, metalness: 1, side: THREE.DoubleSide }));
  const soot = keep(new THREE.MeshStandardMaterial({ color: 0x060606, roughness: 1, metalness: 0 }));
  const rubber = keep(new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.92, metalness: 0 }));
  const chrome = keep(new THREE.MeshStandardMaterial({ color: 0xd2d6da, roughness: 0.14, metalness: 1 }));
  const skinMats = new Set<THREE.Material>([body, paint, accent, dark]);

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0) => {
    if (skinMats.has(mat) && mat !== body) boxUV(geo);
    const m = new THREE.Mesh(keep(geo), mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const batch = new PartBatch();
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const E = (x = 0, y = 0, z = 0, order: THREE.EulerOrder = 'XYZ') => new THREE.Euler(x, y, z, order);
  const slab = ([x, y, z, w, h, depth, pitch]: (typeof v.slabs)[number], mat: THREE.Material) =>
    batch.add(bevelBox(w, h, depth), mat, shell, V(x, y, z), E(pitch));

  add(loft(v.fuselage, paintCol, accentCol, v.band), body, shell);
  const finishes = { paint, glass, metal, rubber, dark, soot };
  addFlightDeck(d.id, v, batch, shell, finishes);
  const decals = aircraftMarkings(d.id, v);
  add(decals.geometry, keep(decals.material), shell).castShadow = false;
  for (const [x, y, z, rx, ry, rz] of v.pods) {
    const engine = v.intakes?.find(([ix, iy]) => Math.abs(ix - x) < rx && Math.abs(iy - y) < ry);
    // Stop the cowl just behind the intake grille, even on a shared housing.
    const front = engine ? engine[2] - z : -rz;
    const geo = engine ? engineCowl(rx, ry, (rz - front) / 2).translate(0, 0, (rz + front) / 2)
      : new THREE.SphereGeometry(1, 18, 12).scale(rx, ry, rz);
    batch.add(geo, paint, shell, V(x, y, z));
  }
  for (const s of v.slabs) {
    if (d.id !== 'heavy' && d.id !== 'rescue') {
      slab(s, paint);
      continue;
    }
    // Wheel sponsons have a rounded leading edge and a longer tapered tail.
    const [x, y, z, w, h, length] = s;
    const fairing = loft([
      [-0.49, 0.09, 0.12, 0, 2], [-0.45, 0.34, 0.36, 0, 2.4],
      [-0.35, 0.48, 0.46, 0, 3], [-0.22, 0.5, 0.5, 0, 3.4],
      [0.22, 0.5, 0.5, 0, 3.4], [0.38, 0.43, 0.39, 0.06, 3],
      [0.49, 0.08, 0.08, 0.18, 2],
    ], paintCol, accentCol, undefined, 16).scale(w, h, length);
    batch.add(fairing, paint, shell, V(x, y, z));
    const rail = (t: number) => V(x + Math.sign(x) * w * 0.49, y, z + t * length);
    batch.add(link(rail(-0.32), rail(0.3), 0.025), rubber, shell);
  }
  for (const s of v.darkSlabs) {
    const [x, y, z, w, h, length] = s;
    if (x === 0 && length > 0.9 && w < 0.19) {
      // Chin mount, shroud and muzzle collar.
      const barrel = (a: number, b: number, radius: number, mat: THREE.Material) =>
        batch.add(link(V(x, y, z + length * a), V(x, y, z + length * b), radius, radius, 10), mat, shell);
      barrel(-0.51, 0.15, w * 0.36, dark);
      barrel(-0.52, -0.44, w * 0.48, metal);
      barrel(-0.53, -0.52, w * 0.29, soot);
      barrel(-0.14, 0.47, w * 0.75, dark);
      batch.add(new THREE.SphereGeometry(1, 14, 10), paint, shell, V(x, y + 0.06, z + 0.31 * length), E(), V(w * 1.6, h * 1.55, w * 1.7));
    } else slab(s, dark);
  }

  // Tail boom, fin and stabiliser.
  const [bz0, by0, br0, bz1, by1, br1] = v.boom;
  const boomLen = Math.hypot(bz1 - bz0, by1 - by0);
  const boom = add(new THREE.CylinderGeometry(br1, br0, boomLen, 12), paint, exterior, 0, (by0 + by1) / 2, (bz0 + bz1) / 2);
  boom.rotation.x = Math.PI / 2 - Math.atan2(by1 - by0, bz1 - bz0);
  const [fz, fy, fh, fc, fs] = v.fin;
  add(tailSurface(fh, fc, 0.14, fs, true), accent, exterior, 0, fy + fh / 2, fz);
  const [sz, sy, sspan, sc] = v.stabiliser;
  add(tailSurface(sspan, sc, 0.08, sc * 0.14), accent, exterior, 0, sy, sz);

  // Main rotor: mast, hub, blades with a little droop, and a blur disc for speed.
  add(new THREE.CylinderGeometry(0.13, 0.2, hub - v.mastBase + 0.1, 10), dark, exterior, 0, (hub + v.mastBase) / 2, 0);
  const rotor = new THREE.Group();
  rotor.position.set(0, hub, 0);
  exterior.add(rotor);
  addTransmission(batch, rotor, R, hub - v.mastBase, finishes);
  const blades = new THREE.Group();
  rotor.add(blades);
  add(new THREE.CylinderGeometry(Math.max(0.22, R * 0.045), Math.max(0.22, R * 0.045), 0.2, 12), dark, rotor);
  const stripe = new THREE.Color(gloss > 0 ? 0xe9e9e6 : 0xd8b21c);
  const bladeGeo = keep(bladeGeometry(d.rotor.chord, Math.max(0.3, R * 0.06), R * 0.99, new THREE.Color(0x1c1d1f), stripe));
  const bladeMat = keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.05 }));
  const bladeTilts: THREE.Group[] = [];
  for (let i = 0; i < d.rotor.blades; i++) {
    const arm = new THREE.Group();
    arm.rotation.y = (i / d.rotor.blades) * Math.PI * 2;
    const b = new THREE.Mesh(bladeGeo, bladeMat);
    b.castShadow = true;
    const tilt = new THREE.Group();
    tilt.rotation.x = -v.droop;
    tilt.add(b);
    bladeTilts.push(tilt);
    arm.add(tilt);
    blades.add(arm);
  }
  if (v.flybar) add(new THREE.BoxGeometry(R * 0.5, 0.05, 0.06), dark, blades, 0, 0.28, 0);
  const blurMat = keep(new THREE.MeshBasicMaterial({ color: 0xffffff, forceSinglePass: true, map: keep(blurTexture(R, d.rotor.blades)), transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
  // The tips of the spinning blades rise above the hub. A shallow cone
  // stays visible when the camera is level with the disc.
  const disc = new THREE.RingGeometry(R * 0.06, R, 56);
  const vertices = disc.attributes.position;
  for (let i = 0; i < vertices.count; i++) {
    vertices.setZ(i, Math.hypot(vertices.getX(i), vertices.getY(i)) * 0.042);
  }
  const rotorBlur = add(disc, blurMat, rotor, 0, 0.03, 0);
  rotorBlur.renderOrder = 23;
  rotorBlur.rotation.x = -Math.PI / 2;
  rotorBlur.castShadow = false;

  // Tail rotor.
  const [tSide, tR, tBlades, tUp] = v.tailRotor;
  const tailRotor = new THREE.Group();
  tailRotor.position.set(tSide * (br1 + 0.22), by1 + tUp, bz1 + 0.05);
  exterior.add(tailRotor);
  const tailBlades = new THREE.Group();
  tailRotor.add(tailBlades);
  // Aerofoil tail blades, turned so they span the disc (Y), with the chord along Z and the thickness along X.
  const tGeo = keep(bladeGeometry(tR * 0.22, tR * 0.12, tR, new THREE.Color(0x1c1d1f), stripe));
  tGeo.applyMatrix4(new THREE.Matrix4().set(0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1));
  tGeo.computeVertexNormals();
  for (let i = 0; i < tBlades; i++) {
    const b = new THREE.Mesh(tGeo, bladeMat);
    b.rotation.x = (i / tBlades) * Math.PI * 2;
    b.castShadow = true;
    tailBlades.add(b);
  }
  const tailBlurMat = keep(blurMat.clone());
  tailBlurMat.map = keep(blurTexture(tR, tBlades));
  const tailBlur = add(new THREE.CircleGeometry(tR, 28), tailBlurMat, tailRotor);
  tailBlur.renderOrder = 23;
  tailBlur.rotation.y = Math.PI / 2;
  tailBlur.castShadow = false;

  // Landing gear.
  const bellyY = v.fuselage.reduce((m, s) => Math.min(m, s[3] - s[2]), Infinity);
  if (d.gear.type === 'skids') {
    const zs = d.gear.points.map((p) => p[2]);
    const z0 = Math.min(...zs) - 0.55, z1 = Math.max(...zs) + 0.45;
    const x = Math.max(...d.gear.points.map((p) => Math.abs(p[0])));
    for (const side of [-1, 1]) {
      const foot = (z: number, up = 0) => V(side * x, gearY + 0.045 + up, z);
      const runner = new THREE.CatmullRomCurve3([foot(z0 - 0.38, 0.24), foot(z0 - 0.21, 0.07), foot(z0), foot(z0 + 0.35), foot(z1)]);
      batch.add(new THREE.TubeGeometry(runner, 18, 0.045, 8), dark, exterior);
      for (const z of [Math.min(...zs) + 0.1, Math.max(...zs) - 0.1]) {
        const skin = stationAt(v.fuselage, z);
        const mount = V(side * skin.w * 0.48, skin.y - skin.h * 0.68, z);
        const brace = new THREE.CatmullRomCurve3([foot(z), foot(z, 0.16), V(side * x * 0.75, mount.y - 0.24, z), mount]);
        batch.add(new THREE.TubeGeometry(brace, 9, 0.04, 7), dark, exterior);
        batch.add(link(foot(z - 0.075), foot(z + 0.075), 0.052), metal, exterior);
      }
    }
  } else {
    const wr = v.wheelRadius;
    for (const p of d.gear.points) {
      const small = Math.abs(p[0]) < 0.01 && d.gear.points.length === 3;
      const r = small ? wr * 0.75 : wr;
      // Tyre, hub and brake disc.
      const axis = V(p[0], p[1] + r, p[2]);
      batch.add(new THREE.TorusGeometry(r * 0.685, r * 0.315, 10, 24), rubber, exterior, axis, E(0, Math.PI / 2));
      batch.add(new THREE.CylinderGeometry(r * 0.5, r * 0.5, r * 0.58, 18), metal, exterior, axis, E(0, 0, Math.PI / 2));
      batch.add(new THREE.CylinderGeometry(r * 0.23, r * 0.23, r * 0.73, 10), dark, exterior, axis, E(0, 0, Math.PI / 2));
      for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4;
        batch.add(new THREE.CylinderGeometry(0.07 * r, 0.07 * r, r * 0.615, 6), dark, exterior,
          V(p[0], axis.y + Math.cos(a) * r * 0.35, p[2] + Math.sin(a) * r * 0.35), E(0, 0, Math.PI / 2));
      }
      // Strut up into the nearest part of the airframe.
      let topY = Math.max(bellyY + 0.3, p[1] + r + 0.3);
      if (p[2] > bz0 && p[2] < bz1) {
        // Under the tail boom, which rides higher than the belly: reach its underside.
        const f = (p[2] - bz0) / (bz1 - bz0);
        topY = Math.max(topY, by0 + (by1 - by0) * f - (br0 + (br1 - br0) * f) + 0.05);
      }
      const inX = p[0] * 0.7;
      const mount = V(inX, topY, p[2]);
      const joint = axis.clone().lerp(mount, 0.42);
      batch.add(link(axis, joint, 0.052), chrome, exterior);
      batch.add(link(joint, mount, 0.082, 0.097), dark, exterior);
      batch.add(link(joint, joint.clone().lerp(mount, 0.13), 0.094), metal, exterior);
      batch.add(link(axis, V(inX * 0.7, topY + 0.09, p[2] + (p[2] > bz0 ? -0.44 : 0.44)), 0.034), dark, exterior);
    }
  }

  // Lights: red left, green right, white tail, red beacon on top; a landing light under the nose.
  const widest = v.fuselage.reduce((m, s) => (s[1] > m[1] ? s : m));
  const lightGeo = keep(new THREE.SphereGeometry(0.07, 8, 6));
  const mkLight = (color: number, x: number, y: number, z: number) => {
    const mat = keep(new THREE.MeshBasicMaterial({ color }));
    const m = new THREE.Mesh(lightGeo, mat);
    m.position.set(x, y, z);
    exterior.add(m);
    return mat;
  };
  const navLights = [
    mkLight(0xff2a1a, -widest[1] - 0.04, widest[3], widest[0]),
    mkLight(0x1aff4a, widest[1] + 0.04, widest[3], widest[0]),
    mkLight(0xffffff, 0, by1 + 0.1, bz1 + 0.25),
  ];
  const beacon = mkLight(0xff2010, 0, fy + fh + 0.12, fz + fs);
  const nose = v.fuselage[1];
  const landingLight = new THREE.SpotLight(0xfff2d8, 0, 260, 0.5, 0.55, 1.2);
  landingLight.position.set(0, nose[3] - nose[2], nose[0]);
  landingLight.target.position.set(0, nose[3] - nose[2] - 22, nose[0] - 26);
  root.add(landingLight, landingLight.target);

  // ---- Detail: merged per material, so it costs a handful of draws -----------------
  const st = v.fuselage;
  const military = gloss <= 0;

  // Seat the light on the swept fin and tie the rotor mast into the roof.
  batch.add(new THREE.CylinderGeometry(0.065, 0.08, 0.11, 10), dark, exterior, V(0, fy + fh + 0.04, fz + fs));
  const roof = stationAt(st, 0);
  const base = roof.y + roof.h - 0.05;
  const collar = Math.min(v.mastBase + 0.02, hub - 0.28);
  const bearing = Math.max(0.22, R * 0.045) * 1.41;
  if (collar > base) {
    batch.add(new THREE.CylinderGeometry(bearing, bearing + 0.09, collar - base, 18), paint, shell, V(0, (collar + base) / 2, 0));
  }
  batch.add(new THREE.CylinderGeometry(bearing, bearing + 0.015, 0.062, 18), metal, shell, V(0, collar, 0));

  // Engine intakes: a dark mouth, a rounded lip and a guard screen.
  for (const [x, y, z, rx, ry] of v.intakes ?? []) {
    batch.add(new THREE.CircleGeometry(1, 28), soot, shell, V(x, y, z - 0.02), E(0, Math.PI, 0), V(rx, ry, 1));
    const tube = 0.07;
    batch.add(new THREE.TorusGeometry(1, tube, 8, 32), paint, shell, V(x, y, z), E(), V(rx, ry, 0.08 / tube));
    for (let k = -3; k <= 3; k++) {
      const f = k / 3.6;
      batch.add(new THREE.BoxGeometry(0.012, 2 * ry * Math.sqrt(1 - f * f), 0.012), metal, shell, V(x + f * rx, y, z - 0.04));
      batch.add(new THREE.BoxGeometry(2 * rx * Math.sqrt(1 - f * f), 0.012, 0.012), metal, shell, V(x, y + f * ry, z - 0.04));
    }
  }

  // Recessed service grilles on the outer cowls.
  for (const [x, y, z, rx, ry, rz] of v.pods) {
    if (rz < 0.6 || !v.intakes?.find(([ix, iy]) => Math.abs(ix - x) < rx && Math.abs(iy - y) < ry)) continue;
    for (const side of [-1, 1]) {
      if (x * side < 0) continue;
      const p = V(x + side * rx * 0.993, y, z - rz * 0.12);
      batch.add(new THREE.BoxGeometry(0.033, ry * 0.73, rz * 0.45), soot, shell, p);
      for (let i = -4; i <= 4; i++) {
        batch.add(new THREE.BoxGeometry(0.025, 0.69 * ry, 0.017), accent, shell, V(p.x + 0.025 * side, p.y, p.z + i * rz * 0.046), E(0.19));
      }
    }
  }

  // Exhaust nozzles: heat-stained metal, sooty inside, canted out and up.
  for (const [x, y, z, r, len] of v.exhausts ?? []) {
    const rot = E(-0.28, x === 0 ? 0 : Math.sign(x) * 0.24, 0, 'YXZ');
    const pos = V(x, y, z);
    batch.add(trimUV(new THREE.CylinderGeometry(r, r * 1.1, len, 22, 1, true).rotateX(Math.PI / 2).translate(0, 0, len / 2), Trim.Nozzle), heat, shell, pos, rot);
    batch.add(trimUV(new THREE.TorusGeometry(r, r * 0.07, 6, 22).translate(0, 0, len), Trim.Lip), heat, shell, pos, rot);
    // Retaining band and radial vanes, merged into the existing metal batches.
    batch.add(new THREE.CylinderGeometry(r * 1.08, r * 1.09, len * 0.1, 22, 1, true)
      .rotateX(Math.PI / 2).translate(0, 0, len * 0.64), metal, shell, pos, rot);
    for (let i = 0; i < 8; i++) {
      batch.add(trimUV(new THREE.BoxGeometry(0.012, r * 0.76, len * 0.17).rotateY(0.4)
        .translate(0, r * 0.64, len * 0.46).rotateZ(i * Math.PI / 4), Trim.Vane), heat, shell, pos, rot);
    }
    batch.add(new THREE.CircleGeometry(r * 1.02, 22).translate(0, 0, len * 0.25), soot, shell, pos, rot);
    batch.add(trimUV(new THREE.ConeGeometry(r * 0.42, len * 0.5, 14).rotateX(Math.PI / 2).translate(0, 0, len * 0.5), Trim.Cone), heat, shell, pos, rot);
  }

  // Cabin windows and the sliding door, set into the skin on both sides.
  for (const side of [-1, 1]) {
    for (const [z, y, len, h] of v.windows ?? []) {
      const x = hullSide(st, z, y);
      if (x < 0.1) continue;
      batch.add(cabinPane(st, side, z, y, len + 0.08, h + 0.08, 0.018), rubber, shell);
      batch.add(cabinPane(st, side, z, y, len, h, 0.028), glass, shell);
    }
    if (v.door) {
      const [z0, rear, y0, y1] = v.door;
      // Leave space for the rear window seal and handle on narrow doors.
      const z1 = Math.max(rear, ...(v.windows ?? []).filter(([z]) => z < rear).map(([z, , w]) => z + w / 2 + 0.12));
      const ym = (y0 + y1) / 2;
      const edge = (az: number, ay: number, bz: number, by: number, r: number, mat: THREE.Material) => {
        const pts = Array.from({ length: 13 }, (_, i) => {
          const z = THREE.MathUtils.lerp(az, bz, i / 12), y = THREE.MathUtils.lerp(ay, by, i / 12);
          return V(side * (hullSide(st, z, y) + 0.008), y, z);
        });
        batch.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 12, r, 5), mat, shell);
      };
      edge(z0, y0, z0, y1, 0.013, soot);
      edge(z1, y0, z1, y1, 0.013, soot);
      edge(z0, y0, z1, y0, 0.013, soot);
      edge(z0, y1, z1, y1, 0.013, soot);
      // Handle, and the rail the door slides back along.
      const hx = hullSide(st, z0 + 0.2, ym);
      batch.add(new THREE.BoxGeometry(0.04, 0.05, 0.2), metal, shell, V(side * (hx + 0.02), ym, z0 + 0.2));
      const railEnd = Math.min(z1 + 0.67 * (z1 - z0), st[st.length - 2][0]);
      edge(z0, y1, railEnd, y1, 0.026, metal);
      edge(z0, y0 + 0.1, railEnd, y0 + 0.1, 0.023, dark);
      for (const y of [y0 + 0.23, y1 - 0.13]) {
        batch.add(new THREE.BoxGeometry(0.057, 0.067, 0.15), metal, shell, V(side * hullSide(st, z1, y), y, z1));
      }
    }
    // A boarding step under the cockpit door.
    const sz = st[2][0] + 0.5, s2 = stationAt(st, sz);
    const sy = s2.y - s2.h * 0.8;
    batch.add(new THREE.BoxGeometry(0.28, 0.03, 0.14), metal, shell, V(side * (hullSide(st, sz, sy) + 0.1), sy, sz));
    batch.add(new THREE.BoxGeometry(0.2, 0.025, 0.025), metal, shell, V(side * (hullSide(st, sz, sy) + 0.02), sy + 0.01, sz));
  }

  // Pitot tubes either side of the nose.
  {
    const n1 = st[1];
    for (const side of [-1, 1]) {
      batch.add(new THREE.CylinderGeometry(0.011, 0.018, 0.6, 6).rotateX(Math.PI / 2), metal, shell, V(side * n1[1] * 0.6, n1[3] + n1[2] * 0.2, n1[0] - 0.1));
    }
  }

  // Blade antennas: one under the belly, two along the boom; and a whip aft.
  const antenna = (x: number, y: number, z: number, down: boolean, h: number, parent: THREE.Object3D) => {
    const tilt = down ? Math.PI - 0.4 : 0.4;
    batch.add(new THREE.BoxGeometry(0.02, h, 0.13), dark, parent, V(x, y + (down ? -h / 2 : h / 2) * Math.cos(0.4), z + (h / 2) * Math.sin(0.4)), E(tilt));
  };
  {
    const zm = (st[2][0] + st[st.length - 2][0]) / 2, sm = stationAt(st, zm);
    antenna(0.25, sm.y - sm.h, zm, true, 0.3, shell);
    antenna(-0.3, sm.y - sm.h, zm + 0.8, true, 0.22, shell);
  }

  // Wire-strike cutters on military machines: above the windscreen and under the nose.
  if (military && v.glassParts.length) {
    const n2 = stationAt(st, st[1][0] + 0.4);
    batch.add(new THREE.BoxGeometry(0.03, 0.36, 0.1), dark, shell, V(0, n2.y - n2.h - 0.12, st[1][0] + 0.4), E(0.55));
  }

  // A searchlight under the nose.
  if (v.searchlight) {
    const z = st[2][0] + 0.3, s3 = stationAt(st, z);
    batch.add(new THREE.CylinderGeometry(0.15, 0.13, 0.22, 16).rotateX(Math.PI / 2), dark, shell, V(0.35, s3.y - s3.h + 0.02, z));
    const lens = keep(new THREE.MeshStandardMaterial({ color: 0xdde4ea, roughness: 0.05, metalness: 0.2, emissive: 0x2a261c }));
    batch.add(new THREE.CircleGeometry(0.13, 16), lens, shell, V(0.35, s3.y - s3.h + 0.02, z - 0.112), E(0, Math.PI, 0));
  }

  // Tail: driveshaft cover along the boom top, bearing hangers, gearbox, tail bumper.
  {
    const pitch = -Math.asin((by1 - by0) / boomLen);
    const coverLen = Math.max(0.5, fz - bz0 - 0.2);
    const cMid = (bz0 + 0.1 + coverLen / 2 - bz0) / (bz1 - bz0);
    const cy = by0 + (by1 - by0) * cMid, cr = br0 + (br1 - br0) * cMid;
    batch.add(new THREE.BoxGeometry(0.15, 0.08, coverLen), paint, exterior, V(0, cy + cr + 0.03, bz0 + 0.1 + coverLen / 2), E(pitch));
    for (let t = 0.12; t < 0.9; t += 0.19) {
      const z = bz0 + 0.1 + coverLen * t, f = (z - bz0) / (bz1 - bz0);
      batch.add(new THREE.BoxGeometry(0.2, 0.06, 0.08), paint, exterior, V(0, by0 + (by1 - by0) * f + br0 + (br1 - br0) * f + 0.07, z), E(pitch));
    }
    antenna(0, by0 + (by1 - by0) * 0.35 + br0 + (br1 - br0) * 0.35, bz0 + (bz1 - bz0) * 0.35, false, 0.26, exterior);
    // Whip antenna leaning back from the boom.
    batch.add(new THREE.CylinderGeometry(0.006, 0.01, 1.1, 5), dark, exterior, V(0.08, by0 + (by1 - by0) * 0.55 + br0 + 0.45, bz0 + (bz1 - bz0) * 0.55 + 0.25), E(0.5));
    // Tail-rotor gearbox where the shaft turns up the fin.
    const s = Math.max(0.6, tR / 1.4);
    batch.add(new THREE.SphereGeometry(1, 16, 12), paint, exterior, V(tSide * (br1 + 0.04), by1 + tUp, bz1 + 0.05), E(), V(0.16 * s, 0.17 * s, 0.24 * s));
    if (d.gear.type === 'skids') {
      const z = bz1 - (bz1 - bz0) * 0.12, f = (z - bz0) / (bz1 - bz0);
      batch.add(new THREE.BoxGeometry(0.04, 0.6, 0.04), metal, exterior, V(0, by0 + (by1 - by0) * f - 0.3, z + 0.12), E(-0.45));
    }
  }

  // Tail-rotor hub: the fixed housing, and a spinning cap on the blades.
  add(new THREE.CylinderGeometry(tR * 0.09, tR * 0.11, 0.2, 14), dark, tailRotor, -tSide * 0.1, 0, 0).rotation.z = Math.PI / 2;
  add(new THREE.ConeGeometry(tR * 0.08, 0.14, 12), dark, tailBlades, tSide * 0.08, 0, 0).rotation.z = -tSide * Math.PI / 2;

  // Main rotor head: hub cap and swashplate always; grips and pitch links turn with the blades.
  {
    const hubR = Math.max(0.22, R * 0.045);
    add(new THREE.SphereGeometry(hubR * 0.75, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2), dark, rotor, 0, 0.1, 0);
    add(new THREE.CylinderGeometry(hubR * 1.15, hubR * 1.2, 0.06, 20), metal, rotor, 0, -0.42, 0);
    add(new THREE.CylinderGeometry(hubR * 1.0, hubR * 1.05, 0.05, 20), dark, rotor, 0, -0.35, 0);
    const nb = d.rotor.blades;
    for (let i = 0; i < nb; i++) {
      const a = (i / nb) * Math.PI * 2;
      const dir = V(-Math.sin(a), 0, -Math.cos(a)), across = V(-Math.cos(a), 0, Math.sin(a));
      const root = Math.max(0.3, R * 0.06);
      const gp = dir.clone().multiplyScalar(hubR + (root - hubR) * 0.5 + 0.12);
      batch.add(new THREE.BoxGeometry(d.rotor.chord * 0.55, 0.1, Math.max(0.3, root - hubR + 0.25)), metal, blades, gp, E(0, a, 0));
      const lp = dir.clone().multiplyScalar(hubR * 0.9).addScaledVector(across, d.rotor.chord * 0.32);
      batch.add(new THREE.CylinderGeometry(0.016, 0.016, 0.34, 6), chrome, blades, V(lp.x, -0.18, lp.z));
      // Lead-lag damper beside each grip.
      const dp = dir.clone().multiplyScalar(hubR + 0.12).addScaledVector(across, -d.rotor.chord * 0.3);
      batch.add(new THREE.CylinderGeometry(0.03, 0.03, Math.max(0.25, root * 0.8), 8).rotateX(Math.PI / 2), dark, blades, V(dp.x, 0.02, dp.z), E(0, a, 0));
    }
  }

  // Skid shoes.
  if (d.gear.type === 'skids') {
    const zs = d.gear.points.map((p) => p[2]);
    const x = Math.max(...d.gear.points.map((p) => Math.abs(p[0])));
    for (const side of [-1, 1]) for (const z of [Math.min(...zs), Math.max(...zs)]) {
      batch.add(new THREE.BoxGeometry(0.07, 0.025, 0.45), metal, exterior, V(side * x, gearY + 0.005, z));
    }
  }

  for (const g of batch.flush()) keep(g);

  // The cockpit interior is built the first time the cockpit camera is used.
  const eye = new THREE.Vector3(...v.eye);
  let interior: Cockpit | null = null;
  const updateCockpit = (f: CockpitFrame) => {
    if (!interior) {
      interior = new Cockpit({ eye, name: d.name, vne: d.perf.vneKts, c: v.cockpit, analog: d.id === 'scout' || d.id === 'utility', military, engines: (v.exhausts?.length ?? 1) > 1 ? 2 : 1 });
      cockpit.add(interior.group);
    }
    interior.update(f);
  };

  const materials0: THREE.MeshStandardMaterial[] = [];
  const exhaust = new THREE.Vector3(0, v.mastBase + 0.1, Math.min(1.6, R * 0.12 + 0.5));
  // Missiles on their rails, with a short launcher shoe above each.
  const missiles: THREE.Object3D[] = [];
  const rails = LOADOUTS[d.id]?.missile?.rails ?? [];
  if (rails.length) {
    const mGeo = keep(missileGeometry());
    const mMat = keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    const shoe = keep(new THREE.BoxGeometry(0.07, 0.1, 1.1));
    for (const [x, y, z] of rails) {
      const m = new THREE.Mesh(mGeo, mMat);
      m.position.set(x, y, z);
      m.castShadow = true;
      shell.add(m);
      add(shoe, dark, shell, x, y + 0.14, z);
      missiles.push(m);
    }
    materials0.push(mMat);
  }
  const materials = [body, decals.material, paint, accent, dark, glass, bladeMat, metal, heat, chrome, ...materials0];
  return {
    root, exterior, shell, cockpit, rotor, blades, rotorBlur, tailRotor, tailBlades, tailBlur, eye, beacon, navLights, landingLight,
    bladeTilts, droop: v.droop, exhaust, materials, missiles, updateCockpit,
    dispose() {
      for (const o of owned) o.dispose();
      interior?.dispose();
      landingLight.dispose();
    },
  };
}
