import * as THREE from 'three';
import type { Engine } from './engine';
import { NOISE_GLSL, noiseUniforms } from './noise';
import { SKY_GLSL, type Sky } from './sky';

/**
 * Cloud field shared by the cloud layer and the terrain (for cloud shadows).
 * A cloud is a column with a flat base and a height that follows a 2-D noise
 * field, so the layer reads as cumulus from below and from above, and turns into
 * a solid deck as cover approaches 1. Needs NOISE_GLSL before it.
 */
export const CLOUD_GLSL = /* glsl */ `
uniform float uCloudBase;
uniform float uCloudTop;
uniform float uCover;
uniform vec2 uCloudWind;
uniform vec2 uCloudOrigin;
// A nuclear burst's hole in the clouds: its middle (scene), how far they are swept, and how thoroughly (0: no hole).
uniform vec4 uCloudHole;
float cloudSwept(vec2 xz) {
  if (uCloudHole.w <= 0.0) return 0.0;
  float d = distance(xz - uCloudOrigin, uCloudHole.xy), R = uCloudHole.z;
  return uCloudHole.w * 1.3 * smoothstep(R, R * 0.82 - 200.0, d);
}
float c_noise(vec2 p) { return fieldLod(p); }
float c_fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * c_noise(p);
    p = p * 2.07 + vec2(17.13, 9.71);
    a *= 0.5;
  }
  return s / 0.9375;
}
// Height of the cloud column at a world (x, z), as a fraction of the layer depth. <= 0: clear sky.
float cloudColumn(vec2 xz) {
  vec2 q = (xz + uCloudWind) / 1900.0;
  float n = c_fbm(q);
  float thr = mix(0.82, 0.08, uCover);
  float top = smoothstep(thr, thr + 0.28, n) * (0.5 + 0.5 * uCover);
  // Eroded edges and cauliflower tops.
  top -= 0.16 * (c_noise(q * 7.3 + 1.7) - 0.35) * (1.0 - 0.6 * uCover);
  return top - cloudSwept(xz);
}
// A cheaper, coarser column for light samples toward the sun.
float cloudColumnLo(vec2 xz) {
  vec2 q = (xz + uCloudWind) / 1900.0;
  float n = (c_noise(q) * 0.5 + c_noise(q * 2.07 + vec2(17.13, 9.71)) * 0.25) / 0.75;
  float thr = mix(0.82, 0.08, uCover);
  return smoothstep(thr, thr + 0.28, n) * (0.5 + 0.5 * uCover) - cloudSwept(xz);
}
`;

export interface CloudUniforms {
  [k: string]: THREE.IUniform;
  uCloudBase: { value: number };
  uCloudTop: { value: number };
  uCover: { value: number };
  uCloudWind: { value: THREE.Vector2 };
  uCloudOrigin: { value: THREE.Vector2 };
  uCloudHole: { value: THREE.Vector4 };
}

/** A repeating 32 KiB lattice. Hardware trilinear filtering gives continuous
 * density through each cell without eight separate corner fetches per step. */
