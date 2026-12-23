import * as THREE from 'three';
import type { AircraftData } from '../data/aircraft';
import { AIRCRAFT_VISUAL } from '../data/aircraftVisual';
import { OSPREY, OSPREY_GROUND, OSPREY_HELI, OSPREY_ID, type OspreyForm } from '../data/osprey';
import { LOADOUTS } from '../data/weapons';
import type { OspreyJoints } from '../sim/ospreyJoints';
import { Cockpit, type CockpitFrame } from './cockpit';
import { bladeGeometry, hullSide, skinTextures, stationAt } from './heliDetail';
import { blurTexture, loft } from './heliModel';
import { missileGeometry } from './ordnance';
import { finish, Kit, mesh, noRotor, plateGeo, sootMaterial, type VehicleModel } from './vehicleModels';

/**
 * The admin Osprey: a tiltrotor whose every shape is built from the same parts. Nothing appears
 * or vanishes when it changes: the nacelles that hold the rotors up are the jet engines when they
 * lie forward, the wing that carries them sweeps back over the roof, the doors its road wheels
 * come out of become the mudguards over them, and the gun arms that hang on its flanks swing up
 * to stand over the roof. Each hinge wears an amber collar, so the eye can find what turns about what.
 */

/** The parts that move, by name. Left first where there are two. */
export interface OspreyParts {
  wings: THREE.Object3D[];
  /** At the wing tips: turned against the sweep, so the engines keep facing forward. */
  tips: THREE.Object3D[];
  /** Nacelles: tilt from flat to straight up. */
  nacelles: THREE.Object3D[];
  /** Rotors: turned about their own up axis, which is the nacelle's forward. */
  rotors: THREE.Object3D[];
  /** Blade fold hinges, three a side. */
  folds: THREE.Object3D[];
  blurs: THREE.Object3D[];
  /** Jet nozzles: they turn down to hold it up. Then their lower and upper flaps, which open. */
  swivels: THREE.Object3D[];
  flaps: THREE.Object3D[];
  flames: THREE.Object3D[];
  /** Road wheels in the order of the ground vehicle's: carriers, and the wheels on them. */
  carriers: THREE.Object3D[];
  tyres: THREE.Object3D[];
  doors: THREE.Object3D[];
  /** Landing gear legs. */
  legs: THREE.Object3D[];
  arms: THREE.Object3D[];
  /** Gun mounts at the ends of the arms, kept upright; then what turns and what tips on them, and the barrels. */
  mounts: THREE.Object3D[];
  yaws: THREE.Object3D[];
  pitches: THREE.Object3D[];
  barrels: THREE.Object3D[];
  pods: THREE.Object3D[];
  fins: THREE.Object3D[];
  rudders: THREE.Object3D[];
  tailplane: THREE.Object3D[];
  /** Armour slats over the windscreen, top one first. */
  visor: THREE.Object3D[];
}

export interface OspreyPose {
  joints: OspreyJoints;
  dt: number;
  /** Landing gear wanted: 1 down. */
  gear: number;
  /** Where the guns point, body axes, rad (clockwise from the nose; up). */
  aimYaw: number;
  aimPitch: number;
  firing: boolean;
  /** Engine power as jet flame, 0 to 1 (above 0.8: afterburner), and how much of the weight the nozzles hold. */
  burn: number;
  lift: number;
  rotorOk: boolean;
  /** Stick and pedals, −1 to 1. */
  pitch: number;
  yaw: number;
  /** Road wheels: suspension travel from rest, m, and turn, rad. */
  travel?: ArrayLike<number>;
  spin?: ArrayLike<number>;
  steer: number;
}

/** What carries on from frame to frame. */
export interface OspreyMotion {
  rotor: number;
  gear: number;
  gun: number;
  barrel: number;
  flicker: number;
}
export const newMotion = (gear = 1): OspreyMotion => ({ rotor: Math.PI / 2, gear, gun: 0, barrel: 0, flicker: 0 });

const DEG = Math.PI / 180;
const THIRD = (Math.PI * 2) / OSPREY.blades;
const { smoothstep, clamp, lerp } = THREE.MathUtils;
/** Where a wheel sits inside its bay. */
const STOWED = { x: 1.5, y: -0.78 };
const RUN = OSPREY_GROUND.running;
const ROTOR_RATE = OSPREY_HELI.rotor.tipSpeed / OSPREY.rotor;
/** Windscreen slats: where the top one starts, forward of straight up, and how far each spans, rad. */
const SLAT = { from: 0.22, span: 0.5, stow: 1.15 };
const side = (i: number) => (i % 2 ? 1 : -1);

