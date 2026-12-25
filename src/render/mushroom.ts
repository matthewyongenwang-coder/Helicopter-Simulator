import * as THREE from 'three';
import type { Engine } from './engine';

/**
 * The fireball and the mushroom cloud: a volume marched ray by ray into a small picture of its
 * own before the frame, then laid into the scene at its true depth, so hills stand in front of
 * it and the bomber flies past it.
 *
 * The shape is a rolling ring (the cap turns over on itself as the real ones do, up the middle and
 * down the outside), a dome on it, a stem drawing dust up from the ground, and a surge of dust
 * running out along the ground. Its edge is eaten into by a small tiling 3-D noise. Heat glows out
 * from inside, white, then orange through the cracks, then only a dull red under the cap.
 */
const N = 64;

/** The noise is worked out a slice at a time: `next()` does one and says whether that was the last. */
class NoiseBake {
  readonly data = new Uint8Array(N * N * N * 2);
  private z = 0;
  private cells = [4, 9, 18].map((c, i) => {
    const p = new Float32Array(c * c * c * 3);
    let a = (0x9e3779b9 * (i + 7)) >>> 0;
    for (let k = 0; k < p.length; k++) {
      a = (Math.imul(a ^ (a >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
      p[k] = ((a ^ (a >>> 12)) >>> 0) / 4294967296;
    }
    return { c, p };
  });

  /** Distance to the nearest feature point (0–1), tiling: small in the middle of a puff. */
  private worley(L: { c: number; p: Float32Array }, x: number, y: number, z: number): number {
    const { c, p } = L, fx = x * c, fy = y * c, fz = z * c, ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    let best = 9;
    for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const cx = (ix + i + c) % c, cy = (iy + j + c) % c, cz = (iz + k + c) % c, o = (cx + c * (cy + c * cz)) * 3;
      const dx = ix + i + p[o] - fx, dy = iy + j + p[o + 1] - fy, dz = iz + k + p[o + 2] - fz, d = dx * dx + dy * dy + dz * dz;
      if (d < best) best = d;
    }
    return Math.min(1, Math.sqrt(best));
  }

  next(): boolean {
    if (this.z >= N) return true;
    const z = this.z++, [a, b, c] = this.cells;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N, w = z / N, o = (x + N * (y + N * z)) * 2;
      const n0 = 1 - this.worley(a, u, v, w), n1 = 1 - this.worley(b, u, v, w), n2 = 1 - this.worley(c, u, v, w);
      this.data[o] = Math.round(255 * Math.min(1, n0 * 0.62 + n1 * 0.27 + n2 * 0.11));
      this.data[o + 1] = Math.round(255 * Math.min(1, n1 * 0.6 + n2 * 0.4));
    }
    return this.z >= N;
  }
}

let bake: NoiseBake | null = null, noise: THREE.Data3DTexture | null = null;

/** Get the noise ready a little at a time (called while a bomb falls). `all`: whatever is left, now. */
export function readyNoise(all = false): boolean {
  if (noise) return true;
  bake ??= new NoiseBake();
  do if (bake.next()) {
    noise = new THREE.Data3DTexture(bake.data, N, N, N);
    noise.format = THREE.RGFormat;
    noise.minFilter = noise.magFilter = THREE.LinearFilter;
    noise.wrapS = noise.wrapT = noise.wrapR = THREE.RepeatWrapping;
    noise.unpackAlignment = 1;
    noise.needsUpdate = true;
    bake = null;
    return true;
  } while (all);
  return false;
}

const ss = THREE.MathUtils.smoothstep;

/** The cloud's measurements `t` seconds after the burst, m. */
export function cloudAt(t: number) {
  const ball = 2200 * (1 - Math.exp(-Math.max(0, t) / 0.55)) * (1 + 0.12 * ss(t, 2, 12));
  const up = 1 - Math.exp(-Math.pow(Math.max(0, t - 1) / 44, 1.12));
  return {
    ball,
    /** Height of the middle of the cap, its radius, and that of the stem. */
    rise: 900 + 13200 * up,
    cap: ball * 1.06 + 4300 * (1 - Math.exp(-Math.max(0, t - 5) / 62)) + 2600 * (1 - Math.exp(-Math.max(0, t - 60) / 170)),
    stem: 900 + 520 * ss(t, 5, 70),
    /** How far the dust has run out along the ground. */
    surge: 1500 + 4200 * (1 - Math.exp(-Math.max(0, t) / 26)),
    /** How far the cap has turned over on itself, radians. */
    roll: 5.2 * Math.log(1 + t / 9),
    heat: Math.exp(-Math.max(0, t - 6) / 17),
    /** 1 until it thins away on the wind. */
    solid: 1 - ss(t, 330, 620),
  };
}

export class Mushroom {
  private target: THREE.WebGLRenderTarget | null = null;
  private readonly quad: THREE.Mesh;
  private readonly cast = new THREE.Scene();
  private readonly eye = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  readonly mesh: THREE.Mesh;
  private readonly u = {
    uNoise3: { value: null as THREE.Data3DTexture | null },
    uCam: { value: new THREE.Vector3() }, uInv: { value: new THREE.Matrix4() }, uZero: { value: new THREE.Vector3() },
    uT: { value: 0 }, uBall: { value: 0 }, uRise: { value: 0 }, uCap: { value: 0 }, uStem: { value: 0 }, uSurge: { value: 0 }, uRoll: { value: 0 }, uHeat: { value: 0 }, uSolid: { value: 1 }, uShock: { value: 0 },
    uSun: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color() }, uSkyUp: { value: new THREE.Color() }, uSkyLow: { value: new THREE.Color() },
    uFog: { value: 0 }, uFrame: { value: 0 },
  };
  private readonly show = {
    tCloud: { value: null as THREE.Texture | null }, tDepth: { value: null as THREE.Texture | null }, uEye: { value: new THREE.Vector3() }, uDir: { value: new THREE.Matrix4() }, uTexel: { value: new THREE.Vector2() }, uProj: { value: new THREE.Matrix4() },
  };
  private readonly inv = new THREE.Matrix4();
  private frame = 0;

