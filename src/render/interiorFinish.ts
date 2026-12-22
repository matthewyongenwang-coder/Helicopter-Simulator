import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { NOISE_GLSL, noiseUniforms } from './noise';

/** What a surface inside a vehicle is made of: how it is grained, worn and scuffed. */
export type Finish = 'paint' | 'fabric' | 'rubber' | 'metal' | 'floor';

/** The shape of a cabin, in the interior group's axes: what is in shade, and where its light comes from. */
export interface CabinShape {
  floor: number;
  /** Height of the glareshield or window sill: above it, daylight. */
  sill: number;
  /** Middle of the instrument panel, and half its width. */
  panel: THREE.Vector3;
  half: number;
  /** The pilot's eye. */
  eye: THREE.Vector3;
}

const GRAIN: Record<Finish, string> = {
  // Crinkle-finish paint, rubbed shiny and chipped to primer where hands and boots go.
  paint: `
    grain = texture2D(uRelief, uv * 9.0);
    amount = 0.02;
    float rub = smoothstep(0.6, 0.85, wear.r * 0.6 + wear.g * 0.4);
    float chip = smoothstep(0.815, 0.85, wear.g * 0.45 + texture2D(uNoise, uv * 2.3).b * 0.55) * near;
    tone *= 0.9 + 0.2 * wear.b;
    tone = mix(tone, tone * 1.35 + 0.012, rub * 0.45);
    tone = mix(tone, vec3(0.2, 0.2, 0.19), chip * 0.6);
    roughnessFactor = mix(roughnessFactor, 0.42, rub * 0.6);`,
  // Woven cloth: over and under threads, faded where it is sat on.
  fabric: `
    grain = texture2D(uRelief, uv * 11.0);
    amount = 0.03;
    float weave = sin(uv.x * 2600.0) * sin(uv.y * 2600.0);
    tone *= (0.82 + 0.36 * wear.r) * (1.0 + 0.16 * weave * near);`,
  rubber: `
    grain = texture2D(uRelief, uv * 21.0);
    amount = 0.022;
    tone *= 0.85 + 0.35 * wear.g;
    roughnessFactor *= 0.9 + 0.12 * wear.r;`,
  metal: `
    // Brushed along its length.
    grain = texture2D(uRelief, uv * vec2(2.0, 40.0));
    amount = 0.03;
    tone *= 0.84 + 0.3 * grain.b;
    roughnessFactor *= 0.8 + 0.5 * wear.b;`,
  floor: `
    grain = texture2D(uRelief, uv * 3.0);
    amount = 0.08;
    // Dust and boot scuffs.
    tone = mix(tone, vec3(0.13, 0.115, 0.09), 0.35 * smoothstep(0.45, 0.75, wear.r * 0.6 + grain.b * 0.4));`,
};

/**
 * The look of a cabin's inside, shared by every cockpit and crew compartment. Surfaces get their
 * grain and wear; shade gathers low down and under the glareshield; and at night the displays
 * throw their glow over the seats and consoles, with a dim floodlight from the roof. All of it is
 * worked out in the surface shader, so it costs no extra lights.
 */
export class InteriorFinish {
  private u: Record<string, THREE.IUniform>;
  private frame = -1;

  constructor(private root: THREE.Object3D, shape: CabinShape) {
    this.u = {
      ...noiseUniforms(),
      uCabin: { value: new THREE.Matrix4() },
      uShade: { value: new THREE.Vector4(shape.floor, shape.sill, shape.panel.z, shape.half) },
      uPanel: { value: shape.panel },
      uEyeAt: { value: shape.eye },
      uScreens: { value: new THREE.Color(0, 0, 0) },
      uFlood: { value: new THREE.Color(0, 0, 0) },
    };
  }