/** Put every moving part where the joints say. */
export function poseOsprey(P: OspreyParts, M: OspreyMotion, s: OspreyPose, blur?: THREE.MeshBasicMaterial, flame?: THREE.MeshBasicMaterial): void {
  const J = s.joints, dt = s.dt;
  const sweep = J.sweep * OSPREY.sweepGround * DEG;

  // Rotors: free to turn while they are driven, drawn round to the parking mark as they stop.
  M.rotor += J.spin * ROTOR_RATE * dt;
  if (J.spin < 0.3) {
    const at = Math.round((M.rotor - Math.PI / 2) / THIRD) * THIRD + Math.PI / 2;
    M.rotor += (at - M.rotor) * Math.min(1, dt * 7 * (1 - J.spin / 0.3));
  }
  if (M.rotor > 1000) M.rotor -= Math.PI * 200;
  const blurred = smoothstep(J.spin, 0.45, 0.9) * smoothstep(J.spread, 0.8, 1);
  if (blur) blur.opacity = s.rotorOk ? 0.62 * blurred : 0;
  P.blurs.forEach((b, i) => (b.rotation.z = -side(i) * M.rotor * 0.03));
  P.rotors.forEach((r, i) => {
    r.rotation.y = -side(i) * M.rotor;
    r.visible = s.rotorOk && blurred < 0.92;
  });
  const cone = 0.05 * J.spin;
  for (const f of P.folds) f.rotation.x = cone - (1 - J.spread) * Math.PI * 0.5;

  P.wings.forEach((w, i) => (w.rotation.y = -side(i) * sweep));
  P.tips.forEach((t, i) => (t.rotation.y = side(i) * sweep));
  P.nacelles.forEach((n, i) => {
    // As a helicopter they lean a little with the stick, and one against the other to turn.
    const lean = J.tilt > 0.9 ? s.pitch * 0.07 + side(i) * s.yaw * 0.06 : 0;
    n.rotation.x = J.tilt * Math.PI * 0.5 + lean;
  });

  // Nozzles.
  const down = clamp(s.lift, 0, 1) * (1 - J.tilt);
  for (const n of P.swivels) n.rotation.x = down * 82 * DEG - (1 - J.tilt) * (1 - down) * s.pitch * 0.14;
  P.flaps.forEach((f, i) => (f.rotation.x = side(i) * (lerp(0.4, -0.04, J.nozzle) - 0.14 * s.burn * J.nozzle)));
  M.flicker += dt;
  const burn = s.burn * smoothstep(J.nozzle, 0.3, 0.9), wet = smoothstep(burn, 0.75, 1);
  if (flame) flame.opacity = burn < 0.02 ? 0 : (0.16 * burn + 0.62 * wet) * (0.86 + 0.14 * Math.sin(M.flicker * 61));
  for (const f of P.flames) {
    f.visible = burn >= 0.02;
    f.scale.set(1, 1, 0.45 + burn * 0.45 + wet * 0.75);
  }

  // Road wheels: the doors lead, the wheels follow them out and down.
  const doors = smoothstep(J.wheels, 0, 0.45), out = smoothstep(J.wheels, 0.12, 1);
  P.doors.forEach((d, i) => (d.rotation.z = side(i) * doors * 98 * DEG));
  P.carriers.forEach((c, i) => {
    const drop = smoothstep(out, 0.35, 1), across = smoothstep(out, 0, 0.7);
    c.position.x = side(i) * lerp(STOWED.x, RUN.track / 2, across);
    c.position.y = lerp(STOWED.y, RUN.y, drop) + (s.travel?.[i] ?? 0) * drop;
    c.rotation.y = i < 2 ? -s.steer * out : 0;
    P.tyres[i].rotation.x = -(s.spin?.[i] ?? 0);
  });
  // Landing gear folds back into the belly.
  M.gear += clamp(s.gear * (1 - doors) - M.gear, -dt * 0.9, dt * 0.9);
  const gear = smoothstep(M.gear, 0, 1);
  for (const l of P.legs) {
    l.rotation.x = -(1 - gear) * 98 * DEG;
    l.visible = M.gear > 0.03;
  }

  // Guns.
  for (const a of P.arms) a.rotation.x = -J.guns * Math.PI;
  for (const m of P.mounts) m.rotation.x = J.guns * Math.PI;
  // While the arms swing the guns look straight ahead.
  const aimed = smoothstep(1 - Math.sin(clamp(J.guns, 0, 1) * Math.PI), 0.7, 1);
  for (const y of P.yaws) y.rotation.y = -s.aimYaw * aimed;
  for (const p of P.pitches) p.rotation.x = s.aimPitch * aimed;
  M.gun += ((s.firing ? 70 : 0) - M.gun) * Math.min(1, dt * (s.firing ? 9 : 1.6));
  M.barrel += M.gun * dt;
  P.barrels.forEach((b, i) => (b.rotation.z = side(i) * M.barrel));
  for (const p of P.pods) p.rotation.x = J.guns * OSPREY.pod.raise * DEG;

  // Tail and windscreen armour.
  const t = J.tail;
  P.fins.forEach((f, i) => (f.rotation.z = side(i) * (t < 0 ? 25 * t : 88 * t) * DEG));
  for (const r of P.rudders) r.rotation.y = -s.yaw * 0.35;
  for (const e of P.tailplane) e.rotation.x = -s.pitch * 0.25 * (1 - J.tilt) * (1 - clamp(t, 0, 1));
  // The slats fan out from one stack under the roof.
  P.visor.forEach((v, i) => (v.rotation.x = (1 - J.shutter) * (SLAT.stow + i * SLAT.span)));
}