  constructor(private engine: Engine) {
    const mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.u,
      defines: { STEPS: engine.qualityName === 'high' ? 72 : engine.qualityName === 'medium' ? 52 : 34 },
      depthTest: false, depthWrite: false,
      vertexShader: 'out vec2 vUv; void main() { vUv = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: MARCH,
    });
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(tri, mat);
    this.quad.frustumCulled = false;
    this.cast.add(this.quad);

    const lay = new THREE.ShaderMaterial({
      uniforms: this.show, transparent: true, depthWrite: false, depthTest: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation,
      vertexShader: /* glsl */ `
        uniform vec3 uEye;
        varying vec2 vUv;
        void main() {
          vUv = position.xy * 0.5 + 0.5;
          // Drawn for the camera it was marched for, and no other (the water's reflection has its own).
          gl_Position = distance(cameraPosition, uEye) < 0.05 ? vec4(position.xy, 0.5, 1.0) : vec4(3.0, 3.0, 3.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tCloud;
        uniform sampler2D tDepth;
        uniform vec2 uTexel;
        uniform mat4 uDir;
        varying vec2 vUv;
        uniform mat4 uProj;
        void main() {
          // Four taps on the half texel: the march's grain goes, its edges stay.
          vec2 h = uTexel * 0.5;
          vec4 c = 0.25 * (texture2D(tCloud, vUv + h) + texture2D(tCloud, vUv - h) + texture2D(tCloud, vUv + vec2(h.x, -h.y)) + texture2D(tCloud, vUv + vec2(-h.x, h.y)));
          if (c.a < 0.004) discard;
          vec2 dz = texture2D(tDepth, vUv + h).rg + texture2D(tDepth, vUv - h).rg + texture2D(tDepth, vUv + vec2(h.x, -h.y)).rg + texture2D(tDepth, vUv + vec2(-h.x, h.y)).rg;
          float d = dz.x / max(dz.y, 1e-4) * 1000.0;
          // Straight ahead of the camera, that far along this ray.
          vec4 far_ = uDir * vec4(vUv * 2.0 - 1.0, 0.5, 1.0);
          vec3 dir = normalize(far_.xyz / far_.w);
          vec4 clip = uProj * vec4(dir * max(d, 1.0), 1.0);
          float z = clip.z / clip.w;
          #ifndef USE_REVERSED_DEPTH_BUFFER
            z = z * 0.5 + 0.5;
          #endif
          gl_FragDepth = clamp(z, 0.0, 1.0);
          vec3 col = c.rgb / c.a;
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          gl_FragColor = vec4(gl_FragColor.rgb * c.a, c.a);
        }`,
    });
    this.mesh = new THREE.Mesh(tri, lay);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /** Everything the shaders need compiled before the burst, so nothing stalls when it comes. */
  async prepare(): Promise<void> {
    const r = this.engine.renderer;
    this.mesh.visible = true;
    const a = this.engine.prepare(this.mesh);
    this.mesh.visible = false;
    await Promise.all([a, r.compileAsync(this.cast, this.eye).catch(() => {})]);
  }

  /** `t`: seconds since the burst at (x, y, z), scene coordinates; `shock`: how far the shock has got. */
  set(t: number, x: number, y: number, z: number, shock: number, light: { dir: THREE.Vector3; sun: THREE.Color; up: THREE.Color; low: THREE.Color; fog: number }): void {
    const u = this.u, c = cloudAt(t);
    this.mesh.visible = c.solid > 0.01;
    if (!this.mesh.visible) return;
    readyNoise(true);
    u.uNoise3.value = noise;
    u.uZero.value.set(x, y, z);
    u.uT.value = t; u.uBall.value = c.ball; u.uRise.value = c.rise; u.uCap.value = c.cap; u.uStem.value = c.stem; u.uSurge.value = c.surge; u.uRoll.value = c.roll; u.uHeat.value = c.heat; u.uSolid.value = c.solid; u.uShock.value = shock;
    u.uSun.value.copy(light.dir); u.uSunCol.value.copy(light.sun); u.uSkyUp.value.copy(light.up); u.uSkyLow.value.copy(light.low); u.uFog.value = light.fog;
    // Over the cloud layer when looking down on it, behind it from below.
    this.mesh.renderOrder = this.engine.camera.position.y > 2200 ? 21 : 19;
  }

  /** Before the frame: march the cloud for this camera. */
  render(): void {
    if (!this.mesh.visible) return;
    const e = this.engine, r = e.renderer, cam = e.camera, q = e.qualityName;
    const size = r.getDrawingBufferSize(new THREE.Vector2()).multiplyScalar(q === 'high' ? 0.4 : q === 'medium' ? 0.34 : 0.26);
    const w = Math.max(64, Math.round(Math.min(size.x, 900))), h = Math.max(36, Math.round((w * size.y) / size.x));
    if (!this.target) {
      this.target = new THREE.WebGLRenderTarget(w, h, { count: 2, type: THREE.HalfFloatType, depthBuffer: false });
      this.show.tCloud.value = this.target.textures[0];
      this.show.tDepth.value = this.target.textures[1];
    } else if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);
    const u = this.u;
    u.uCam.value.setFromMatrixPosition(cam.matrixWorld);
    // Clip space to a direction in the world: the projection undone, then the camera's turn.
    this.inv.copy(cam.projectionMatrix).invert();
    this.show.uDir.value.copy(this.inv);
    this.show.uProj.value.copy(cam.projectionMatrix);
    u.uInv.value.copy(cam.matrixWorld).setPosition(0, 0, 0).multiply(this.inv);
    u.uFrame.value = this.frame = (this.frame + 1) % 64;
    this.show.uEye.value.copy(u.uCam.value);
    this.show.uTexel.value.set(1 / w, 1 / h);
    const was = r.getRenderTarget(), auto = r.autoClear;
    r.setRenderTarget(this.target);
    r.autoClear = false;
    r.render(this.cast, this.eye);
    r.autoClear = auto;
    r.setRenderTarget(was);
  }

  dispose(): void {
    this.target?.dispose();
    this.quad.geometry.dispose();
    (this.quad.material as THREE.Material).dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

const MARCH = /* glsl */ `
precision highp float;
precision highp sampler3D;
in vec2 vUv;
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oDepth;
uniform sampler3D uNoise3;
uniform vec3 uCam;
uniform mat4 uInv;
uniform vec3 uZero;
uniform float uT, uBall, uRise, uCap, uStem, uSurge, uRoll, uHeat, uSolid, uShock, uFog, uFrame;
uniform vec3 uSun, uSunCol, uSkyUp, uSkyLow;

vec2 n3(vec3 p) { return textureLod(uNoise3, p, 0.0).rg; }

/** How far inside the cloud p is (m, negative outside), and the noise coordinates that travel with the smoke there. */
float shape(vec3 p, out vec3 q, out float amp, out float hot, out float white) {
  float r = length(p.xz), y = p.y;
  vec2 dir = p.xz / max(r, 1.0);
  // The cap: a ring of smoke turning over on itself, with a dome over it.
  float R = uCap * 0.52, m = uCap * 0.5;
  vec2 c = vec2(r - R, (y - uRise) / 0.74);
  float ring = m - length(c);
  float dome = (1.0 - length(vec2(r / (uCap * 0.86), (y - uRise - uCap * 0.06) / (uCap * 0.5)))) * uCap * 0.5;
  float k = uCap * 0.16, hh = clamp(0.5 + 0.5 * (ring - dome) / k, 0.0, 1.0);
  float cap = mix(dome, ring, hh) + k * hh * (1.0 - hh);
  // While it is still a fireball on the ground there is no ring to speak of.
  float young = 1.0 - smoothstep(3.0, 16.0, uT);
  float ball = uBall - length(vec3(p.x, (y - max(uRise - 900.0, 0.0) - uBall * 0.35), p.z));
  cap = mix(cap, ball, young);
  // Turned with the ring: up through the middle, down the outside.
  float cs = cos(uRoll), sn = sin(uRoll);
  vec2 cr = vec2(cs * c.x - sn * c.y, sn * c.x + cs * c.y);
  float capScale = 0.92 / max(uCap, 1400.0);
  // Laid out round a ring of fixed size: measured from the axis it would smear into hoops as it turned.
  vec3 qCap = (vec3(dir.x, 0.0, dir.y) * R * 1.5 + cr.x * vec3(0.62, 0.42, 0.57) + cr.y * vec3(-0.36, 0.88, 0.08)) * capScale + vec3(0.13, uT * 0.0012, 0.4);
  // The stem: drawn in at the waist, spread at the foot and where it meets the cap.
  float up = clamp(y / max(uRise, 1.0), 0.0, 1.0);
  float st = uStem * (0.74 + 1.5 * exp(-max(y, 0.0) / 620.0) + 0.85 * smoothstep(0.62, 1.0, up));
  // A little bent, and never quite straight.
  vec2 bend = vec2(sin(y * 0.00052 + 1.0), cos(y * 0.00043)) * uStem * 0.2 * up;
  float stem = min(st - length(p.xz - bend), min(y + 60.0, uRise - y)) * smoothstep(1.5, 9.0, uT);
  stem = mix(-900.0, stem, smoothstep(1.5, 5.0, uT));
  float tw = y * 0.00035 - uT * 0.012;
  vec3 qStem = vec3(p.x * cos(tw) - p.z * sin(tw), y * 0.55 - uT * 95.0 * exp(-uT / 90.0) - 5200.0 * (1.0 - exp(-uT / 60.0)), p.x * sin(tw) + p.z * cos(tw)) / 5200.0;
  // Dust running out along the ground, thickest at its front.
  float high = 430.0 + 520.0 * (1.0 - exp(-uT / 30.0));
  float front = 1.0 - abs(r - uSurge * 0.78) / (uSurge * 0.3);
  float surge = min((high * (0.42 + 0.58 * smoothstep(0.0, 1.0, front)) - y), (uSurge - r) * 0.55) * 0.8;
  surge = mix(-900.0, surge, smoothstep(1.0, 4.0, uT) * (1.0 - 0.9 * smoothstep(120.0, 320.0, uT)));
  vec3 qSurge = vec3(p.x, y * 1.3, p.z) / 3900.0 - vec3(dir.x, 0.0, dir.y) * uT * 0.006;
  // Rings of cloud wrung out of the damp air as the shock goes up through it.
  float wr = uShock * 0.72;
  float wil = max(170.0 - length(vec2((r - wr) * 0.14, y - 3300.0)), 120.0 - length(vec2((r - wr * 0.8) * 0.12, y - 5400.0)));
  wil = mix(-900.0, wil, smoothstep(3.5, 6.0, uT) * (1.0 - smoothstep(15.0, 27.0, uT)));

  float d = cap;
  q = qCap; amp = uCap * mix(0.36, 0.1, young); white = 0.0;
  hot = uHeat * smoothstep(-0.05, 0.3, cap / uCap);
  if (stem > d) { d = stem; q = qStem; amp = uStem * 0.85; hot = uHeat * 0.55 * smoothstep(0.35, 1.0, up) * smoothstep(0.0, uStem * 0.7, stem); }
  if (surge > d) { d = surge; q = qSurge; amp = 520.0; hot = uHeat * 0.5 * exp(-r / 1500.0); }
  if (wil > d) { d = wil; q = p / 6000.0; amp = 150.0; hot = 0.0; white = 1.0; }
  return d;
}

float density(vec3 p, bool fine, out float hot, out float white, out float crack) {
  vec3 q; float amp;
  float d = shape(p, q, amp, hot, white);
  crack = 0.0;
  if (d < -amp) return 0.0;
  vec2 a = n3(q);
  float n = a.r;
  if (fine) n = n * 0.74 + n3(q * 3.1 + 0.37).g * 0.26;
  else n = n * 0.74 + 0.13;
  crack = 1.0 - n;
  // The noise carves in from the edge: round billows with sharp creases between them.
  d += (n - 0.62) * amp * 1.9;
  return clamp(d / (amp * 0.2 + 40.0), 0.0, 1.0);
}

vec3 fire(float h) {
  // White hot, yellow, orange, a dull red.
  vec3 c = mix(vec3(1.0, 0.085, 0.006), vec3(1.0, 0.33, 0.05), smoothstep(0.05, 0.45, h));
  c = mix(c, vec3(1.0, 0.68, 0.32), smoothstep(0.4, 0.8, h));
  return mix(c, vec3(1.0, 0.93, 0.82), smoothstep(0.78, 1.0, h));
}

void main() {
  vec4 f = uInv * vec4(vUv, 0.5, 1.0);
  vec3 rd = normalize(f.xyz / f.w), ro = uCam - uZero;
  oColor = vec4(0.0);
  oDepth = vec4(0.0);
  // The upright cylinder that holds all of it.
  float W = max(max(uCap * 1.12, uSurge * 1.05), uT < 28.0 && uT > 3.5 ? uShock * 0.78 : 0.0);
  float top = max(uRise + uCap * 0.62, uBall * 1.6), bot = -120.0;
  float A = dot(rd.xz, rd.xz), B = dot(ro.xz, rd.xz), C = dot(ro.xz, ro.xz) - W * W, D = B * B - A * C;
  if (D < 0.0 && C > 0.0) return;
  float s = sqrt(max(D, 0.0));
  float t0 = A > 1e-9 ? (-B - s) / A : -1e9, t1 = A > 1e-9 ? (-B + s) / A : 1e9;
  float ya = (bot - ro.y) / (abs(rd.y) < 1e-6 ? 1e-6 : rd.y), yb = (top - ro.y) / (abs(rd.y) < 1e-6 ? 1e-6 : rd.y);
  t0 = max(max(t0, min(ya, yb)), 0.0);
  t1 = min(t1, max(ya, yb));
  if (t1 <= t0) return;

  float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * mod(uFrame, 8.0), vec2(0.06711056, 0.00583715))));
  float len = t1 - t0, dt = len / float(STEPS), t = t0 + dt * ign;
  float T = 1.0, zsum = 0.0, zw = 0.0;
  vec3 acc = vec3(0.0);
  float mu = dot(rd, uSun);
  float phase = 0.75 + 0.55 * pow(max(mu, 0.0), 6.0) + 0.25 * mu * mu;
  float reach = max(uCap, 2200.0);
  // Dirt: sucked up off the ground, paler and greyer the higher it goes.
  for (int i = 0; i < STEPS * 2; i++) {
    if (t > t1 || T < 0.012) break;
    vec3 p = ro + rd * t;
    float hot, white, crack;
    vec3 q; float amp;
    float d0 = shape(p, q, amp, hot, white);
    if (d0 < -amp * 1.1) {
      // Clear air: on toward the cloud as fast as is safe.
      t += clamp(-d0 * 0.55, dt, len * 0.12);
      continue;
    }
    float h0, w0, d = density(p, true, h0, w0, crack);
    float ds = dt * 0.62;
    if (d > 0.004) {
      float sig = d * (white > 0.5 ? 0.0011 : 0.0042) * uSolid;
      // Smoke between here and the sun, then between here and the open sky above.
      float od = 0.0, a_, b_, c_;
      float st = reach * 0.045;
      vec3 lp = p;
      for (int j = 0; j < 4; j++) {
        lp += uSun * st;
        od += density(lp, false, a_, b_, c_) * st;
        st *= 1.9;
      }
      float ab = density(p + vec3(0.0, reach * 0.11, 0.0), false, a_, b_, c_);
      float direct = exp(-od * 0.0036) * 0.78 + exp(-od * 0.0008) * 0.24;
      float dusty = exp(-max(p.y, 0.0) / 4200.0);
      vec3 alb = mix(vec3(0.8, 0.775, 0.745), vec3(0.4, 0.31, 0.225), clamp(dusty * 1.05 - white, 0.0, 1.0));
      alb = mix(alb, vec3(0.62, 0.44, 0.33), 0.55 * exp(-uT / 45.0) * (1.0 - white));
      float open = (1.0 - 0.8 * ab) * (0.24 + 0.76 * smoothstep(0.3, 0.68, 1.0 - crack));
      vec3 amb = mix(uSkyLow * 0.62, uSkyUp * 1.6 + uSkyLow * 0.2, clamp(0.35 + 0.65 * open, 0.0, 1.0)) * open;
      vec3 c = alb * (uSunCol * direct * phase * 2.7 * (0.55 + 0.45 * smoothstep(0.25, 0.6, 1.0 - crack)) + amb);
      // Fire inside: seen through the creases, and lighting the smoke round it.
      float glow = clamp(hot * (0.55 + 1.0 * crack), 0.0, 1.0);
      float fresh = exp(-uT / 5.0);
      c += fire(clamp(glow * (0.62 + 0.5 * fresh) + fresh * 0.35, 0.0, 1.0)) * glow * glow * (2.4 + 95.0 * fresh) * (0.35 + 1.2 * crack);
      c += alb * vec3(1.0, 0.3, 0.07) * hot * 1.5 * (1.0 - 0.6 * open);
      float al = 1.0 - exp(-sig * ds);
      acc += T * al * c;
      zsum += T * al * t;
      zw += T * al;
      T *= 1.0 - al;
    }
    t += ds;
  }
  float a = 1.0 - T;
  if (a < 0.003) return;
  float z = zsum / max(zw, 1e-5);
  // The air in between, thinner than the ground haze: most of the cloud stands above it.
  float air = 1.0 - exp(-pow(z * uFog * 0.34, 1.6));
  vec3 col = mix(acc / a, uSkyLow, air * (1.0 - 0.6 * uHeat));
  oColor = vec4(col * a, a);
  // Weighted by the cover, so it filters smoothly between pixels and out to the edge.
  oDepth = vec4(z / 1000.0 * a, a, 0.0, 1.0);
}
`;

