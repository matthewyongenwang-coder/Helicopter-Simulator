import * as THREE from 'three';
import { SunLight } from 'three/addons/lights/SunLight.js';
import { SCATTER_GLSL, setFogLayers, setFogSun } from './atmosphere';
import type { Engine } from './engine';

/** GLSL shared by the sky dome and anything that reflects it (water). */
export const SKY_GLSL = /* glsl */ `
${SCATTER_GLSL}
uniform float uAir;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGroundColor;
uniform float uOvercast;
vec3 skyColor(vec3 d) {
  float h = clamp(d.y, 0.0, 1.0);
  float mu = clamp(dot(d, uSunDir), -1.0, 1.0);
  // Curvature bounds the optical path at grazing angles. Three wavelengths
  // approximate molecular extinction. The air above a high aircraft is thinner.
  float mass = inversesqrt(h * h + 0.0025);
  vec3 tau = vec3(0.065, 0.135, 0.30) * uAir;
  vec3 scatter = (1.0 - exp(-tau * mass)) / max(1.0 - exp(-tau), vec3(0.001));
  vec3 zenith = uZenith * mix(vec3(1.0), scatter * rayleighPhase(mu), 0.19 * (1.0 - uOvercast));
  vec3 c = mix(uHorizon, zenith, smoothstep(0.0, 0.76, pow(h, 0.52)));
  c = mix(uGroundColor, c, smoothstep(-0.12, 0.0, d.y));
  // A warm band along the solar horizon at sunrise and sunset.
  float sunset = 1.0 - smoothstep(0.0, 0.4, abs(uSunDir.y));
  float glow = 0.042 * aerosolPhase(mu) + 1.1 * pow(max(mu, 0.0), 420.0);
  vec3 band = vec3(0.68, 0.25, 0.06) * sunset * exp(-8.0 * h) * max(mu, 0.0);
  c += uSunColor * (glow + band) * (1.0 - 0.85 * uOvercast) * smoothstep(-0.1, 0.05, d.y);
  return c;
}
`;

export interface SkyUniforms {
  [uniform: string]: THREE.IUniform;
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uZenith: { value: THREE.Color };
  uHorizon: { value: THREE.Color };
  uGroundColor: { value: THREE.Color };
  uOvercast: { value: number };
  uAir: { value: number };
  uStars: { value: number };
  /** How much of the sun's (or moon's) disc is in view: 0 with a mushroom cloud in front of it. */
  uDisc: { value: number };
}

const DAY_ZENITH = new THREE.Color(0.14, 0.32, 0.72);
const DAY_HORIZON = new THREE.Color(0.6, 0.74, 0.9);
const DUSK_ZENITH = new THREE.Color(0.13, 0.16, 0.36);
const DUSK_HORIZON = new THREE.Color(0.95, 0.5, 0.26);
const NIGHT_ZENITH = new THREE.Color(0.011, 0.019, 0.05);
const NIGHT_HORIZON = new THREE.Color(0.05, 0.072, 0.13);
const SUN_DAY = new THREE.Color(1.0, 0.96, 0.88);
const SUN_DUSK = new THREE.Color(1.0, 0.5, 0.22);
const _white = new THREE.Color();
const MOON = new THREE.Color(0.58, 0.7, 1.0);
/** What the whole night sky sheds on the ground: bright enough to fly by, blue enough to be night. */
const NIGHT_SKYLIGHT = new THREE.Color(0.17, 0.24, 0.42);
const OVERCAST = new THREE.Color(0.5, 0.53, 0.57);

const ss = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep(x, a, b);