  /** Give a material its finish. Call before it is first drawn. */
  apply(mat: THREE.MeshStandardMaterial, finish: Finish): void {
    const before = mat.onBeforeCompile, key = mat.customProgramCacheKey();
    mat.onBeforeCompile = (sh, renderer) => {
      before.call(mat, sh, renderer);
      Object.assign(sh.uniforms, this.u);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform mat4 uCabin;\nvarying vec3 vIn;\nvarying vec3 vInN;')
        .replace('#include <project_vertex>', '#include <project_vertex>\n{ mat4 toCabin = uCabin * modelMatrix; vIn = (toCabin * vec4(transformed, 1.0)).xyz; vInN = mat3(toCabin) * objectNormal; }');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\n${NOISE_GLSL}\nuniform vec4 uShade;\nuniform vec3 uPanel, uEyeAt, uScreens, uFlood;\nvarying vec3 vIn;\nvarying vec3 vInN;\nfloat cabinShade = 1.0;`)
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          {
            vec3 cn = normalize(vInN) * faceDirection, an = abs(cn);
            vec2 uv = an.y > an.x && an.y > an.z ? vIn.xz : an.x > an.z ? vIn.zy : vIn.xy;
            vec4 wear = texture2D(uNoise, uv * 0.52 + 0.37), grain;
            float amount, near = smoothstep(1.5, 0.4, length(vViewPosition));
            vec3 tone = diffuseColor.rgb;
            ${GRAIN[finish]}
            // Real cabin greys lean warm; the sky's light does the cooling.
            diffuseColor.rgb = tone * vec3(1.06, 1.0, 0.91);
            normal = normalize(normal + (dFdx(vViewPosition) * grain.r + dFdy(vViewPosition) * grain.g) / max(length(dFdx(vViewPosition)), 1e-5) * amount * near);
            // Shade: darker toward the floor, darkest in the footwell under the panel.
            float h = clamp((vIn.y - uShade.x) / max(uShade.y - uShade.x, 0.1), 0.0, 1.0);
            float well = smoothstep(uShade.z + 0.42, uShade.z + 0.02, vIn.z) * smoothstep(1.02, 0.72, h);
            cabinShade = mix(0.36, 1.0, smoothstep(0.0, 0.9, h)) * (1.0 - 0.4 * well);
            // Undersides see only the floor.
            cabinShade *= 0.72 + 0.28 * smoothstep(-0.9, 0.2, cn.y);
            diffuseColor.rgb *= cabinShade;
          }`,
        )
        .replace(
          '#include <aomap_fragment>',
          `#include <aomap_fragment>
          // Inside, the sky only reaches in through the glass: its colour is mixed with the cabin's, its reflection mostly blocked.
          reflectedLight.indirectDiffuse = mix(vec3(dot(reflectedLight.indirectDiffuse, vec3(0.3, 0.6, 0.1))), reflectedLight.indirectDiffuse, 0.35);
          reflectedLight.indirectSpecular = vec3(dot(reflectedLight.indirectSpecular, vec3(0.3, 0.6, 0.1))) * cabinShade * cabinShade * 0.55;`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          {
            totalEmissiveRadiance *= cabinShade;
            // The displays, as a glowing strip across the panel, and the floodlight over the pilot's shoulder.
            vec3 cn = normalize(vInN) * faceDirection;
            vec3 to = vec3(clamp(vIn.x, uPanel.x - uShade.w, uPanel.x + uShade.w), uPanel.y, uPanel.z) - vIn;
            float d2 = dot(to, to);
            float lit = max(0.0, dot(cn, to) / sqrt(d2 + 1e-4)) * 0.75 + 0.25;
            totalEmissiveRadiance += diffuseColor.rgb * uScreens * lit / (0.12 + d2 * 3.0);
            vec3 up = uEyeAt + vec3(0.25, 0.4, 0.35) - vIn;
            totalEmissiveRadiance += diffuseColor.rgb * uFlood * (0.3 + 0.7 * max(0.0, dot(cn, normalize(up)))) / (0.5 + dot(up, up));
          }`,
        );
    };
    mat.customProgramCacheKey = () => `${key}|cabin:${finish}`;
    mat.needsUpdate = true;
  }

  /** Once everything is built: keep the cabin's frame up to date for the shader. */
  attach(): void {
    const into = this.u.uCabin.value as THREE.Matrix4;
    this.root.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh) return;
      const prev = o.onBeforeRender;
      o.onBeforeRender = (r, ...rest) => {
        const f = r.info.render.frame;
        if (f !== this.frame) {
          this.frame = f;
          into.copy(this.root.matrixWorld).invert();
        }
        prev.call(o, r, ...rest);
      };
    });
  }

  /** `night` 0 to 1; `power`: the displays are on; `day`: daylight outside, some of which bounces round the cabin. */
  update(night: number, power: number, day: number): void {
    (this.u.uScreens.value as THREE.Color).setRGB(0.42, 0.6, 0.62).multiplyScalar((0.05 + 0.95 * night) * power);
    const lamp = 1.3 * night * power, bounce = 0.75 * day;
    (this.u.uFlood.value as THREE.Color).setRGB(0.95 * lamp + bounce, 0.74 * lamp + 0.97 * bounce, 0.52 * lamp + 0.9 * bounce);
  }
}

/** A box with its edges eased, so each one catches the light. Slivers stay sharp. */
export function softBox(w: number, h: number, d: number): THREE.BufferGeometry {
  const t = Math.min(w, h, d);
  return t < 0.011 ? new THREE.BoxGeometry(w, h, d) : new RoundedBoxGeometry(w, h, d, 1, Math.min(t * 0.24, 0.007));
}

/**
 * The canopy itself: smudges and hairline scratches that flare toward the sun, a faint sheen at
 * the edges, and rain that beads, runs and streams back with speed.
 */
export class CanopyGlass {
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  private run = 0;
  private wet = 0;
  private v = new THREE.Vector3();
  private q = new THREE.Quaternion();

  constructor(eye: THREE.Vector3, sill: number, radius = 1.25) {
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        ...noiseUniforms(),
        uSun: { value: new THREE.Vector3(0, 1, 0) },
        uSunCol: { value: new THREE.Color(1, 1, 1) },
        uSky: { value: new THREE.Color(0.5, 0.6, 0.7) },
        uWet: { value: 0 },
        uRun: { value: 0 },
        uSpeed: { value: 0 },
        uSill: { value: sill - eye.y },
      },
      vertexShader: 'varying vec3 vD;\nvoid main() { vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        ${NOISE_GLSL}
        uniform vec3 uSun, uSunCol, uSky;
        uniform float uWet, uRun, uSpeed, uSill;
        varying vec3 vD;
        float hash1(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        // One layer of drops: x where the drop bends light from above or below, y its body.
        vec2 drops(vec2 uv, float scale, float share) {
          vec2 g = uv * scale, id = floor(g), f = fract(g) - 0.5;
          float h = hash1(id), h2 = hash1(id + 17.3);
          vec2 o = (vec2(h, h2) - 0.5) * 0.55;
          // Each bead grows, then lets go and is replaced.
          float life = fract(uRun * (0.05 + 0.1 * h2) + h);
          float r = (0.1 + 0.2 * h * h) * smoothstep(0.0, 0.25, life) * step(h2, share);
          vec2 q = (f - o) / vec2(1.0, 1.0 + 0.35 * h);
          float d = length(q);
          float body = smoothstep(r, r * 0.72, d);
          return vec2(body * (q.y / max(r, 1e-3)), body);
        }
        void main() {
          vec3 d = normalize(vD);
          if (vD.y < uSill) discard;
          vec2 uv = vec2(atan(d.x, -d.z), asin(clamp(d.y, -1.0, 1.0)));
          float toSun = max(0.0, dot(d, uSun));
          // Smears left by a cloth, and scratches that only show against the light.
          float smear = texture2D(uNoise, vec2(uv.x * 0.9 + uv.y * 0.5, uv.y * 0.22)).r * texture2D(uNoise, uv * 0.4).g;
          vec4 fine = texture2D(uNoise, vec2(uv.x * 0.35 + uv.y * 3.1, uv.y * 0.12 - uv.x * 0.7));
          float scratch = smoothstep(0.985, 1.0, 1.0 - abs(fine.r - 0.5) * 2.0) * smoothstep(0.5, 0.7, fine.b);
          float flare = pow(toSun, 9.0) * 0.55 + pow(toSun, 60.0);
          vec3 col = uSunCol * (smear * 0.14 + scratch * 0.3) * flare + uSky * smear * 0.018;
          float a = 0.0;
          if (uWet > 0.01) {
            // Rain: beads of three sizes, and rivulets drawn up and back by the airflow.
            float fast = smoothstep(8.0, 45.0, uSpeed);
            vec2 w = uv + vec2(0.0, -uRun * 0.012 * fast);
            vec2 b = drops(w, 26.0, 0.55 * uWet) + drops(w * 1.7 + 3.1, 34.0, 0.7 * uWet) * 0.8 + drops(uv * 2.9 + 7.7, 46.0, 0.8 * uWet) * 0.6;
            float lane = texture2D(uNoise, vec2(uv.x * 1.35 + texture2D(uNoise, vec2(uv.x, uv.y * 0.6 + uRun * 0.01) * 0.5).g * 0.035, uv.y * 0.05 - uRun * 0.02 * (0.3 + fast))).a;
            float river = smoothstep(0.7, 0.76, lane) * (0.3 + 0.7 * fast) * uWet;
            float bend = clamp(b.x, -1.0, 1.0), body = clamp(b.y, 0.0, 1.0);
            // A drop shows the world upside down: dark at the top, sky at the bottom, a glint on its rim.
            vec3 wetCol = mix(uSky * 1.15, uSky * 0.22, smoothstep(-0.7, 0.7, bend)) + uSunCol * pow(toSun, 4.0) * 0.25;
            col = mix(col, wetCol, max(body, river * 0.5) * 0.75);
            a = max(body * 0.55, river * 0.22);
          }
          gl_FragColor = vec4(col, a);
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 40, 24, 0, Math.PI * 2, 0, Math.PI * 0.72), this.mat);
    this.mesh.position.copy(eye);
    this.mesh.renderOrder = 10;
    this.mesh.castShadow = false;
  }

  /** `sun`: world direction to the sun; `rain` 0 to 1; `speed` m/s; `sky`: how bright it is outside, 0 to 1. */
  update(dt: number, sun: THREE.Vector3, rain: number, speed: number, sky: number): void {
    const u = this.mat.uniforms;
    this.wet += (rain - this.wet) * Math.min(1, dt * (rain > this.wet ? 0.5 : 0.12));
    this.run += dt;
    u.uWet.value = Math.min(1, this.wet * 1.4);
    u.uRun.value = this.run;
    u.uSpeed.value = speed;
    this.mesh.getWorldQuaternion(this.q).invert();
    (u.uSun.value as THREE.Vector3).copy(this.v.copy(sun).applyQuaternion(this.q));
    const day = Math.max(0.02, sky) * Math.max(0, Math.min(1, sun.y * 8));
    (u.uSunCol.value as THREE.Color).setRGB(1, 0.93, 0.8).multiplyScalar(1.5 * day * (1 - 0.9 * Math.min(1, rain * 2)));
    (u.uSky.value as THREE.Color).setRGB(0.62, 0.7, 0.8).multiplyScalar(0.04 + 0.75 * sky);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

/** The materials a pilot is dressed in. */
export interface PilotMaterials {
  suit: THREE.Material;
  glove: THREE.Material;
  boot: THREE.Material;
  paper: THREE.Material;
  board: THREE.Material;
}

type Put = (geo: THREE.BufferGeometry, mat: THREE.Material, m: THREE.Matrix4, parent?: THREE.Object3D) => void;

const UP = new THREE.Vector3(0, 1, 0), ONE = new THREE.Vector3(1, 1, 1);

/** A limb between two joints, thicker at the first, with a few folds of cloth. */
function limb(put: Put, mat: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, parent?: THREE.Object3D): void {
  const len = a.distanceTo(b), n = 9, profile: THREE.Vector2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    // Cloth gathers toward both joints.
    const fold = Math.sin(t * 21) * 0.035 * (0.35 + Math.abs(t - 0.5) * 1.6);
    profile.push(new THREE.Vector2((r0 + (r1 - r0) * t) * (1 + fold) * (1 - 0.35 * Math.pow(Math.abs(t * 2 - 1), 8)), (t - 0.5) * len));
  }
  const q = new THREE.Quaternion().setFromUnitVectors(UP, b.clone().sub(a).normalize());
  put(new THREE.LatheGeometry(profile, 14), mat, new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, ONE), parent);
  put(new THREE.SphereGeometry(r1 * 1.02, 12, 8), mat, new THREE.Matrix4().setPosition(b), parent);
}

/** A gloved hand closed round a grip standing along +Y at `at`: palm, four curled fingers and a thumb. `side`: −1 left, +1 right. */
function glove(put: Put, mat: THREE.Material, at: THREE.Matrix4, side: number, parent?: THREE.Object3D): void {
  const m = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) =>
    at.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), ONE));
  put(softBox(0.034, 0.082, 0.07), mat, m(side * 0.036, 0, 0.012, 0, side * 0.2), parent);
  put(new THREE.SphereGeometry(0.036, 12, 8), mat, m(side * 0.03, -0.012, 0.05), parent);
  for (let i = 0; i < 4; i++) {
    const y = 0.031 - i * 0.021, r = 0.0105 - Math.abs(i - 1.4) * 0.0008;
    put(new THREE.CapsuleGeometry(r, 0.034, 4, 8).rotateX(Math.PI / 2), mat, m(side * 0.03, y, -0.03, 0, side * 0.35), parent);
    put(new THREE.CapsuleGeometry(r * 0.95, 0.03, 4, 8).rotateZ(Math.PI / 2), mat, m(side * 0.004, y, -0.044), parent);
    put(new THREE.CapsuleGeometry(r * 0.9, 0.018, 4, 8).rotateX(Math.PI / 2), mat, m(-side * 0.026, y, -0.026), parent);
  }
  put(new THREE.CapsuleGeometry(0.0125, 0.045, 4, 8).rotateX(Math.PI / 2), mat, m(-side * 0.006, 0.047, 0.008, 0.25, side * 0.5), parent);
}

/** A hand on a control: the control's moving group, and where the grip stands in it (see `glove`). */
export interface Grip {
  on: THREE.Object3D;
  at: THREE.Matrix4;
}

/**
 * The pilot's own body, as seen by looking down: flying-suit legs out to the pedals, boots, a
 * kneeboard with the day's notes strapped on, and gloved hands on the controls, the arms
 * following them as they move.
 */
export class PilotBody {
  private arms: { fore: THREE.Group; upper: THREE.Group; grip: Grip; side: number; shoulder: THREE.Vector3; len: number }[] = [];
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();

  constructor(put: Put, M: PilotMaterials, private root: THREE.Object3D, at: { x: number; seat: number; floor: number; pedal: number; back: number; right: Grip; left: Grip }) {
    const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const tr = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) =>
      new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), ONE);
    const kneeZ = Math.max(at.pedal + 0.3, at.back - 0.66), kneeY = at.seat + 0.13;
    for (const s of [-1, 1]) {
      const hip = V(at.x + s * 0.095, at.seat + 0.08, at.back - 0.12), knee = V(at.x + s * 0.16, kneeY, kneeZ), ankle = V(at.x + s * 0.13, at.floor + 0.14, at.pedal + 0.13);
      limb(put, M.suit, hip, knee, 0.088, 0.064);
      limb(put, M.suit, knee, ankle, 0.064, 0.046);
      put(softBox(0.09, 0.075, 0.16), M.boot, tr(ankle.x, at.floor + 0.085, at.pedal + 0.115, -0.45));
      put(softBox(0.084, 0.05, 0.13), M.boot, tr(ankle.x, at.floor + 0.13, at.pedal + 0.035, -0.75));
      // Shin pocket.
      const sh = knee.clone().lerp(ankle, 0.4);
      put(softBox(0.075, 0.13, 0.02), M.suit, tr(sh.x, sh.y + 0.03, sh.z + 0.05, 0.5));
    }
    // Kneeboard on the right thigh, a pencil clipped along it.
    const kz = (kneeZ + at.back - 0.12) / 2 - 0.04, kx = at.x + 0.135, ky = at.seat + 0.19;
    put(softBox(0.125, 0.012, 0.18), M.board, tr(kx, ky, kz, 0.1, 0.08));
    put(softBox(0.108, 0.003, 0.155), M.paper, tr(kx, ky + 0.0085, kz + 0.006, 0.1, 0.08));
    put(softBox(0.05, 0.01, 0.018), M.board, tr(kx, ky + 0.02, kz - 0.07, 0.1, 0.08));
    for (let i = 0; i < 7; i++) put(softBox(i % 3 ? 0.08 : 0.055, 0.0012, 0.003), M.board, tr(kx - (i % 3 ? 0.004 : 0.016), ky + 0.0145 - i * 0.0016, kz - 0.045 + i * 0.017, 0.1, 0.08));
    for (const dz of [-0.05, 0.05]) put(new THREE.TorusGeometry(0.09, 0.006, 6, 20), M.board, tr(at.x + 0.125, at.seat + 0.105, kz + dz));
    // Chest, at the foot of the view.
    put(new THREE.SphereGeometry(0.19, 18, 12).scale(0.95, 1.1, 0.5), M.suit, tr(at.x, at.seat + 0.3, at.back - 0.08));

    root.updateMatrixWorld(true);
    for (const [side, grip] of [[1, at.right], [-1, at.left]] as const) {
      glove(put, M.glove, grip.at, side, grip.on);
      const shoulder = V(at.x + side * 0.2, at.seat + 0.52, at.back - 0.1), wrist = this.wrist(grip, side, this.a).clone();
      const elbow = this.elbow(shoulder, wrist, side, this.b);
      const len = elbow.distanceTo(wrist), fore = new THREE.Group(), upper = new THREE.Group();
      root.add(fore, upper);
      limb(put, M.suit, V(0, 0, 0), V(0, len, 0), 0.05, 0.034, fore);
      // The glove's cuff, over the sleeve.
      put(new THREE.CylinderGeometry(0.036, 0.042, 0.06, 14), M.glove, tr(0, len - 0.02, 0), fore);
      limb(put, M.suit, V(0, 0, 0), V(0, shoulder.distanceTo(elbow), 0), 0.062, 0.05, upper);
      this.arms.push({ fore, upper, grip, side, shoulder, len });
    }
    this.update();
  }

  private wrist(g: Grip, side: number, out: THREE.Vector3): THREE.Vector3 {
    // Up the chain from the grip to the cabin, without touching world matrices.
    out.set(side * 0.03, -0.018, 0.075).applyMatrix4(g.at);
    for (let o: THREE.Object3D | null = g.on; o && o !== this.root; o = o.parent) {
      if (o.matrixAutoUpdate) o.updateMatrix();
      out.applyMatrix4(o.matrix);
    }
    return out;
  }

  private elbow(shoulder: THREE.Vector3, wrist: THREE.Vector3, side: number, out: THREE.Vector3): THREE.Vector3 {
    out.copy(shoulder).lerp(wrist, 0.5);
    out.x += side * 0.05;
    out.y -= 0.12;
    out.z += 0.05;
    return out;
  }

  /** Reach for the controls where they are now. */
  update(): void {
    for (const r of this.arms) {
      const wrist = this.wrist(r.grip, r.side, this.a), elbow = this.elbow(r.shoulder, wrist, r.side, this.b);
      aim(r.fore, elbow, wrist, r.len);
      aim(r.upper, r.shoulder, elbow, 0);
    }
  }
}

const DIR = new THREE.Vector3();

/** Stand `o` at `from` with its +Y toward `to`; `len` its built length, stretched a little to meet it (0: as built). */
function aim(o: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3, len: number): void {
  DIR.copy(to).sub(from);
  const d = DIR.length();
  o.position.copy(from);
  o.quaternion.setFromUnitVectors(UP, DIR.multiplyScalar(1 / Math.max(d, 1e-4)));
  if (len > 0) o.scale.set(1, d / len, 1);
}