/** Pose a model at rest in a shape, its rotors stopped: for the hangar, thumbnails and the far-off meshes. */
export function restOsprey(P: OspreyParts, joints: OspreyJoints, form: OspreyForm): void {
  joints.snap(form);
  joints.joints.spin.set(0);
  const gear = form === 'heli' ? 1 : 0;
  poseOsprey(P, newMotion(gear), { joints, dt: 0, gear, aimYaw: 0, aimPitch: 0, firing: false, burn: 0, lift: 0, rotorOk: true, pitch: 0, yaw: 0, steer: 0 });
}

/** An aerofoil panel from the origin out along ±X, leading edge forward, tapering from chord `c0` to `c1`. */
function wingGeometry(len: number, c0: number, c1: number, thick: number, sx: number): THREE.BufferGeometry {
  const half = (x: number) => 5 * thick * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
  const pts: THREE.Vector2[] = [], N = 14;
  for (let i = 0; i <= N; i++) pts.push(new THREE.Vector2(1 - i / N, half(1 - i / N)));
  for (let i = 1; i < N; i++) pts.push(new THREE.Vector2(i / N, -half(i / N)));
  const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts), { depth: len, bevelEnabled: false, steps: 6 });
  // Extruded along +Z with the chord along X: stand it out along X with the chord along Z.
  g.rotateY(-Math.PI / 2).translate(len, 0, 0);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = sx > 0 ? p.getX(i) : p.getX(i) - len;
    const c = lerp(c0, c1, Math.abs(x) / len);
    p.setXYZ(i, x, p.getY(i) * c, (p.getZ(i) - 0.42) * c);
  }
  g.computeVertexNormals();
  return g;
}

