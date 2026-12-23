import * as THREE from 'three';
import { isTube, type ArmLook } from '../data/arms';
import { FIRE, SQUAD } from '../data/squads';
import { kneels, present, type Soldier, type SquadSim } from '../game/squads';
import { TEAM_COLORS } from '../game/match';
import { armModel } from './armModels';
import type { Engine } from './engine';
import { merge, paint } from './ordnance';

/** Parts of a soldier the shader moves. */
const enum Limb {
  Body = 0,
  ThighL = 1,
  ThighR = 2,
  ShinL = 3,
  ShinR = 4,
  /** Arms and rifle, held together. */
  Arms = 5,
  Head = 6,
  /** The rifle: with the arms, but slung on the chest when they need both hands. */
  Gun = 5.25,
}

const C = {
  cloth: 0x6d6a4c,
  clothDark: 0x575640,
  vest: 0x4b4d36,
  pouch: 0x5b5940,
  boot: 0x2b2620,
  glove: 0x33342c,
  skin: 0xa97f60,
  helmet: 0x5f6047,
  strap: 0x2d2f28,
  gun: 0x1d1f21,
  gunTan: 0x7b6a4a,
  team: 0xffffff,
};

const HIP = 0.93, KNEE = 0.5;
/** Seconds a soldier takes to go down. */
const FALL = 0.55;

/** Other guns are the rifle drawn longer or shorter, and thicker or thinner. */
const SHAPES: [look: ArmLook, length: number, girth: number][] = [['smg', 0.66, 0.95], ['shotgun', 1.12, 0.88], ['marksman', 1.32, 1], ['machinegun', 1.2, 1.5], ['pistol', 0.4, 0.72]];
/** Where the rifle hangs on the figure, and the way it points. */
const GUN_AT = new THREE.Vector3(0.03, 1.21, -0.28), GUN_TILT = -0.22, GUN_YAW = 0.62;
const GUN_WAY = new THREE.Vector3(0, 0, -1).applyAxisAngle(new THREE.Vector3(1, 0, 0), GUN_TILT).applyAxisAngle(new THREE.Vector3(0, 1, 0), GUN_YAW);
const glsl = (v: THREE.Vector3) => `vec3(${v.toArray().map((q) => q.toFixed(4)).join(', ')})`;
const GUN_AT_GLSL = glsl(GUN_AT), GUN_WAY_GLSL = glsl(GUN_WAY);
const GUNS_GLSL = SHAPES.map(([, l, g], i) => (i < SHAPES.length - 1 ? `kind < ${(i + 2.5).toFixed(1)} ? ` : '') + `vec2(${l.toFixed(2)}, ${g.toFixed(2)})`).join(' : ');

