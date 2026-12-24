import * as THREE from 'three';
import { isTube, type ArmLook } from '../data/arms';
import { FIRE, roleIn, SQUAD } from '../data/squads';
import { kneels, present, type Soldier, type SquadSim } from '../game/squads';
import { TEAM_COLORS } from '../game/match';
import type { Engine } from './engine';
import { bodyGeometry, clothe, heldGeometry, HIP, KNEE, ROLES, type Role } from './soldierModel';

/** Seconds a soldier takes to go down. */
const FALL = 0.55;
/** What a soldier of each class in a squad carries. */
const SQUAD_ARMS: Record<Role, ArmLook> = { rifleman: 'rifle', medic: 'smg', engineer: 'rifle', marksman: 'marksman', gunner: 'machinegun' };
const LOOKS: ArmLook[] = ['rifle', 'smg', 'shotgun', 'marksman', 'machinegun', 'pistol', 'launcher', 'seeker'];

/**
 * The walk, worked out for each vertex. `gait` is the stride phase, how far the legs swing
 * (0 standing, about 0.5 walking, 1 running), how far down on one knee, and a number that
 * makes each soldier a little different. `act` is how far the rifle is up to the shoulder, how
 * high it points, and how far gone the soldier is (1: down, and limp; −1: sliding down a rope).
 * Arms and weapons (ARMED) carry a second set of corners, with the weapon in the shoulder.
 */