export function buildOspreyModel(d: AircraftData): VehicleModel {
  const look = AIRCRAFT_VISUAL[OSPREY_ID], st = look.fuselage;
  const root = new THREE.Group(), exterior = new THREE.Group(), shell = new THREE.Group(), cockpit = new THREE.Group();
  root.add(exterior, cockpit);
  exterior.add(shell);
  cockpit.visible = false;
  const kit = new Kit();
  const skin = skinTextures();
  const skinned = (p: THREE.MeshStandardMaterialParameters) =>
    new THREE.MeshStandardMaterial({ roughness: 0.68, metalness: 0.2, map: skin.map, bumpMap: skin.bump, bumpScale: 1.2, roughnessMap: skin.rough, ...p });
  const paint = skinned({ color: look.paint });
  const accent = skinned({ color: look.accent });
  const body = skinned({ vertexColors: true });
  const dark = skinned({ color: 0x1d2124, roughness: 0.66, metalness: 0.35 });
  const amber = new THREE.MeshStandardMaterial({ color: 0xd98a16, roughness: 0.5, metalness: 0.15 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x8d9398, roughness: 0.34, metalness: 0.85 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xd4d8dc, roughness: 0.13, metalness: 1 });
  const heat = new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 0.5, metalness: 0.8, side: THREE.DoubleSide });
  const soot = sootMaterial();
  const rubber = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.93, metalness: 0 });
  const glass = new THREE.MeshPhysicalMaterial({ color: look.glass, roughness: 0.04, metalness: 0.55, transparent: true, opacity: 0.86, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.5 });

  const parts: OspreyParts = {
    wings: [], tips: [], nacelles: [], rotors: [], folds: [], blurs: [], swivels: [], flaps: [], flames: [], carriers: [], tyres: [], doors: [],
    legs: [], arms: [], mounts: [], yaws: [], pitches: [], barrels: [], pods: [], fins: [], rudders: [], tailplane: [], visor: [],
  };
  const group = (list: THREE.Object3D[] | null, parent: THREE.Object3D, x = 0, y = 0, z = 0): THREE.Group => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    parent.add(g);
    list?.push(g);
    return g;
  };
  const SIDES = [-1, 1] as const;

  // ---- Fuselage ---------------------------------------------------------------------
  const paintC = new THREE.Color(look.paint), accentC = new THREE.Color(look.accent);
  const hull = loft(st, paintC, accentC, undefined, 40);
  {
    // Darker over the back, as low-visibility schemes are, with an edge along the shoulder.
    const pos = hull.attributes.position, col = hull.attributes.color, c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      c.copy(paintC).lerp(accentC, smoothstep(pos.getY(i), 0.42, 0.62));
      col.setXYZ(i, c.r, c.g, c.b);
    }
  }
  mesh(hull, body, shell);
  // Flight deck glass: part of a ball, so the armour can slide over it on the same centre.
  const G = { y: -0.14, z: -6.3, rx: 1.22, r: 1.16 };
  mesh(new THREE.SphereGeometry(1, 40, 24).scale(G.rx, G.r, G.r), glass, shell, 0, G.y, G.z).renderOrder = 2;
  // Bows across the glass, all meeting at the armour's hinge line; then the pillars between them.
  for (const a of [0.3, 1.08]) kit.geo(shell, dark, new THREE.TorusGeometry(1, 0.024, 6, 44, Math.PI), 0, G.y, G.z, -a, 0, 0, [G.rx * 1.004, G.r * 1.004, 1]);
  for (const x of [-0.5, 0, 0.5]) {
    const k = Math.sqrt(1 - (x / G.rx) ** 2);
    kit.geo(shell, dark, new THREE.TorusGeometry(G.r * k * 1.004, 0.024, 6, 32, Math.PI * 0.44).rotateZ(0.2).rotateY(Math.PI / 2), x, G.y, G.z);
  }
  // Nose: sensor ball, pitot probes, and the long refuelling probe to the right of it.
  kit.cyl(shell, accent, 0.33, 0.33, 0.2, 0, -1.24, -7.05, 'y', 20);
  kit.sphere(shell, dark, 0.3, 0, -1.44, -7.05, 1, 1, 1, 18);
  kit.box(shell, chrome, 0.2, 0.16, 0.05, 0, -1.44, -7.34);
  kit.cyl(exterior, steel, 0.05, 0.075, 1.7, 0.52, -0.82, -8.5, 'z', 12);
  kit.cyl(exterior, dark, 0.095, 0.06, 0.24, 0.52, -0.82, -9.42, 'z', 12);
  for (const sx of SIDES) kit.cyl(shell, steel, 0.012, 0.02, 0.5, sx * 0.62, -0.3, -7.85, 'z', 6);
  // Cabin windows, the crew door's seams and handle, set into the skin.
  for (const sx of SIDES) {
    for (const z of [2.0, 2.9, 3.8]) {
      const x = hullSide(st, z, 0.55);
      kit.box(shell, dark, 0.05, 0.42, 0.42, sx * (x - 0.012), 0.55, z);
      kit.box(shell, chrome, 0.05, 0.32, 0.32, sx * (x - 0.004), 0.55, z);
    }
    for (const [z, y, h, len] of [[-5.05, 0.32, 0.8, 0.025], [-4.2, 0.32, 0.8, 0.025], [-4.62, 0.72, 0.025, 0.85]] as const) kit.box(shell, soot, 0.02, h, len, sx * hullSide(st, z, y), y, z);
    kit.box(shell, amber, 0.03, 0.05, 0.16, sx * (hullSide(st, -4.35, 0.3) + 0.008), 0.3, -4.35);
  }
  // Tail ramp: its hinge line, edges and rams under the upswept tail.
  kit.box(shell, dark, 1.7, 0.05, 0.06, 0, -1.3, 3.7);
  for (const sx of SIDES) {
    kit.rod(shell, soot, 0.02, [sx * 0.86, -1.24, 3.75], [sx * 0.6, 0.12, 7.9]);
    kit.rod(shell, steel, 0.035, [sx * 1.0, -0.66, 5.3], [sx * 0.8, -0.35, 6.6]);
  }
  // Antennas along the back.
  for (const [x, y, z, h] of [[0, 1.02, -4.7, 0.26], [0.35, 0.98, 3.2, 0.32], [-0.35, 0.85, 4.6, 0.24]] as const) kit.box(shell, dark, 0.02, h, 0.18, x, y + h / 2, z, 0.35);
  kit.cyl(shell, dark, 0.3, 0.42, 0.14, 0, 1.08, -3.2, 'y', 20);

  // ---- Sponsons: the bays the road wheels live in ----------------------------------------
  const bay = RUN.radius + 0.08, edge = 1.72, mid = (edge + 1.0) / 2;
  const fairing = (sx: number, z: number, len: number) => {
    const g = loft([[0, 0.36, 0.63, -0.77, 9], [0.3, 0.355, 0.6, -0.76, 6], [0.62, 0.3, 0.47, -0.72, 4], [0.86, 0.2, 0.28, -0.66, 3], [1, 0.08, 0.1, -0.6, 2.4]], paintC, accentC, undefined, 28);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const t = p.getZ(i);
      p.setXYZ(i, p.getX(i) + sx * lerp(mid, 1.0, Math.max(0, t) ** 1.6), p.getY(i), z + clamp(t, -0.02, 1.03) * len);
    }
    // Running forward turns it inside out: turn its faces back.
    if (len < 0) {
      const f = g.index!;
      for (let i = 0; i < f.count; i += 3) {
        const b = f.getX(i + 1);
        f.setX(i + 1, f.getX(i + 2));
        f.setX(i + 2, b);
      }
    }
    g.computeVertexNormals();
    mesh(g, body, exterior);
  };
  for (const sx of SIDES) {
    const zA = RUN.z[0] - bay - 0.35, zB = RUN.z[2] + bay + 0.55;
    // Between the bays are closed boxes; along the top runs a rail.
    const walls = [zA, RUN.z[0] - bay, RUN.z[0] + bay, RUN.z[1] - bay, RUN.z[1] + bay, RUN.z[2] - bay, RUN.z[2] + bay, zB];
    for (let i = 0; i < walls.length; i += 2) {
      const len = walls[i + 1] - walls[i], z = (walls[i] + walls[i + 1]) / 2;
      kit.box(exterior, paint, edge - 1.0, 1.24, len, sx * mid, -0.76, z);
      kit.box(exterior, dark, 0.03, 0.42, Math.max(0.12, len - 0.34), sx * (edge + 0.003), -0.74, z);
    }
    kit.box(exterior, paint, edge - 1.0, 0.14, zB - zA, sx * mid, -0.1, (zA + zB) / 2, 0, 0, -sx * 0.12);
    // Both ends draw in to the hull.
    fairing(sx, zA, -1.5);
    fairing(sx, zB, 2.4);
    for (const z of RUN.z) {
      kit.box(exterior, soot, 0.05, 1.2, bay * 2, sx * 1.34, -0.76, z);
      // Hinge along the top of the door, collared at both ends.
      kit.cyl(exterior, steel, 0.035, 0.035, bay * 2, sx * (edge + 0.02), -0.2, z, 'z', 10);
      for (const e of SIDES) kit.cyl(exterior, amber, 0.055, 0.055, 0.1, sx * (edge + 0.02), -0.2, z + e * (bay - 0.1), 'z', 12);
    }
  }
  // Wheels: front pair, middle pair, rear pair, left then right (the ground vehicle's order).
  for (const z of RUN.z) {
    for (const sx of SIDES) {
      const door = group(parts.doors, exterior, sx * (edge + 0.02), -0.2, z);
      kit.box(door, paint, 0.06, 1.12, bay * 2 - 0.04, 0, -0.58, 0);
      kit.box(door, accent, 0.075, 0.2, bay * 2 - 0.3, 0, -0.5, 0);
      kit.box(door, amber, 0.075, 0.045, bay * 2 - 0.04, 0, -1.11, 0);
      const c = group(parts.carriers, exterior, sx * STOWED.x, STOWED.y, z);
      // Axle, swing arm and damper reach back into the bay.
      kit.cyl(c, steel, 0.07, 0.07, 0.9, -sx * 0.42, 0, 0, 'x', 10);
      kit.rod(c, dark, 0.06, [-sx * 0.3, 0.02, 0], [-sx * 0.85, 0.5, 0.28]);
      kit.rod(c, chrome, 0.035, [-sx * 0.3, 0.02, 0], [-sx * 0.8, 0.6, -0.24]);
      const t = group(parts.tyres, c), r = RUN.radius, w = 0.42;
      kit.cyl(t, rubber, r - 0.03, r - 0.03, w * 0.72, 0, 0, 0, 'x', 28);
      for (const e of SIDES) kit.geo(t, rubber, new THREE.TorusGeometry(r - 0.105, 0.09, 8, 28).rotateY(Math.PI / 2), e * w * 0.3, 0, 0);
      for (let k = 0; k < 20; k++) {
        const a = (k / 20) * Math.PI * 2;
        kit.box(t, rubber, w * 0.9, 0.05, 0.1, 0, Math.cos(a) * (r - 0.025), Math.sin(a) * (r - 0.025), a, 0, k % 2 ? 0.12 : -0.12);
      }
      kit.cyl(t, dark, r * 0.6, r * 0.6, w * 0.78, 0, 0, 0, 'x', 22);
      kit.cyl(t, steel, sx > 0 ? 0.14 : 0.19, sx > 0 ? 0.19 : 0.14, w * 0.9, 0, 0, 0, 'x', 14);
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        kit.cyl(t, steel, 0.028, 0.028, w * 0.84, 0, Math.cos(a) * r * 0.42, Math.sin(a) * r * 0.42, 'x', 6);
      }
    }
  }

  // ---- Wing, nacelles, rotors --------------------------------------------------------------
  const H = OSPREY.hinge;
  // The saddle over the cabin that the two wings turn in.
  kit.box(exterior, accent, 2.3, 0.4, 2.7, 0, H.y - 0.18, H.z);
  kit.box(exterior, paint, 1.5, 0.2, 3.5, 0, H.y - 0.24, H.z + 0.1);
  for (const sx of SIDES) {
    kit.cyl(exterior, dark, 0.98, 1.04, 0.2, sx * H.x, H.y - 0.26, H.z, 'y', 36);
    kit.cyl(exterior, amber, 1.0, 1.0, 0.045, sx * H.x, H.y - 0.15, H.z, 'y', 36);
  }
  const bladeGeo = bladeGeometry(0.74, 0.02, OSPREY.rotor - 0.82, new THREE.Color(0x1b1d1f), new THREE.Color(0xd9a21c));
  const bladeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.06 });
  const blurMat = new THREE.MeshBasicMaterial({ color: 0xffffff, map: blurTexture(OSPREY.rotor, OSPREY.blades, true), transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xff9440, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const flames: THREE.Mesh[] = [], navAt: THREE.Object3D[] = [];
  const nacelle: [number, number, number, number, number][] = [
    [-OSPREY.hub + 0.35, 0.38, 0.38, 0, 2], [-2.1, 0.5, 0.52, -0.03, 2.3], [-1.3, 0.58, 0.66, -0.08, 2.7], [-0.2, 0.62, 0.7, -0.1, 2.9],
    [0.9, 0.6, 0.64, -0.06, 2.7], [1.55, 0.53, 0.55, -0.02, 2.4],
  ];
  for (const sx of SIDES) {
    const wing = group(parts.wings, exterior, sx * H.x, H.y, H.z);
    kit.geo(wing, paint, wingGeometry(OSPREY.wing - 0.2, 2.35, 2.1, 0.19, sx));
    kit.cyl(wing, accent, 0.9, 0.96, 0.44, 0, 0.02, 0, 'y', 36);
    kit.cyl(wing, amber, 0.32, 0.32, 0.5, 0, 0.02, 0, 'y', 24);
    kit.cyl(wing, steel, 0.24, 0.24, 0.54, 0, 0.02, 0, 'y', 20);
    // Flaperon gap, a fence, and the drive shaft's fairing along the wing.
    kit.box(wing, soot, OSPREY.wing - 2.4, 0.012, 0.03, (sx * (OSPREY.wing + 0.4)) / 2, 0.135, 0.62);
    kit.box(wing, accent, OSPREY.wing - 2.0, 0.1, 0.3, (sx * (OSPREY.wing + 0.2)) / 2, 0.19, -0.1);
    kit.box(wing, dark, 0.05, 0.5, 1.9, sx * 1.6, 0.02, 0.1);

    const tip = group(parts.tips, wing, sx * OSPREY.wing, 0, 0);
    // The collar the nacelle turns in stays level with the wing.
    kit.cyl(tip, dark, 0.44, 0.44, 0.36, -sx * 0.66, 0, 0, 'x', 28);
    kit.cyl(tip, amber, 0.47, 0.47, 0.07, -sx * 0.64, 0, 0, 'x', 28);
    const nac = group(parts.nacelles, tip);
    mesh(loft(nacelle, paintC, accentC, [-1.4, -0.1], 28), body, nac);
    // Chin intake, cooling louvres, access panel.
    kit.box(nac, paint, 0.62, 0.34, 1.0, 0, -0.72, -1.55);
    kit.box(nac, soot, 0.52, 0.25, 0.05, 0, -0.73, -2.06);
    for (let k = 0; k < 6; k++) kit.box(nac, dark, 0.04, 0.3, 0.06, sx * 0.6, -0.05, 0.1 + k * 0.13, 0, sx * 0.4, 0);
    kit.box(nac, dark, 0.5, 0.02, 0.9, 0, 0.58, 0.3);
    // Rotor: a spinner, hub arms out past the nacelle, and blades hinged at their ends.
    const disc = group(null, nac, 0, 0, -OSPREY.hub);
    disc.rotation.x = -Math.PI / 2;
    const rotor = group(parts.rotors, disc);
    kit.geo(disc, accent, new THREE.ConeGeometry(0.36, 0.72, 24), 0, 0.44, 0);
    kit.cyl(disc, dark, 0.38, 0.38, 0.36, 0, -0.1, 0, 'y', 24);
    for (let i = 0; i < OSPREY.blades; i++) {
      const arm = group(null, rotor);
      arm.rotation.y = i * THIRD;
      kit.box(arm, steel, 0.16, 0.12, 0.66, 0, 0, -0.46);
      kit.cyl(arm, amber, 0.075, 0.075, 0.3, 0, 0, -0.8, 'x', 14);
      const fold = group(parts.folds, arm, 0, 0, -0.8);
      kit.box(fold, dark, 0.2, 0.09, 0.34, 0, 0, -0.15);
      fold.add(new THREE.Mesh(bladeGeo, bladeMat));
    }
    const flat = group(null, disc, 0, 0.03, 0);
    flat.rotation.x = -Math.PI / 2;
    const blur = mesh(new THREE.RingGeometry(0.5, OSPREY.rotor, 56), blurMat, flat);
    parts.blurs.push(blur);

    // Jet nozzle: a swivelling barrel, side walls, and the two flaps that open and pinch it.
    const nz = group(parts.swivels, nac, 0, 0, 1.55);
    kit.geo(nz, dark, new THREE.SphereGeometry(0.52, 24, 14));
    kit.geo(nz, amber, new THREE.TorusGeometry(0.525, 0.03, 8, 32).rotateY(Math.PI / 2));
    for (const e of SIDES) kit.box(nz, heat, 0.06, 0.74, 0.95, e * 0.44, 0, 0.62);
    kit.box(nz, soot, 0.82, 0.6, 0.05, 0, 0, 0.46);
    for (const e of SIDES) {
      const f = group(parts.flaps, nz, 0, e * 0.34, 0.35);
      kit.box(f, heat, 0.82, 0.05, 0.78, 0, 0, 0.36);
      for (let k = -2; k <= 2; k++) kit.box(f, dark, 0.03, 0.03, 0.7, k * 0.17, e * 0.035, 0.36);
    }
    const fl = mesh(new THREE.ConeGeometry(0.36, 3.8, 20, 1, true).rotateX(Math.PI / 2).translate(0, 0, 1.9), flameMat, nz, 0, 0, 0.75);
    fl.renderOrder = 30;
    mesh(new THREE.ConeGeometry(0.2, 2.5, 14, 1, true).rotateX(Math.PI / 2).translate(0, 0, 1.25), flameMat, fl).renderOrder = 31;
    for (const k of [0.7, 1.35, 2.0]) mesh(new THREE.SphereGeometry(0.17 - k * 0.03, 10, 8).scale(1, 1, 1.8), flameMat, fl, 0, 0, k).renderOrder = 32;
    fl.visible = false;
    parts.flames.push(fl);
    flames.push(fl);
    navAt.push(group(null, tip, sx * 0.66, 0.05, 0));
  }

  // ---- Gun arms: two miniguns on each -----------------------------------------------------
  const A = OSPREY.arm;
  for (const sx of SIDES) {
    // Shoulder on the flank.
    kit.cyl(exterior, dark, 0.3, 0.3, 0.5, sx * (A.x - 0.46), A.y, A.z, 'x', 24);
    kit.cyl(exterior, amber, 0.33, 0.33, 0.06, sx * (A.x - 0.2), A.y, A.z, 'x', 28);
    const arm = group(parts.arms, exterior, sx * A.x, A.y, A.z);
    kit.cyl(arm, accent, 0.27, 0.27, 0.26, 0, 0, 0, 'x', 24);
    kit.box(arm, paint, 0.2, A.len - 0.5, 0.4, 0, -(A.len - 0.3) / 2, 0);
    kit.rod(arm, chrome, 0.035, [0, -0.15, 0.24], [0, -(A.len - 0.42), 0.24]);
    kit.box(arm, dark, 0.23, 0.34, 0.24, 0, -0.42, 0.14);
    const mount = group(parts.mounts, arm, 0, -A.len, 0);
    for (const e of SIDES) kit.cyl(mount, dark, 0.24, 0.24, 0.12, 0, e * 0.26, 0, 'y', 24);
    kit.cyl(mount, amber, 0.255, 0.255, 0.03, 0, 0.19, 0, 'y', 24);
    const yaw = group(parts.yaws, mount);
    kit.box(yaw, accent, 0.09, 0.42, 0.3, 0, 0, 0.02);
    const pitch = group(parts.pitches, yaw);
    kit.cyl(pitch, steel, 0.06, 0.06, 0.62, 0, 0, 0, 'x', 12);
    for (const e of SIDES) {
      const x = e * 0.2, L = A.reach;
      kit.box(pitch, dark, 0.22, 0.26, 0.62, x, 0, 0.12);
      kit.box(pitch, accent, 0.24, 0.12, 0.34, x, 0.15, 0.2);
      kit.cyl(pitch, dark, 0.085, 0.085, 0.24, x, 0, 0.54, 'z', 14);
      kit.cyl(pitch, dark, 0.115, 0.115, 0.1, x, 0, -0.24, 'z', 16);
      const rot = group(parts.barrels, pitch, x, 0, 0);
      kit.cyl(rot, dark, 0.022, 0.022, L - 0.3, 0, 0, -(L + 0.24) / 2, 'z', 6);
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3;
        kit.cyl(rot, steel, 0.02, 0.022, L - 0.28, Math.cos(a) * 0.068, Math.sin(a) * 0.068, -(L + 0.28) / 2, 'z', 7);
      }
      for (const z of [0.55, 0.78, 0.97]) kit.cyl(rot, dark, 0.096, 0.096, 0.05, 0, 0, -L * z, 'z', 16);
    }
  }

  // ---- Missile pods --------------------------------------------------------------------------
  const pod = OSPREY.pod, missiles: THREE.Object3D[] = [];
  const podLen = 2.1, hingeZ = pod.z + podLen;
  const podOf = SIDES.map((sx) => {
    kit.box(exterior, dark, 0.3, 0.3, 0.5, sx * 1.42, pod.y - 0.12, hingeZ - 0.2);
    const p = group(parts.pods, exterior, sx * pod.x, pod.y - 0.2, hingeZ - 0.15);
    const z0 = -podLen + 0.15, c = z0 + podLen / 2;
    kit.box(p, accent, 0.68, 0.05, podLen, 0, 0.55, c);
    kit.box(p, accent, 0.68, 0.05, podLen, 0, -0.15, c);
    for (const e of [-1, 0, 1]) kit.box(p, e ? accent : dark, 0.05, 0.7, podLen, e * 0.315, 0.2, c);
    kit.box(p, dark, 0.62, 0.05, podLen, 0, 0.2, c);
    kit.box(p, dark, 0.66, 0.66, 0.06, 0, 0.2, 0.12);
    for (const e of [0.3, 0.75]) kit.box(p, dark, 0.71, 0.75, 0.07, 0, 0.2, z0 + podLen * e);
    kit.cyl(p, amber, 0.09, 0.09, 0.72, 0, -0.12, 0, 'x', 16);
    return p;
  });
  const mGeo = missileGeometry(), mMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.25 });
  mGeo.computeBoundingBox();
  // Seeker heads just inside the tube mouths.
  const nose = -mGeo.boundingBox!.min.z * 0.8;
  for (const r of LOADOUTS[OSPREY_ID].missile!.rails) {
    const p = podOf[r[0] < 0 ? 0 : 1];
    const m = mesh(mGeo, mMat, p, r[0] - p.position.x, r[1] - p.position.y, r[2] - p.position.z + nose - 0.1);
    m.scale.setScalar(0.8);
    missiles.push(m);
  }

  // ---- Tail --------------------------------------------------------------------------------
  kit.box(exterior, paint, 0.5, 0.75, 1.9, 0, 1.12, 7.9);
  const tp = group(parts.tailplane, exterior, 0, 1.52, 7.75);
  for (const sx of SIDES) kit.geo(tp, paint, wingGeometry(2.95, 1.7, 1.45, 0.12, sx), 0, 0, 0.35);
  const finH = 2.15;
  for (const sx of SIDES) {
    kit.cyl(tp, steel, 0.05, 0.05, 1.3, sx * 2.9, 0.06, 0.35, 'z', 12);
    for (const z of [-0.2, 0.9]) kit.cyl(tp, amber, 0.085, 0.085, 0.14, sx * 2.9, 0.06, z, 'z', 14);
    const fin = group(parts.fins, tp, sx * 2.9, 0.06, 0.35);
    kit.geo(fin, paint, plateGeo([[0, -0.8], [finH, -0.25], [finH, 0.55], [0, 0.42]], 0.1), 0, 0, 0, 0, 0, Math.PI / 2);
    kit.box(fin, dark, 0.12, 0.2, 0.9, 0, finH, 0.15);
    const rud = group(parts.rudders, fin, 0, 0.1, 0.45);
    kit.geo(rud, accent, plateGeo([[0, 0], [finH - 0.25, 0.12], [finH - 0.25, 0.5], [0, 0.42]], 0.07), 0, 0, 0, 0, 0, Math.PI / 2);
  }

  // ---- Windscreen armour ----------------------------------------------------------------------
  // Overlapping slats on the glass's own centre: stacked under the roof, or fanned down over the view.
  for (let k = 0; k < 3; k++) {
    const slat = group(parts.visor, exterior, 0, G.y, G.z), out = 1.03 + (2 - k) * 0.014;
    // A strip of a ball whose poles lie along X; its angle is measured forward from straight up.
    const g = new THREE.SphereGeometry(1, 8, 32, Math.PI + SLAT.from + k * SLAT.span, SLAT.span + 0.05, 0.2, Math.PI - 0.4).rotateZ(Math.PI / 2).scale(G.rx * out, G.r * out, G.r * out);
    kit.geo(slat, k === 1 ? accent : paint, g);
  }
  for (const sx of SIDES) kit.cyl(exterior, amber, 0.13, 0.13, 0.1, sx * (G.rx + 0.03), G.y, G.z, 'x', 20);

  // ---- Landing gear -----------------------------------------------------------------------------
  for (const p of OSPREY_HELI.gear.points) {
    const front = p[2] < 0, r = front ? 0.27 : 0.36;
    const top = front ? -1.15 : -0.95, wy = p[1] + r - top, lx = p[0] * 0.18;
    const leg = group(parts.legs, exterior, p[0] * 0.82, top, p[2]);
    kit.rod(leg, steel, 0.08, [0, 0, 0], [lx * 0.6, wy * 0.6, 0], 12);
    kit.rod(leg, chrome, 0.055, [lx * 0.5, wy * 0.5, 0], [lx, wy, 0], 10);
    kit.rod(leg, dark, 0.035, [0, 0, -0.4], [lx * 0.6, wy * 0.6, 0]);
    for (const e of [-0.14, 0.14]) {
      kit.cyl(leg, rubber, r, r, 0.17, lx + e, wy, 0, 'x', 22);
      kit.cyl(leg, steel, r * 0.5, r * 0.5, 0.19, lx + e, wy, 0, 'x', 14);
    }
  }

  // ---- Lights --------------------------------------------------------------------------------------
  const navLights = [0xff2a1a, 0x1aff4a, 0xffffff].map((c) => new THREE.MeshBasicMaterial({ color: c }));
  const bulb = new THREE.SphereGeometry(0.075, 10, 8);
  navAt.forEach((g, i) => mesh(bulb, navLights[i], g));
  mesh(bulb, navLights[2], exterior, 0, 1.3, 8.95);
  const beacon = new THREE.MeshBasicMaterial({ color: 0xff2010 });
  mesh(bulb, beacon, exterior, 0, H.y + 0.12, H.z);
  const landingLight = new THREE.SpotLight(0xfff2d8, 0, 260, 0.5, 0.55, 1.2);
  const n0 = stationAt(st, -7.4);
  landingLight.position.set(0, n0.y - n0.h - 0.1, -7.4);
  landingLight.target.position.set(0, -20, -34);
  root.add(landingLight, landingLight.target);

  const materials = finish(root, kit);
  const eye = new THREE.Vector3(...look.eye);
  let interior: Cockpit | null = null;
  return {
    kind: 'heli', root, exterior, shell, cockpit, ...noRotor(),
    eye, navLights, beacon, landingLight, exhaust: new THREE.Vector3(0, H.y + 0.2, H.z + 1.4), materials, missiles, flames,
    osprey: { parts, motion: newMotion(), blur: blurMat, flame: flameMat },
    // On the ground the gunner's sight stands on the roof, between the gun arms.
    sightEye: new THREE.Vector3(0, OSPREY.roof + 0.75, OSPREY.arm.z - 0.6),
    hideInside: [shell, ...parts.visor],
    updateCockpit: (f: CockpitFrame) => {
      if (!interior) {
        interior = new Cockpit({ eye, c: look.cockpit, analog: false, military: true, engines: d.engine.count > 1 ? 2 : 1 });
        cockpit.add(interior.group);
      }
      interior.update(f);
    },
    dispose: () => {
      interior?.dispose();
      root.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      for (const m of new Set<THREE.Material>([...materials, glass, blurMat, flameMat, beacon, ...navLights])) m.dispose();
      blurMat.map?.dispose();
    },
  };
}