/** Sky dome, sun and ambient light, and the fog that matches them. */
export class Sky {
  readonly uniforms: SkyUniforms = {
    uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5).normalize() },
    uSunColor: { value: new THREE.Color(1, 1, 1) },
    uZenith: { value: new THREE.Color() },
    uHorizon: { value: new THREE.Color() },
    uGroundColor: { value: new THREE.Color() },
    uOvercast: { value: 0 },
    uAir: { value: 1 },
    uStars: { value: 0 },
    uDisc: { value: 1 },
  };
  readonly sun = new SunLight(0xffffff, 3);
  readonly hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  readonly fog = new THREE.FogExp2(0xffffff, 0.0001);
  private dome: THREE.Mesh;
  /** 0 at night, 1 in full daylight. */
  daylight = 1;
  /** Hours, 0–24. */
  timeOfDay = 10;
  /** 0 clear … 1 fully overcast; set by the weather. */
  overcast = 0;
  /** Extra fog density multiplier from the weather. */
  haze = 1;

  constructor(private engine: Engine) {
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
          // The unit sphere sits inside the 1.2 m near plane on classic-depth
          // GPUs. Pin it inside clip space for both depth conventions.
          gl_Position = vec4(p.xy, 0.5 * p.w, p.w);
        }`,
      fragmentShader: /* glsl */ `
        ${SKY_GLSL}
        uniform float uStars, uDisc;
        varying vec3 vDir;
        float hash13(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.zyx + 31.32);
          return fract((p.x + p.y) * p.z);
        }
        void main() {
          vec3 d = normalize(vDir);
          vec3 c = skyColor(d);
          float s = dot(d, uSunDir);
          // Sun (or moon) disc.
          c += uSunColor * smoothstep(0.99955, 0.9998, s) * 26.0 * (1.0 - uOvercast) * uDisc;
          // Stars.
          if (uStars > 0.01 && d.y > 0.0) {
            vec3 q = d * 420.0;
            vec3 g = floor(q);
            float h = hash13(g);
            // A soft round point inside the cell, not the whole cell.
            float r = length(fract(q) - 0.5);
            float star = step(0.9972, h) * (0.35 + 0.65 * hash13(g + 7.0)) * smoothstep(0.42, 0.1, r);
            c += vec3(star) * uStars * smoothstep(0.0, 0.25, d.y) * (1.0 - uOvercast);
          }
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), mat);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -1000;
    engine.scene.add(this.dome);
    const q = engine.quality;
    this.sun.castShadow = q.shadows;
    const shadow = this.sun.shadow;
    shadow.mapSize.setScalar(q.shadowMapSize);
    shadow.radius = q.shadowSoftness;
    shadow.camera.far = q.shadowNear;
    shadow.bias = -0.00012;
    engine.scene.add(this.sun, this.hemi);
    engine.scene.fog = this.fog;
    this.setTime(this.timeOfDay);
  }

  /** Set the time of day in hours and refresh every colour that depends on it. */
  setTime(hours: number): void {
    this.timeOfDay = ((hours % 24) + 24) % 24;
    const u = this.uniforms;
    const theta = (Math.PI * (this.timeOfDay - 6)) / 12;
    const elev = Math.sin(theta) * 1.02; // sine of sun elevation, roughly
    const el = Math.asin(THREE.MathUtils.clamp(elev * 0.88, -1, 1));
    const sunDir = new THREE.Vector3(Math.cos(theta) * Math.cos(el), Math.sin(el), Math.sin(theta) * 0.55 * Math.cos(el) + 0.25).normalize();

    const day = ss(-0.02, 0.32, elev);
    const night = 1 - ss(-0.28, -0.04, elev);
    const dusk = Math.max(0, 1 - day - night);
    this.daylight = THREE.MathUtils.clamp(day + 0.35 * dusk, 0, 1);

    const zen = u.uZenith.value.setRGB(0, 0, 0), hor = u.uHorizon.value.setRGB(0, 0, 0);
    const add = (c: THREE.Color, a: THREE.Color, w: number) => c.setRGB(c.r + a.r * w, c.g + a.g * w, c.b + a.b * w);
    add(zen, DAY_ZENITH, day); add(zen, DUSK_ZENITH, dusk); add(zen, NIGHT_ZENITH, night);
    add(hor, DAY_HORIZON, day); add(hor, DUSK_HORIZON, dusk); add(hor, NIGHT_HORIZON, night);
    // Overcast flattens everything toward grey, scaled by how much light there is.
    const grey = OVERCAST.clone().multiplyScalar(0.06 + 0.94 * this.daylight);
    zen.lerp(grey.clone().multiplyScalar(0.75), this.overcast);
    hor.lerp(grey, this.overcast);
    u.uGroundColor.value.copy(hor).multiplyScalar(0.92);
    u.uOvercast.value = this.overcast;
    u.uStars.value = night;
    u.uAir.value = Math.exp(-Math.max(0, this.engine.camera.position.y) / 8200);
    zen.multiplyScalar(1 - (1 - u.uAir.value) * 0.62 * day * (1 - this.overcast));

    // The light source: sun by day, moon by night (opposite side of the sky).
    const sunCol = SUN_DAY.clone().lerp(SUN_DUSK, 1 - ss(0.0, 0.35, elev));
    if (elev > -0.08) {
      u.uSunDir.value.copy(sunDir);
      u.uSunColor.value.copy(sunCol);
      this.sun.color.copy(sunCol);
      this.sun.intensity = 3.2 * ss(-0.06, 0.22, elev) * (1 - 0.8 * this.overcast);
    } else {
      u.uSunDir.value.copy(sunDir).multiplyScalar(-1);
      u.uSunDir.value.y = Math.abs(u.uSunDir.value.y) * 0.8 + 0.25;
      u.uSunDir.value.normalize();
      u.uSunColor.value.copy(MOON).multiplyScalar(0.35);
      this.sun.color.copy(MOON);
      this.sun.intensity = 1.7 * night * (1 - 0.6 * this.overcast);
    }
    this.hemi.color.copy(zen).lerp(hor, 0.5).lerp(NIGHT_SKYLIGHT, night);
    // By day the ground and clouds send back white light too: shade is cool, not blue.
    const pale = Math.max(this.hemi.color.r, this.hemi.color.g, this.hemi.color.b);
    this.hemi.color.lerp(_white.setScalar(pale * 0.92), 0.55 * this.daylight);
    this.hemi.groundColor.setRGB(0.36, 0.34, 0.28).multiplyScalar(0.3 + 0.7 * this.daylight);
    this.hemi.intensity = 2.3 - 0.25 * this.daylight + 0.5 * this.overcast * this.daylight;
    this.fog.color.copy(hor);
    this.fog.density = (2.0 / this.engine.quality.viewDistance) * this.haze;
    // Mist pools low after a cold night and burns off by mid-morning; a little lingers at dusk.
    const h = this.timeOfDay;
    const morning = ss(4.5, 6.5, h) * (1 - ss(8.5, 11.5, h));
    const evening = ss(17.5, 20, h) * (1 - ss(22, 24, h));
    const mist = (0.00006 + 0.00032 * morning + 0.00008 * evening + 0.00005 * night) * Math.min(this.haze, 2.5);
    setFogLayers(1400 + 600 * this.overcast, mist, 45 + 35 * morning);
  }

  /** A second dome sharing this one's material, for rendering the sky into an environment map. */
  envDome(): THREE.Mesh {
    const m = new THREE.Mesh(this.dome.geometry, this.dome.material);
    m.frustumCulled = false;
    return m;
  }

  update(heightAboveGround: number): void {
    const cam = this.engine.camera;
    this.dome.position.copy(cam.position);
    this.dome.scale.setScalar(1000);
    this.sun.position.copy(this.uniforms.uSunDir.value);
    // SunLight fits and texel-snaps two overlapping frustum slices to the active
    // camera (including on foot and drones). Widen their reach in steps aloft.
    if (this.sun.castShadow) {
      const q = this.engine.quality;
      const steps = Math.round(Math.log2(1 + Math.max(0, heightAboveGround) * 2 / q.shadowNear) * 4);
      const range = Math.min(q.shadowFar, q.shadowNear * 2 ** (steps / 4)) * (this.engine.relief >= 1 ? 0.5 : 1);
      this.sun.shadow.camera.far = range;
      this.sun.shadow.normalBias = 0.018 + 0.45 * range / q.shadowMapSize;
    }
    // Share the light with the haze and the particles.
    const u = this.uniforms;
    const e = this.engine;
    e.sunDir.value.copy(u.uSunDir.value);
    e.sunColor.value.copy(this.sun.color).multiplyScalar(this.sun.intensity / 3.2);
    setFogSun(u.uSunDir.value, u.uSunColor.value, (1 - 0.85 * this.overcast) * THREE.MathUtils.smoothstep(u.uSunDir.value.y, -0.1, 0.05));
  }
}