/** The figure with another gun in its hands, for the hangar. */
export function arm(geo: THREE.BufferGeometry, look: ArmLook): void {
  const s = SHAPES.find((q) => q[0] === look), pos = geo.attributes.position, limb = geo.attributes.limb, v = new THREE.Vector3();
  if (!s) return;
  for (let i = 0; i < pos.count; i++) {
    if (limb.getX(i) !== Limb.Gun) continue;
    v.fromBufferAttribute(pos, i).sub(GUN_AT);
    const k = v.dot(GUN_WAY);
    v.addScaledVector(GUN_WAY, -k).multiplyScalar(s[2]).addScaledVector(GUN_WAY, k * s[1]).add(GUN_AT);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
}

/** One soldier, 1.8 m tall, facing −z, rifle across the chest. About 700 triangles. */
export function soldierGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const put = (g: THREE.BufferGeometry, col: number, limb: Limb, team = 0) => {
    const p = paint(g, col), n = p.attributes.position.count;
    p.setAttribute('limb', new THREE.BufferAttribute(new Float32Array(n).fill(limb), 1));
    p.setAttribute('badge', new THREE.BufferAttribute(new Float32Array(n).fill(team), 1));
    parts.push(p);
  };
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, rz = 0, ry = 0) =>
    new THREE.BoxGeometry(w, h, d).rotateX(rx).rotateZ(rz).rotateY(ry).translate(x, y, z);
  /** A rounded limb between two points. */
  const limb = (r0: number, r1: number, a: [number, number, number], b: [number, number, number]) => {
    const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A);
    const g = new THREE.CylinderGeometry(r1, r0, d.length(), 7);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
    return g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2);
  };

  for (const s of [-1, 1]) {
    const thigh = s < 0 ? Limb.ThighL : Limb.ThighR, shin = s < 0 ? Limb.ShinL : Limb.ShinR;
    put(limb(0.075, 0.1, [s * 0.1, KNEE, 0], [s * 0.1, HIP + 0.02, 0]), C.cloth, thigh);
    put(box(0.05, 0.16, 0.13, s * 0.205, 0.72, 0), C.pouch, thigh);
    put(limb(0.055, 0.075, [s * 0.1, 0.14, 0.01], [s * 0.1, KNEE + 0.02, 0]), C.clothDark, shin);
    put(box(0.13, 0.13, 0.06, s * 0.1, KNEE, -0.075), C.pouch, shin);
    put(box(0.11, 0.17, 0.13, s * 0.1, 0.12, 0.01), C.boot, shin);
    put(box(0.115, 0.085, 0.29, s * 0.1, 0.043, -0.055), C.boot, shin);
  }
  // Hips, chest, plate carrier, pouches, pack and radio aerial.
  put(new THREE.CylinderGeometry(0.17, 0.165, 0.2, 9).scale(1, 1, 0.72).translate(0, 0.98, 0), C.cloth, Limb.Body);
  put(new THREE.CylinderGeometry(0.21, 0.165, 0.42, 9).scale(1, 1, 0.66).translate(0, 1.27, 0), C.cloth, Limb.Body);
  put(box(0.37, 0.36, 0.29, 0, 1.28, 0), C.vest, Limb.Body);
  for (const x of [-0.12, 0, 0.12]) put(box(0.1, 0.15, 0.06, x, 1.17, -0.17), C.pouch, Limb.Body);
  put(box(0.3, 0.38, 0.15, 0, 1.3, 0.21), C.clothDark, Limb.Body);
  put(box(0.24, 0.1, 0.1, 0, 1.12, 0.23), C.pouch, Limb.Body);
  put(box(0.38, 0.055, 0.31, 0, 1.045, 0), C.strap, Limb.Body);
  put(limb(0.006, 0.004, [0.12, 1.45, 0.24], [0.15, 1.98, 0.27]), C.strap, Limb.Body);
  put(new THREE.CylinderGeometry(0.055, 0.065, 0.1, 7).translate(0, 1.49, 0), C.skin, Limb.Body);
  // Head: face, helmet with a brim, goggles pushed up, chin strap; a band in the team's colour.
  put(new THREE.SphereGeometry(0.095, 9, 7).scale(0.92, 1.18, 1).translate(0, 1.61, -0.012), C.skin, Limb.Head);
  put(new THREE.SphereGeometry(0.133, 11, 6, 0, Math.PI * 2, 0, Math.PI * 0.56).scale(0.95, 1.02, 1.1).translate(0, 1.655, 0.004), C.helmet, Limb.Head);
  put(box(0.2, 0.018, 0.07, 0, 1.672, -0.135, 0.25), C.helmet, Limb.Head);
  put(box(0.17, 0.05, 0.03, 0, 1.722, -0.128, -0.35), C.strap, Limb.Head);
  put(new THREE.CylinderGeometry(0.1335, 0.1365, 0.03, 11, 1, true).scale(0.955, 1, 1.105).translate(0, 1.665, 0.004), C.team, Limb.Head, 1);
  // Arms round the rifle: right hand on the grip, left out along the barrel.
  const sR: [number, number, number] = [0.225, 1.43, 0], eR: [number, number, number] = [0.29, 1.17, -0.06], hR: [number, number, number] = [0.11, 1.17, -0.25];
  const sL: [number, number, number] = [-0.225, 1.43, 0], eL: [number, number, number] = [-0.25, 1.16, -0.16], hL: [number, number, number] = [-0.12, 1.2, -0.39];
  for (const [a, b, h] of [[sR, eR, hR], [sL, eL, hL]] as const) {
    put(new THREE.SphereGeometry(0.075, 7, 5).translate(a[0], a[1], a[2]), C.cloth, Limb.Arms);
    put(limb(0.05, 0.065, [...b], [...a]), C.cloth, Limb.Arms);
    put(limb(0.04, 0.05, [...h], [...b]), C.clothDark, Limb.Arms);
    put(new THREE.SphereGeometry(0.047, 6, 5).translate(h[0], h[1], h[2]), C.glove, Limb.Arms);
    put(new THREE.CylinderGeometry(0.069, 0.066, 0.06, 7, 1, true).rotateZ(a[0] > 0 ? 0.24 : -0.1).translate(a[0] * 1.09, 1.34, -0.03), C.team, Limb.Arms, 1);
  }
  // The rifle points forward and down to the left: butt by the right shoulder.
  const gun = (g: THREE.BufferGeometry, col: number) => put(g.rotateX(GUN_TILT).rotateY(GUN_YAW).translate(GUN_AT.x, GUN_AT.y, GUN_AT.z), col, Limb.Gun);
  gun(box(0.045, 0.08, 0.34, 0, 0, 0), C.gun);
  gun(box(0.04, 0.1, 0.2, 0, -0.02, 0.26), C.gun);
  gun(box(0.05, 0.06, 0.24, 0, 0.005, -0.28), C.gunTan);
  gun(new THREE.CylinderGeometry(0.011, 0.011, 0.24, 6).rotateX(Math.PI / 2).translate(0, 0.01, -0.5), C.gun);
  gun(box(0.03, 0.17, 0.065, 0, -0.11, -0.07, 0.25), C.gun);
  gun(box(0.04, 0.05, 0.12, 0, 0.07, -0.02), C.gun);
  return merge(parts);
}