const MOVE = /* glsl */ `
attribute float limb;
attribute float badge;
attribute vec4 gait;
attribute vec3 act;
uniform float uTime;
#ifdef ARMED
attribute vec3 raised;
attribute vec3 raisedN;
#endif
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
  float limp = max(0.0, act.z), rope = max(0.0, -act.z), aim = act.x * (1.0 - limp) * (1.0 - rope);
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
    if (limb > 5.5) {
      turn(p, n, still * 0.55 * sin(uTime * 0.37 + id * 9.0) * sin(uTime * 0.23 + id * 4.0));
      // The cheek comes down on the stock, and the head follows the sights up and down.
      bend(p, n, aim * (act.y * 0.75 - 0.1), 1.52, 0.0);
      p.xy += aim * vec2(0.022, -0.012);
      p.z -= aim * 0.035;
      // Limp, the chin drops.
      bend(p, n, -0.35 * limp, 1.52, 0.0);
    } else if (limb > 4.5) {
      #ifdef ARMED
      // The weapon goes to the shoulder and points where the soldier looks. Limp, the arms drop.
      p = mix(p, raised, aim);
      n = normalize(mix(n, raisedN, aim));
      #endif
      bend(p, n, 0.05 * k * sin(ph * 2.0) * (1.0 - aim) - 0.06 * still * (0.5 + 0.5 * sin(uTime * 0.6 + id * 5.0)) + aim * act.y - 0.5 * limp, 1.42, 0.0);
      // Both hands up on the rope, one above the other.
      if (limb < 5.1) {
        bend(p, n, 1.95 * rope, 1.42, 0.0);
        p.x *= 1.0 - 0.7 * rope * smoothstep(1.5, 1.72, p.y);
        p.y += rope * (p.x > 0.0 ? 0.07 : -0.05) * smoothstep(1.5, 1.72, p.y);
      }
    } else {
      // Side on to the target, and into the weapon a little.
      turn(p, n, -0.55 * aim * smoothstep(0.98, 1.1, p.y));
    }
    // Shoulders swing against the hips; the whole upper body leans into a run.
    turn(p, n, 0.16 * k * sin(ph) * smoothstep(1.0, 1.4, p.y));
    bend(p, n, -(0.24 * k * k + 0.03 * k + 0.1 * kneel + 0.07 * aim), ${HIP.toFixed(2)}, 0.0);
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
  role: Role;
}

/** One shape of body or weapon, drawn for everyone who has it: one draw call, and one more for the shadows. */
class Batch {
  readonly mesh: THREE.InstancedMesh;
  private readonly sets: readonly [THREE.InstancedBufferAttribute, number][];
  private readonly gait: THREE.InstancedBufferAttribute;
  private readonly badge: THREE.InstancedBufferAttribute;
  private readonly act: THREE.InstancedBufferAttribute;

  constructor(scene: THREE.Object3D, readonly geo: THREE.BufferGeometry, mat: THREE.Material, depth: THREE.Material, private readonly room: number) {
    const set = (name: string, w: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(room * w), w).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, a);
      return a;
    };
    this.gait = set('gait', 4);
    this.act = set('act', 3);
    this.badge = set('teamColor', 3);
    this.mesh = new THREE.InstancedMesh(geo, mat, room);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.customDepthMaterial = depth;
    this.mesh.count = 0;
    this.mesh.visible = this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.sets = [[this.mesh.instanceMatrix, 16], [this.gait, 4], [this.badge, 3], [this.act, 3]];
    scene.add(this.mesh);
  }

  add(w: Placed): void {
    const n = this.mesh.count;
    if (n >= this.room) return;
    this.mesh.setMatrixAt(n, w.m);
    this.gait.setXYZW(n, w.phase, w.swing, w.kneel, w.look);
    this.act.setXYZ(n, w.aim, w.pitch, w.gone);
    this.badge.setXYZ(n, w.team.r, w.team.g, w.team.b);
    this.mesh.count = n + 1;
  }

  /** Send this frame's soldiers to the graphics card. */
  send(): void {
    const n = this.mesh.count;
    this.mesh.visible = n > 0;
    if (n) for (const [a, w] of this.sets) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * w);
      a.needsUpdate = true;
    }
  }
}

/** Where one soldier is and what they are doing, as the shader wants it (see MOVE). */
interface Placed {
  m: THREE.Matrix4;
  phase: number;
  swing: number;
  kneel: number;
  look: number;
  aim: number;
  pitch: number;
  gone: number;
  team: THREE.Color;
}

/** Draws every soldier: a batch for each class of body, and one for each weapon with the arms that hold it. */
export class SquadView {
  readonly bodies: Record<Role, Batch>;
  readonly held: Record<ArmLook, Batch>;
  private readonly room: number;
  private count = 0;
  /** How far down on one knee each soldier is (0–1), eased. */
  private knees = new WeakMap<Soldier, number>();
  /** How far up each one's rifle is, eased the same way. */
  private aims = new WeakMap<Soldier, number>();
  private at: Placed = { m: new THREE.Matrix4(), phase: 0, swing: 0, kneel: 0, look: 0, aim: 0, pitch: 0, gone: 0, team: new THREE.Color() };
  private q = new THREE.Quaternion();
  private p = new THREE.Vector3();
  private tip = new THREE.Quaternion();
  private side = new THREE.Vector3(1, 0, 0);
  private one = new THREE.Vector3(1, 1, 1);
  private up = new THREE.Vector3(0, 1, 0);
  private team = TEAM_COLORS.map((c) => new THREE.Color(c));
  /** Players on foot to draw besides the squads: filled afresh every frame. */
  readonly people: Figure[] = [];

  constructor(private engine: Engine, private sim: SquadSim, room = 16 * SQUAD.size + FIRE.maxBodies + 40) {
    this.room = room;
    const time = engine.timeUniform;
    // Defines tell the two programs apart; the rest is the same for both.
    const make = (defines: Record<string, string>) => {
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 });
      mat.defines = { ...mat.defines, ...defines };
      mat.onBeforeCompile = (sh) => {
        sh.uniforms.uTime = time;
        clothe(sh, 'gait.w');
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', `#include <common>\nattribute vec3 teamColor;\n${MOVE}`)
          .replace('#include <color_vertex>', '#include <color_vertex>\nvColor.rgb = stuff > 0.5 && stuff < 1.5 ? teamColor : vColor.rgb * (0.9 + 0.2 * fract(gait.w * 7.31));')
          .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvec3 posed = position;\nsoldier(posed, objectNormal);')
          .replace('#include <begin_vertex>', 'vec3 transformed = posed;');
      };
      const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
      depth.defines = { ...depth.defines, ...defines };
      depth.onBeforeCompile = (sh) => {
        sh.uniforms.uTime = time;
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', `#include <common>\n${MOVE}`)
          // Legs are thinner than the shadow map can hold: a stouter pair casts, so the shadow meets the feet.
          .replace('#include <begin_vertex>', 'vec3 transformed = position;\nif (limb > 0.5 && limb < 4.5) { float ax = transformed.x < 0.0 ? -0.1 : 0.1; transformed.xz = vec2(ax + (transformed.x - ax) * 2.0, transformed.z * 1.7); }\nvec3 unused = vec3(0.0, 1.0, 0.0);\nsoldier(transformed, unused);');
      };
      return [mat, depth] as const;
    };
    const body = make({}), arms = make({ ARMED: '' });
    const each = <K extends string>(keys: readonly K[], of: (k: K) => Batch) => Object.fromEntries(keys.map((k) => [k, of(k)])) as Record<K, Batch>;
    this.bodies = each(ROLES, (r) => new Batch(engine.scene, bodyGeometry(r), ...body, room));
    this.held = each(LOOKS, (l) => new Batch(engine.scene, heldGeometry(l), ...arms, room));
  }

  private *batches(): Iterable<Batch> {
    yield* Object.values(this.bodies);
    yield* Object.values(this.held);
  }

  /** The soldier in `at`, standing at `p` and turned to `q`. */
  private draw(role: Role, arm: ArmLook, team: 0 | 1): void {
    this.at.m.compose(this.p, this.q, this.one);
    this.at.team = this.team[team];
    this.bodies[role].add(this.at);
    this.held[arm].add(this.at);
    this.count++;
  }

  /** Place everyone within sight of the camera (world position). */
  update(dt: number, cam: { x: number; y: number; z: number }): void {
    this.count = 0;
    for (const b of this.batches()) b.mesh.count = 0;
    const ease = Math.min(1, dt * 3.5), A = this.at;
    for (const s of this.sim.squads) {
      if (Math.hypot(s.x - cam.x, s.y - cam.y, s.z - cam.z) > SQUAD.drawRange) continue;
      for (let k = 0; k < s.soldiers.length && this.count < this.room; k++) {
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
        this.engine.toScene(m.x, m.y, m.z, this.p);
        this.q.setFromAxisAngle(this.up, -m.heading);
        A.phase = m.phase;
        A.swing = m.speed <= SQUAD.walk ? (m.speed / SQUAD.walk) * 0.55 : 0.55 + Math.min(0.45, ((m.speed - SQUAD.walk) / (SQUAD.run - SQUAD.walk)) * 0.45);
        A.kneel = kneel;
        A.look = ((s.id * 13 + k * 5) % 32) / 32;
        A.aim = aim;
        A.pitch = t ? Math.max(-0.5, Math.min(1.2, Math.atan2(t.y - m.y - FIRE.eye, Math.hypot(t.x - m.x, t.z - m.z)))) : 0;
        A.gone = s.roped & (1 << k) ? -1 : 0;
        const role = roleIn(k);
        this.draw(role, SQUAD_ARMS[role], s.team);
      }
    }
    // Those who fell: over in a moment, still for a while, then gone into the ground.
    for (const f of this.sim.fallen) {
      if (this.count >= this.room) break;
      if (Math.hypot(f.x - cam.x, f.y - cam.y, f.z - cam.z) > SQUAD.drawRange) continue;
      const u = Math.min(1, f.age / FALL), go = u * u, slide = 1 - (1 - u) * (1 - u);
      const sink = Math.max(0, f.age - (FIRE.bodyTime - 4)) * 0.12;
      const above = Math.max(0, f.drop - 4.9 * f.age * f.age);
      this.engine.toScene(f.x + f.dx * slide, f.y + above + 0.17 * go - sink, f.z + f.dz * slide, this.p);
      this.q.setFromAxisAngle(this.up, -f.heading).multiply(this.tip.setFromAxisAngle(this.side, f.way * go * (Math.PI / 2 - Math.atan2(f.slope, 1.7))));
      Object.assign(A, { phase: f.phase, swing: 0, kneel: 0, look: f.look, aim: 0, pitch: 0, gone: u });
      const role = roleIn(f.k);
      this.draw(role, SQUAD_ARMS[role], f.team);
    }
    this.players(cam);
    for (const b of this.batches()) b.send();
  }

  /** The players on foot, after the squads. */
  private players(cam: { x: number; y: number; z: number }): void {
    const A = this.at;
    for (const f of this.people) {
      if (this.count >= this.room) break;
      if (Math.hypot(f.x - cam.x, f.y - cam.y, f.z - cam.z) > SQUAD.drawRange * 1.6) continue;
      // Two standing on one spot (a crowded start) would see the inside of each other's heads.
      if (Math.hypot(f.x - cam.x, f.z - cam.z) < 0.5 && Math.abs(f.y + 1 - cam.y) < 1.2) continue;
      const u = f.dead < 0 ? 0 : Math.min(1, f.dead / FALL), go = u * u;
      this.engine.toScene(f.x, f.y + 0.17 * go, f.z, this.p);
      this.q.setFromAxisAngle(this.up, -f.heading);
      if (u > 0) this.q.multiply(this.tip.setFromAxisAngle(this.side, (go * Math.PI) / 2));
      const v = f.speed, swing = v < 0.2 ? 0 : v <= 3.6 ? (v / 3.6) * 0.6 : 0.6 + Math.min(0.4, ((v - 3.6) / 2.8) * 0.4);
      A.phase = f.phase;
      A.swing = swing * (1 - 0.6 * f.kneel);
      A.kneel = f.kneel;
      A.look = f.look;
      // A launcher stays on the shoulder.
      A.aim = isTube(f.arm) ? 1 : f.aim;
      A.pitch = f.pitch;
      A.gone = u > 0 ? u : f.roped ? -1 : 0;
      this.draw(f.role, f.arm, f.team);
    }
  }
}