function cloudNoise(): THREE.Data3DTexture {
  const size = 32, data = new Uint8Array(size ** 3);
  let state = 923;
  for (let i = 0; i < data.length; i++) {
    state = (state * 16807) % 2147483647;
    data[i] = state >>> 23;
  }
  const t = new THREE.Data3DTexture(data, size, size, size);
  t.format = THREE.RedFormat;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

/** The cloud layer: two big planes (base and top) that ray-march the slab between them. */
export class Clouds {
  readonly uniforms: CloudUniforms = {
    uCloudBase: { value: 1300 },
    uCloudTop: { value: 1900 },
    uCover: { value: 0.4 },
    uCloudWind: { value: new THREE.Vector2() },
    uCloudOrigin: { value: new THREE.Vector2() },
    uCloudHole: { value: new THREE.Vector4() },
  };
  private planes: THREE.Mesh[] = [];
  private mat: THREE.ShaderMaterial;
  private extra: Record<string, THREE.IUniform>;
  enabled: boolean;

  constructor(private engine: Engine, sky: Sky) {
    this.enabled = engine.quality.clouds;
    this.extra = {
      uVolume: { value: this.enabled ? cloudNoise() : null },
      uDaylight: { value: 1 },
      uFar: { value: engine.quality.viewDistance * 1.6 },
      uFogDensity: { value: 0.0001 },
      uStorm: { value: 0 },
      uFlash: { value: 0 },
    };
    const steps = engine.qualityName === 'high' ? 15 : 10;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { ...sky.uniforms, ...this.uniforms, ...this.extra, ...noiseUniforms() },
      defines: { STEPS: steps },
      transparent: true,
      forceSinglePass: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */ `
        ${SKY_GLSL}
        ${NOISE_GLSL}
        ${CLOUD_GLSL}
        uniform float uDaylight;
        uniform float uFar;
        uniform float uFogDensity;
        uniform float uStorm;
        uniform float uFlash;
        uniform highp sampler3D uVolume;
        // The large-scale envelope is shared with the ground shadows. Carve
        // wisps and cavities in three dimensions, moving with the same wind.
        float densityAt(vec3 p, float h, float top) {
          if (top < h - 0.125) return 0.0;
          vec3 q = vec3(p.xz + uCloudOrigin + uCloudWind, p.y);
          float roll = textureLod(uVolume, q / 6200.0, 0.0).r;
          float fine = textureLod(uVolume, q / 2160.0, 0.0).r;
          float noise = 0.7 * roll + 0.3 * fine;
          float edge = top - h + (noise - 0.60) * 0.31 * smoothstep(0.0, 0.16, top);
          float base = smoothstep(0.0, 0.065, h - 0.069 * (1.0 - roll));
          return base * smoothstep(0.0, 0.12, edge) * (0.42 + 0.8 * noise);
        }
        varying vec3 vWorld;
        void main() {
          vec3 ro = cameraPosition;
          vec3 rd = normalize(vWorld - ro);
          if (abs(rd.y) < 1e-4) discard;
          float ta = (uCloudBase - ro.y) / rd.y, tb = (uCloudTop - ro.y) / rd.y;
          float t0 = max(0.0, min(ta, tb)), t1 = max(ta, tb);
          if (t1 <= t0) discard;
          if (t0 >= uFar) discard;
          t1 = min(t1, t0 + 2600.0);
          float depth = uCloudTop - uCloudBase;
          float dt = (t1 - t0) / float(STEPS);
          // White-noise jitter hides the banding of a short march without leaving a pattern
          // (a structured dither reads as ripples on the lit faces).
          vec3 seed = fract(gl_FragCoord.xyx * vec3(0.1031, 0.1030, 0.0973));
          seed += dot(seed, seed.yzx + 33.33);
          float jitter = fract((seed.x + seed.y) * seed.z);
          bool entered = false;
          float tEnter = 0.0;
          float T = 1.0;
          vec3 acc = vec3(0.0);
          float mu = dot(rd, uSunDir);
          // Two-lobe Henyey-Greenstein phase: a bright forward lobe (silver linings round the
          // sun) and a broad back lobe, normalised so the average over the sphere is 1.
          float g1 = 0.78, g2 = -0.2;
          float hg1 = (1.0 - g1 * g1) / pow(1.0 + g1 * g1 - 2.0 * g1 * mu, 1.5);
          float hg2 = (1.0 - g2 * g2) / pow(1.0 + g2 * g2 - 2.0 * g2 * mu, 1.5);
          float phase = min(mix(hg2, hg1, 0.22), 7.0);
          // Light scattered many times forgets its direction: a flatter phase for those orders.
          float phaseMS = mix(1.0, phase, 0.25);
          vec3 skyAmb = mix(uHorizon, uZenith, 0.45) * 1.35 + vec3(0.04) * uDaylight;
          // Light bounced up from the ground below: dim, and tinted by it.
          vec3 groundAmb = uHorizon * vec3(0.55, 0.52, 0.46) * 0.55;
          // Moonlight is far dimmer than the moon's disc suggests: keep night clouds faint.
          vec3 sun = uSunColor * (1.0 - 0.75 * uOvercast) * 1.7 * mix(0.22, 1.0, smoothstep(0.05, 0.4, uDaylight));
          float sunUp = max(uSunDir.y, 0.12);
          float sigma = 0.0042 + 0.0036 * uCover;
          for (int i = 0; i < STEPS; i++) {
            float t = t0 + (float(i) + jitter) * dt;
            vec3 p = ro + rd * t;
            float h = (p.y - uCloudBase) / depth;
            float top = cloudColumn(p.xz + uCloudOrigin);
            float d = densityAt(p, h, top);
            if (!entered && d > 0.002) {
              entered = true;
              // Refine the first lit sample only. The far side of a dense
              // cloud is rarely visible and needs no extra steps.
              float lo = max(t0, t - dt), hi = t;
              for (int j = 0; j < 2; j++) {
                float mid = (lo + hi) * 0.5;
                vec3 q = ro + rd * mid;
                float test = densityAt(q, (q.y - uCloudBase) / depth, cloudColumn(q.xz + uCloudOrigin));
                if (test > 0.002) hi = mid; else lo = mid;
              }
              tEnter = hi;
            }
            if (d > 0.002) {
              // Cloud between here and the sun: up through the column's top, and across to any
              // neighbouring tower standing in the sun's way.
              float upPath = max(top - h, 0.0) * depth / sunUp;
              vec3 ps = p + uSunDir * 220.0;
              float side = max(cloudColumnLo(ps.xz + uCloudOrigin) - (ps.y - uCloudBase) / depth, 0.0) * depth;
              float od = (upPath * (0.45 + 0.35 * d) + side * 0.95) * sigma;
              #if STEPS > 10
                vec3 nearSun = p + uSunDir * 85.0;
                od += 85.0 * sigma * densityAt(nearSun, (nearSun.y - uCloudBase) / depth, top);
              #endif
              // Beer's law for the direct light, plus fading higher orders of scattering.
              float direct = exp(-od);
              float multi = 0.34 * exp(-od * 0.25) + 0.14 * exp(-od * 0.07);
              // Powder: just inside a lit face, little light has yet been scattered toward the eye,
              // so crevices facing away from the sun read darker (strongest with the sun behind you).
              float into = (t - tEnter) * d;
              float powder = mix(1.0, 1.0 - exp(-into * 0.03), 0.55 * (0.5 - 0.5 * mu));
              float ao = clamp(h * 1.15 + 0.19 * (1.0 - d), 0.0, 1.0);
              vec3 amb = mix(groundAmb, skyAmb, ao) * mix(0.55, 1.0, ao) * (1.0 - 0.55 * uStorm);
              vec3 c = amb + sun * (direct * phase + multi * phaseMS) * powder;
              c += vec3(0.75, 0.8, 1.0) * uFlash * (0.6 + 0.4 * ao);
              float a = 1.0 - exp(-d * dt * (0.012 + 0.01 * uCover));
              acc += T * a * c;
              T *= 1.0 - a;
              if (T < 0.02) break;
            }
          }
          float alpha = 1.0 - T;
          if (alpha < 0.003) discard;
          vec3 col = acc / max(alpha, 1e-3);
          // Aerial perspective and a soft edge where the layer ends.
          float dist = tEnter;
          float fogF = 1.0 - exp(-pow(dist * uFogDensity * 0.55, 2.0));
          col = mix(col, uHorizon, fogF);
          alpha *= 1.0 - smoothstep(uFar * 0.55, uFar, dist);
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 2; i++) {
      const m = new THREE.Mesh(geo, this.mat);
      m.frustumCulled = false;
      m.renderOrder = 20;
      engine.scene.add(m);
      this.planes.push(m);
    }
  }

  /** How deep in cloud the camera is (0 clear … cover inside the layer). */
  inside(y: number): number {
    const u = this.uniforms;
    if (!this.enabled || y < u.uCloudBase.value || y > u.uCloudTop.value) return 0;
    // Ease into the deck rather than switching the entire view to fog
    // the instant the camera crosses a boundary.
    const edge = Math.min(y - u.uCloudBase.value, u.uCloudTop.value - y);
    return u.uCover.value * THREE.MathUtils.smoothstep(edge, 0, 60);
  }

  update(daylight: number, fogDensity: number, storm: number, flash: number): void {
    const cam = this.engine.camera.position;
    const u = this.uniforms;
    u.uCloudOrigin.value.set(this.engine.origin.x, this.engine.origin.z);
    const size = this.engine.quality.viewDistance * 3.2;
    const [base, top] = this.planes;
    base.visible = this.enabled && cam.y < u.uCloudTop.value && u.uCover.value > 0.02;
    top.visible = this.enabled && cam.y > u.uCloudBase.value && u.uCover.value > 0.02;
    base.position.set(cam.x, u.uCloudBase.value, cam.z);
    top.position.set(cam.x, u.uCloudTop.value, cam.z);
    base.scale.set(size, 1, size);
    top.scale.set(size, 1, size);
    this.extra.uDaylight.value = daylight;
    this.extra.uFogDensity.value = fogDensity;
    this.extra.uStorm.value = storm;
    this.extra.uFlash.value = flash;
  }
}