/**
 * The walk, worked out for each vertex. `gait` is the stride phase, how far the legs swing
 * (0 standing, about 0.5 walking, 1 running), how far down on one knee, and a number that
 * makes each soldier a little different. `act` is how far the rifle is up to the shoulder, how
 * high it points, and how far gone the soldier is (1: down, and limp; −1: sliding down a rope).
 * With 2 added to the first, a launcher is on the shoulder instead of the rifle (drawn apart);
 * with 4 and more, the gun is another one (SHAPES).
 */
const MOVE = /* glsl */ `
attribute float limb;
attribute float badge;
attribute vec4 gait;
attribute vec3 act;
uniform float uTime;
void bend(inout vec3 p, inout vec3 n, float a, float y, float z) {
  float c = cos(a), s = sin(a);
  p.yz = vec2(y, z) + mat2(c, s, -s, c) * (p.yz - vec2(y, z));
  n.yz = mat2(c, s, -s, c) * n.yz;
}
void turn(inout vec3 p, inout vec3 n, float a) {
  float c = cos(a), s = sin(a);
  p.xz = mat2(c, -s, s, c) * p.xz;
  n.xz = mat2(c, -s, s, c) * n.xz;
}
void soldier(inout vec3 p, inout vec3 n) {
  float ph = gait.x, k = gait.y, kneel = gait.z, id = gait.w;
  float limp = max(0.0, act.z), rope = max(0.0, -act.z), kind = floor(act.x * 0.5), aim = (act.x - 2.0 * kind) * (1.0 - limp);
  if (kind > 0.5 && limb > 5.1 && limb < 5.5) {
    // Another gun than the rifle: longer or shorter, slimmer or stouter. On the shoulder: none in the hands.
    vec2 g = kind < 1.5 ? vec2(0.0) : ${GUNS_GLSL};
    vec3 o = ${GUN_AT_GLSL}, d = ${GUN_WAY_GLSL};
    float s = dot(p - o, d);
    p = o + (p - o - d * s) * g.y + d * s * g.x;
  }
  float still = (1.0 - min(1.0, k * 3.0)) * (1.0 - max(max(limp, rope), aim));
  if (limb > 0.5 && limb < 4.5) {
    bool right = limb > 3.5 || (limb > 1.5 && limb < 2.5);
    float a = ph + (right ? 3.14159 : 0.0);
    // The knee folds as the leg comes forward, and straightens to take the weight.
    float fold = k * (0.35 + 1.05 * max(0.0, cos(a + 0.35)));
    float hip = k * 0.72 * sin(a) + k * 0.12;
    hip = mix(hip, right ? -0.12 : 1.42, kneel);
    fold = mix(fold, right ? 1.42 : 1.42, kneel);
    // Down: one leg a little drawn up, the other straight.
    hip = mix(hip, right ? 0.05 : 0.38 + 0.2 * id, limp);
    fold = mix(fold, right ? 0.12 : 0.75, limp);
    // On a rope: knees up, boots together round it.
    hip = mix(hip, 0.95 + 0.12 * id, rope);
    fold = mix(fold, 0.95, rope);
    if (limb > 2.5) bend(p, n, -fold, ${KNEE.toFixed(2)}, 0.0);
    bend(p, n, hip, ${HIP.toFixed(2)}, 0.0);
    p.x *= 1.0 - 0.45 * rope * smoothstep(0.1, 0.5, -p.z);
  } else {
    if (limb > 5.5) turn(p, n, still * 0.55 * sin(uTime * 0.37 + id * 9.0) * sin(uTime * 0.23 + id * 4.0));
    if (limb > 4.5 && limb < 5.5) bend(p, n, 0.05 * k * sin(ph * 2.0) - 0.06 * still * (0.5 + 0.5 * sin(uTime * 0.6 + id * 5.0)), 1.42, 0.0);
    if (limb > 4.5 && limb < 5.5) {
      // Rifle to the shoulder: the muzzle comes up level, then to the target. Limp, the arms drop.
      bend(p, n, aim * (0.2 + act.y) - 0.5 * limp, 1.42, 0.0);
      p.y += aim * 0.17 * smoothstep(0.02, 0.22, -p.z);
      // Both hands up on the rope, one above the other.
      if (limb < 5.1) {
        bend(p, n, 1.95 * rope, 1.42, 0.0);
        p.x *= 1.0 - 0.7 * rope * smoothstep(1.5, 1.72, p.y);
        p.y += rope * (p.x > 0.0 ? 0.07 : -0.05) * smoothstep(1.5, 1.72, p.y);
      }
    }
    // Side on to the target, looking along the barrel.
    if (limb < 5.5) turn(p, n, -0.62 * aim * smoothstep(0.95, 1.2, p.y));
    else p.z -= aim * 0.03;
    // Shoulders swing against the hips; the whole upper body leans into a run.
    turn(p, n, 0.16 * k * sin(ph) * smoothstep(1.0, 1.4, p.y));
    bend(p, n, -(0.24 * k * k + 0.03 * k + 0.1 * kneel), ${HIP.toFixed(2)}, 0.0);
    p.y += still * 0.005 * sin(uTime * 1.7 + id * 7.0) * smoothstep(1.1, 1.4, p.y);
  }
  p.y += k * (0.045 * abs(sin(ph)) - 0.055) - 0.43 * kneel;
}
`;

/** A player on foot, as others (or their own camera behind them) see them. Heights are of the feet. */
export interface Figure {
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch: number;
  phase: number;
  /** Over the ground, m/s. */
  speed: number;
  kneel: number;
  /** Rifle or launcher up, 0 to 1. */
  aim: number;
  roped: boolean;
  /** Seconds since they fell, or −1 alive. */
  dead: number;
  team: 0 | 1;
  look: number;
  arm: ArmLook;
}

/** Launchers in the players' hands, at most. */
const TUBES = 40;

/** Draws every squad's soldiers: one mesh, one draw call (and one more for their shadows). */
export class SquadView {
  readonly mesh: THREE.InstancedMesh;
  private gait: THREE.InstancedBufferAttribute;
  private badge: THREE.InstancedBufferAttribute;
  private act: THREE.InstancedBufferAttribute;
  private room: number;
  /** How far down on one knee each soldier is (0–1), eased. */
  private knees = new WeakMap<Soldier, number>();
  /** How far up each one's rifle is, eased the same way. */
  private aims = new WeakMap<Soldier, number>();
  private geo = soldierGeometry();
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private p = new THREE.Vector3();
  private tip = new THREE.Quaternion();
  private side = new THREE.Vector3(1, 0, 0);
  private one = new THREE.Vector3(1, 1, 1);
  private up = new THREE.Vector3(0, 1, 0);
  private team = TEAM_COLORS.map((c) => new THREE.Color(c));
  /** Players on foot to draw besides the squads: filled afresh every frame. */
  readonly people: Figure[] = [];
  private readonly tubes: Record<'launcher' | 'seeker', THREE.InstancedMesh>;

  constructor(private engine: Engine, private sim: SquadSim, room = 16 * SQUAD.size + FIRE.maxBodies + 40) {
    this.room = room;
    const time = engine.timeUniform;
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = time;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>\nattribute vec3 teamColor;\n${MOVE}`)
        .replace('#include <color_vertex>', '#include <color_vertex>\nvColor.rgb = badge > 0.5 ? teamColor : vColor.rgb * (0.88 + 0.24 * fract(gait.w * 7.31));')
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvec3 posed = position;\nsoldier(posed, objectNormal);')
        .replace('#include <begin_vertex>', 'vec3 transformed = posed;');
    };
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    depth.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = time;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>\n${MOVE}`)
        // Legs are thinner than the shadow map can hold: a stouter pair casts, so the shadow meets the feet.
        .replace('#include <begin_vertex>', 'vec3 transformed = position;\nif (limb > 0.5 && limb < 4.5) { float ax = transformed.x < 0.0 ? -0.1 : 0.1; transformed.xz = vec2(ax + (transformed.x - ax) * 2.0, transformed.z * 1.7); }\nvec3 unused = vec3(0.0, 1.0, 0.0);\nsoldier(transformed, unused);');
    };
    this.gait = new THREE.InstancedBufferAttribute(new Float32Array(room * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.badge = new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.act = new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('gait', this.gait);
    this.geo.setAttribute('act', this.act);
    this.geo.setAttribute('teamColor', this.badge);
    this.mesh = new THREE.InstancedMesh(this.geo, mat, room);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.customDepthMaterial = depth;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    engine.scene.add(this.mesh);
    const metal = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.2 });
    const tube = (look: ArmLook) => {
      const t = new THREE.InstancedMesh(armModel(look).body, metal, TUBES);
      t.count = 0;
      t.frustumCulled = false;
      t.castShadow = t.receiveShadow = true;
      engine.scene.add(t);
      return t;
    };
    this.tubes = { launcher: tube('launcher'), seeker: tube('seeker') };
  }

  /** Place everyone within sight of the camera (world position). */
  update(dt: number, cam: { x: number; y: number; z: number }): void {
    let n = 0;
    const ease = Math.min(1, dt * 3.5);
    for (const s of this.sim.squads) {
      if (Math.hypot(s.x - cam.x, s.y - cam.y, s.z - cam.z) > SQUAD.drawRange) continue;
      for (let k = 0; k < s.soldiers.length && n < this.room; k++) {
        if (!(present(s) & (1 << k))) continue;
        const m = s.soldiers[k];
        const want = kneels(s, k) ? 1 : 0;
        let kneel = this.knees.get(m) ?? want;
        kneel += (want - kneel) * (want ? ease : Math.min(1, dt * 8));
        this.knees.set(m, kneel);
        const t = s.target, up = t && m.speed < 0.3 ? 1 : 0;
        let aim = this.aims.get(m) ?? up;
        aim += (up - aim) * Math.min(1, dt * 6);
        this.aims.set(m, aim);
        const pitch = t ? Math.max(-0.5, Math.min(1.2, Math.atan2(t.y - m.y - FIRE.eye, Math.hypot(t.x - m.x, t.z - m.z)))) : 0;
        this.act.setXYZ(n, aim, pitch, s.roped & (1 << k) ? -1 : 0);
        this.engine.toScene(m.x, m.y, m.z, this.p);
        this.q.setFromAxisAngle(this.up, -m.heading);
        this.mesh.setMatrixAt(n, this.m.compose(this.p, this.q, this.one));
        const swing = m.speed <= SQUAD.walk ? (m.speed / SQUAD.walk) * 0.55 : 0.55 + Math.min(0.45, ((m.speed - SQUAD.walk) / (SQUAD.run - SQUAD.walk)) * 0.45);
        this.gait.setXYZW(n, m.phase, swing, kneel, ((s.id * 13 + k * 5) % 32) / 32);
        const c = this.team[s.team];
        this.badge.setXYZ(n, c.r, c.g, c.b);
        n++;
      }
    }
    // Those who fell: over in a moment, still for a while, then gone into the ground.
    for (const f of this.sim.fallen) {
      if (n >= this.room) break;
      if (Math.hypot(f.x - cam.x, f.y - cam.y, f.z - cam.z) > SQUAD.drawRange) continue;
      const u = Math.min(1, f.age / FALL), go = u * u, slide = 1 - (1 - u) * (1 - u);
      const sink = Math.max(0, f.age - (FIRE.bodyTime - 4)) * 0.12;
      const above = Math.max(0, f.drop - 4.9 * f.age * f.age);
      this.engine.toScene(f.x + f.dx * slide, f.y + above + 0.17 * go - sink, f.z + f.dz * slide, this.p);
      this.q.setFromAxisAngle(this.up, -f.heading).multiply(this.tip.setFromAxisAngle(this.side, f.way * go * (Math.PI / 2 - Math.atan2(f.slope, 1.7))));
      this.mesh.setMatrixAt(n, this.m.compose(this.p, this.q, this.one));
      this.gait.setXYZW(n, f.phase, 0, 0, f.look);
      this.act.setXYZ(n, 0, 0, u);
      const c = this.team[f.team];
      this.badge.setXYZ(n, c.r, c.g, c.b);
      n++;
    }
    n = this.players(n, cam);
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    if (!n) return;
    for (const [a, w] of [[this.mesh.instanceMatrix, 16], [this.gait, 4], [this.badge, 3], [this.act, 3]] as const) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * w);
      a.needsUpdate = true;
    }
  }

  /** The players on foot, after the squads. */
  private players(n: number, cam: { x: number; y: number; z: number }): number {
    const T = this.tubes;
    T.launcher.count = T.seeker.count = 0;
    for (const f of this.people) {
      if (n >= this.room) break;
      if (Math.hypot(f.x - cam.x, f.y - cam.y, f.z - cam.z) > SQUAD.drawRange * 1.6) continue;
      const u = f.dead < 0 ? 0 : Math.min(1, f.dead / FALL), go = u * u;
      this.engine.toScene(f.x, f.y + 0.17 * go, f.z, this.p);
      this.q.setFromAxisAngle(this.up, -f.heading);
      if (u > 0) this.q.multiply(this.tip.setFromAxisAngle(this.side, (go * Math.PI) / 2));
      this.mesh.setMatrixAt(n, this.m.compose(this.p, this.q, this.one));
      const v = f.speed, swing = v < 0.2 ? 0 : v <= 3.6 ? (v / 3.6) * 0.6 : 0.6 + Math.min(0.4, ((v - 3.6) / 2.8) * 0.4);
      this.gait.setXYZW(n, f.phase, swing * (1 - 0.6 * f.kneel), f.kneel, f.look);
      const heavy = isTube(f.arm), aim = heavy ? 1 : f.aim, other = SHAPES.findIndex((q) => q[0] === f.arm);
      this.act.setXYZ(n, heavy ? 2 + aim : other < 0 ? aim : 4 + 2 * other + aim, f.pitch, u > 0 ? u : f.roped ? -1 : 0);
      const c = this.team[f.team];
      this.badge.setXYZ(n, c.r, c.g, c.b);
      n++;
      if (!heavy || u > 0 || f.roped) continue;
      const t = f.arm === 'launcher' ? T.launcher : T.seeker;
      if (t.count >= TUBES) continue;
      // On the right shoulder, pointing where they look.
      this.p.add(this.v.set(0.19, 1.52 - 0.43 * f.kneel, -0.02).applyQuaternion(this.q));
      this.q.multiply(this.tip.setFromAxisAngle(this.side, f.pitch));
      t.setMatrixAt(t.count++, this.m.compose(this.p, this.q, this.one));
    }
    for (const t of [T.launcher, T.seeker]) {
      t.visible = t.count > 0;
      if (t.count) t.instanceMatrix.needsUpdate = true;
    }
    return n;
  }
  private readonly v = new THREE.Vector3();
}
