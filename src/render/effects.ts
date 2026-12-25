import * as THREE from 'three';
import type { Engine } from './engine';
import { NOISE_GLSL, noiseUniforms } from './noise';
import { Sparks } from './sparks';

/** Light thrown on smoke and dust by the biggest blast going: position (scene) and strength. */
const blastLight = { value: new THREE.Vector4(0, 0, 0, 0) };

/**
 * Soft puffs with per-particle size and colour, in world space. The living ones are kept
 * packed at the front, oldest first, so an idle pool costs nothing and a busy one uploads
 * only what it draws.
 */
class ParticlePool {
  readonly points: THREE.Points;
  readonly n: number;
  private geo: THREE.BufferGeometry;
  private posAttr: THREE.BufferAttribute;
  private colAttr: THREE.BufferAttribute;
  private dataAttr: THREE.BufferAttribute;
  // World position (doubles), velocity, life.
  private px: Float64Array;
  private py: Float64Array;
  private pz: Float64Array;
  private vx: Float32Array;
  private vy: Float32Array;
  private vz: Float32Array;
  private age: Float32Array;
  private life: Float32Array;
  private size0: Float32Array;
  private size1: Float32Array;
  private drag: Float32Array;
  private buoy: Float32Array;
  private seed: Float32Array;
  private heat: Float32Array;
  private rgba: Float32Array;
  private count = 0;
  readonly uniforms = { uScale: { value: 400 } };

  constructor(engine: Engine, n: number, additive: boolean) {
    this.n = n;
    this.px = new Float64Array(n); this.py = new Float64Array(n); this.pz = new Float64Array(n);
    this.vx = new Float32Array(n); this.vy = new Float32Array(n); this.vz = new Float32Array(n);
    this.age = new Float32Array(n).fill(1);
    this.life = new Float32Array(n).fill(1);
    this.size0 = new Float32Array(n); this.size1 = new Float32Array(n);
    this.drag = new Float32Array(n); this.buoy = new Float32Array(n);
    this.seed = new Float32Array(n); this.heat = new Float32Array(n);
    this.rgba = new Float32Array(n * 4);
    this.geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    // Size, age (0–1), seed, heat.
    this.dataAttr = new THREE.BufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', this.posAttr);
    this.geo.setAttribute('color', this.colAttr);
    this.geo.setAttribute('puff', this.dataAttr);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
        ...this.uniforms,
        uSunDir: engine.sunDir,
        uSunColor: engine.sunColor,
        uHdr: engine.hdrGain,
        uBlast: blastLight,
        ...noiseUniforms(),
      },
      defines: additive ? { ADDITIVE: 1 } : {},
      transparent: true,
      depthWrite: false,
      fog: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: /* glsl */ `
        attribute vec4 color;
        attribute vec4 puff;
        uniform float uScale;
        uniform vec3 uSunDir;
        uniform vec4 uBlast;
        varying vec4 vColor;
        varying vec3 vPuff;
        varying vec3 vSun;
        varying float vBlast;
        #include <fog_pars_vertex>
        void main() {
          vColor = color;
          vPuff = puff.yzw;
          vSun = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
          vec3 toBlast = position - uBlast.xyz;
          vBlast = uBlast.w / (1.0 + dot(toBlast, toBlast) * 0.012);
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          float px = puff.x * uScale / max(-mvPosition.z, 0.5);
          // A puff that fills the view is thinned out rather than drawn at full weight.
          vColor.a *= 1.0 - smoothstep(420.0, 1500.0, px) * 0.85;
          gl_PointSize = min(px, 700.0);
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunColor;
        uniform float uHdr;
        varying vec4 vColor;
        varying vec3 vPuff;
        varying vec3 vSun;
        varying float vBlast;
        ${NOISE_GLSL}
        #include <fog_pars_fragment>
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          d.y = -d.y;
          float r2 = dot(d, d) * 4.0;
          if (r2 > 1.0) discard;
          float vLife = vPuff.x, vSeed = vPuff.y;
          // Each puff has its own turned, slowly churning shape rather than a perfect disc.
          float ang = vSeed * 6.2831 + vLife * (vSeed - 0.5) * 3.0;
          vec2 q = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * d;
          vec2 at = q * (3.4 - vLife * 0.9) + vSeed * vec2(57.0, 23.0);
          vec4 n1 = field4(at + vec2(0.0, vLife * 0.5));
          vec4 n2 = field4(at * 2.7 + n1.gb * 1.4);
          float n = n1.r * 0.58 + n2.r * 0.28 + n2.a * 0.14;
          float shape = 1.0 - r2;
          // Cauliflower edges: noise eats into the rim, the middle stays dense.
          float body = smoothstep(0.06, 0.85, shape * 1.2 + (n - 0.5) * 1.5);
        #ifdef ADDITIVE
          // Fire: white-hot at the core and when young, cooling to orange, then a dull red.
          float cool = clamp(vLife * 1.2 + (1.0 - shape) * 0.5 + (0.5 - n) * 0.9, 0.0, 1.0);
          vec3 hot = vec3(1.0, 0.86, 0.62);
          vec3 c = mix(hot, vColor.rgb, smoothstep(0.0, 0.45, cool));
          c = mix(c, vec3(0.55, 0.1, 0.03), smoothstep(0.55, 1.0, cool));
          float heat = 1.0 + 0.9 * (1.0 - smoothstep(0.0, 0.5, cool));
          gl_FragColor = vec4(c * uHdr * heat, vColor.a * body);
        #else
          // Smoke and dust: a lumpy ball lit by the sun on one side, self-shadowed through its middle.
          vec3 nrm = normalize(vec3(d * 2.0 + (vec2(n1.g, n2.g) - 0.5) * 1.7, sqrt(max(1.0 - r2, 0.0)) + 0.2));
          float sunLit = max(dot(nrm, vSun), 0.0);
          float sunS = max(uSunColor.r, max(uSunColor.g, uSunColor.b));
          vec3 light = vec3(0.62 - 0.12 * shape) + uSunColor * (0.75 * sunLit + 0.18 * pow(max(-vSun.z, 0.0), 4.0)) * (0.55 + 0.45 * n);
          light /= 0.7 + 0.45 * sunS;
          vec3 c = vColor.rgb * light * (0.62 + 0.76 * n);
          // Lit from within the scene by a blast, and burning at its own heart while it is fresh.
          c += (vColor.rgb * 0.6 + 0.06) * vec3(1.0, 0.52, 0.22) * vBlast * (0.4 + 0.6 * n);
          float burn = vPuff.z * (1.0 - smoothstep(0.02, 0.42, vLife + (0.5 - n) * 0.5));
          float t = burn * (0.35 + 1.1 * n2.b) * smoothstep(0.05, 0.75, shape + (n - 0.5));
          vec3 ember = mix(vec3(0.5, 0.05, 0.0), vec3(1.0, 0.34, 0.06), smoothstep(0.08, 0.4, t));
          ember = mix(ember, vec3(1.0, 0.82, 0.5), smoothstep(0.45, 0.95, t));
          c += ember * uHdr * smoothstep(0.06, 0.55, t) * 1.05;
          gl_FragColor = vec4(c, vColor.a * body);
        #endif
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
        }`,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 30;
    engine.scene.add(this.points);
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, s0: number, s1: number, r: number, g: number, b: number, a: number, drag = 0.5, buoy = 0, heat = 0): void {
    // Full: a new one takes the place of one of the oldest, which are nearly gone anyway.
    const i = this.count < this.n ? this.count++ : Math.floor(Math.random() * this.n * 0.3);
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.age[i] = 0; this.life[i] = life;
    this.size0[i] = s0; this.size1[i] = s1;
    this.drag[i] = drag; this.buoy[i] = buoy;
    this.seed[i] = Math.random(); this.heat[i] = heat;
    this.rgba[i * 4] = r; this.rgba[i * 4 + 1] = g; this.rgba[i * 4 + 2] = b; this.rgba[i * 4 + 3] = a;
  }

  /** Move every particle; `windX/Z` is the air they drift with. */
  update(dt: number, ox: number, oz: number, windX: number, windZ: number, scale: number, light: number): void {
    this.uniforms.uScale.value = scale;
    const pos = this.posAttr.array as Float32Array, col = this.colAttr.array as Float32Array, data = this.dataAttr.array as Float32Array;
    const { px, py, pz, vx, vy, vz, age, life, size0, size1, drag, buoy, seed, heat, rgba } = this;
    let w = 0;
    for (let i = 0; i < this.count; i++) {
      const t = age[i] / life[i];
      if (t >= 1) continue;
      if (w !== i) {
        px[w] = px[i]; py[w] = py[i]; pz[w] = pz[i];
        vx[w] = vx[i]; vy[w] = vy[i]; vz[w] = vz[i];
        age[w] = age[i]; life[w] = life[i];
        size0[w] = size0[i]; size1[w] = size1[i];
        drag[w] = drag[i]; buoy[w] = buoy[i];
        seed[w] = seed[i]; heat[w] = heat[i];
        rgba[w * 4] = rgba[i * 4]; rgba[w * 4 + 1] = rgba[i * 4 + 1]; rgba[w * 4 + 2] = rgba[i * 4 + 2]; rgba[w * 4 + 3] = rgba[i * 4 + 3];
      }
      age[w] += dt;
      const k = Math.min(1, drag[w] * dt);
      vx[w] += (windX - vx[w]) * k;
      vz[w] += (windZ - vz[w]) * k;
      vy[w] += buoy[w] * dt - vy[w] * k;
      px[w] += vx[w] * dt;
      py[w] += vy[w] * dt;
      pz[w] += vz[w] * dt;
      const a = w * 3, q = w * 4;
      pos[a] = px[w] - ox;
      pos[a + 1] = py[w];
      pos[a + 2] = pz[w] - oz;
      data[q] = size0[w] + (size1[w] - size0[w]) * Math.sqrt(t);
      data[q + 1] = t;
      data[q + 2] = seed[w];
      data[q + 3] = heat[w];
      col[q] = rgba[q] * light;
      col[q + 1] = rgba[q + 1] * light;
      col[q + 2] = rgba[q + 2] * light;
      col[q + 3] = rgba[q + 3] * Math.min(1, t * 8) * (1 - t) * (1 - t);
      w++;
    }
    this.count = w;
    this.points.visible = w > 0;
    if (!w) return;
    this.geo.setDrawRange(0, w);
    for (const [at, k] of [[this.posAttr, 3], [this.colAttr, 4], [this.dataAttr, 4]] as const) {
      at.clearUpdateRanges();
      at.addUpdateRange(0, w * k);
      at.needsUpdate = true;
    }
  }

  clear(): void {
    this.count = 0;
  }
}

/** Inputs the effects need from the game each frame. */
export interface EffectsFrame {
  dt: number;
  /** Rotor hub position (world) and radius. */
  hubX: number;
  hubY: number;
  hubZ: number;
  rotorRadius: number;
  /** Ground (or water, roof) height under the hub. */
  groundY: number;
  /** 0 terrain, 1 water, 2+ man-made surfaces. */
  surface: number;
  /** Rotor downwash strength 0–1 (thrust relative to weight, times rotor speed). */
  wash: number;
  /** Dust colour for the ground under the aircraft. */
  dust: THREE.Color;
  /** Engine exhaust point (world) and the aircraft's velocity. */
  exX: number;
  exY: number;
  exZ: number;
  velX: number;
  velY: number;
  velZ: number;
  health: number;
  destroyed: boolean;
  windX: number;
  windZ: number;
  /** Rain or snow rate 0–1. */
  precip: number;
  snow: boolean;
  /** Camera velocity (world), to streak the rain. */
  camVX: number;
  camVY: number;
  camVZ: number;
  daylight: number;
}

const RAIN_BOX = 90;

/** Foam seen from above, the bow at the top: churned water close behind, and two arms spreading as they fade. */
function wakeTexture(): THREE.Texture {
  const W = 128, H = 256, c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!, im = g.createImageData(W, H);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // Blotches at two sizes, so the foam breaks up.
  const grid = (n: number) => { const v = Array.from({ length: (n + 1) * (n * 2 + 1) }, rnd); return (x: number, y: number) => {
    const u = x * n, w = y * n * 2, i = Math.min(n - 1, Math.floor(u)), j = Math.min(n * 2 - 1, Math.floor(w)), a = u - i, b = w - j, at = (p: number, q: number) => v[q * (n + 1) + p];
    return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
  }; };
  const coarse = grid(9), fine = grid(26);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = y / H, u = Math.abs((x + 0.5) / W - 0.5) * 2;
    const noise = 0.55 * coarse(x / W, v) + 0.45 * fine(x / W, v), fade = (1 - v) ** 1.3 * Math.min(1, v * 14);
    const arm = 0.3 + 0.62 * v, width = 0.05 + 0.09 * v;
    const arms = Math.exp(-(((u - arm) / width) ** 2)) * 1.15, churn = Math.exp(-((u / (0.24 + 0.14 * v)) ** 2)) * Math.min(1, Math.max(0, (v - 0.22) * 6)) * 0.8;
    const f = Math.max(0, Math.min(1, ((arms + churn) * (0.35 + 1.25 * noise) - 0.42) * 2.2)) * fade * Math.min(1, (1 - u) * 12);
    const k = (y * W + x) * 4;
    im.data[k] = 228; im.data[k + 1] = 240; im.data[k + 2] = 244; im.data[k + 3] = Math.round(255 * f);
  }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Particles owed to one aircraft's smoke and fire trail. */
export interface TrailState {
  smoke: number;
  fire: number;
  foam?: number;
}

/**
 * Particle effects: rotor downwash dust and spray, engine smoke and fire when
 * damaged, an explosion when destroyed, and rain or snow around the camera.
 */
export class Effects {
  private soft: ParticlePool;
  private fire: ParticlePool;
  private rain: THREE.LineSegments;
  private rainPos: Float32Array;
  private rainOff: Float32Array;
  private rainMat: THREE.LineBasicMaterial;
  private snow: THREE.Points;
  private snowMat: THREE.PointsMaterial;
  private drops: number;
  private washAcc = 0;
  /** Foam behind vehicles in the water: as many as are swimming this frame are shown. */
  private readonly wakes: THREE.Mesh[] = [];
  private wakesUsed = 0;
  private wakeTex: THREE.Texture | null = null;
  private lastLight = 1;
  private readonly arc = { left: 0, burn: false, u: 0, v: 0, y: 0, owed: 0 };
  private ownTrail: TrailState = { smoke: 0, fire: 0 };
  private wasDestroyed = false;
  readonly sparks: Sparks;
  readonly flashLight = new THREE.PointLight(0xffa040, 0, 140, 1.6);
  private rnd = Math.random;

  constructor(private engine: Engine) {
    const q = engine.qualityName;
    this.soft = new ParticlePool(engine, q === 'low' ? 1800 : 3600, false);
    this.fire = new ParticlePool(engine, q === 'low' ? 700 : 1400, true);
    this.sparks = new Sparks(engine, q === 'low' ? 500 : 1400);
    this.drops = q === 'low' ? 1800 : q === 'medium' ? 3600 : 6000;

    this.rainOff = new Float32Array(this.drops * 3);
    for (let i = 0; i < this.rainOff.length; i++) this.rainOff[i] = (this.rnd() - 0.5) * RAIN_BOX;
    this.rainPos = new Float32Array(this.drops * 6);
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.rainMat = new THREE.LineBasicMaterial({ color: 0xaab4c0, transparent: true, opacity: 0, depthWrite: false, fog: false });
    this.rain = new THREE.LineSegments(rg, this.rainMat);
    this.rain.frustumCulled = false;
    this.rain.renderOrder = 40;
    engine.scene.add(this.rain);

    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.drops * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.snowMat = new THREE.PointsMaterial({ color: 0xffffff, size: 0.09, transparent: true, opacity: 0, depthWrite: false, fog: false });
    this.snow = new THREE.Points(sg, this.snowMat);
    this.snow.frustumCulled = false;
    this.snow.renderOrder = 40;
    engine.scene.add(this.snow);
    engine.scene.add(this.flashLight);
  }

  /** Grey smoke, dust or spray: lit by the sky, drifting with the wind. `heat` 1: it starts as rolling fire. */
  smoke(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, s0: number, s1: number, r: number, g: number, b: number, a: number, drag = 0.6, buoy = 0, heat = 0): void {
    this.soft.emit(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, a, drag, buoy, heat);
  }

  /** Where a blast lights the smoke round it from (world), and how strongly. */
  setBlast(x: number, y: number, z: number, strength: number): void {
    blastLight.value.set(x, y, z, strength);
  }

  /** Fire, sparks and glows: additive and self-lit. */
  glow(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, s0: number, s1: number, r: number, g: number, b: number, a: number, drag = 1.5, buoy = 0): void {
    this.fire.emit(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, a, drag, buoy);
  }

  /** A welder at work on a hull: a hard blue-white point that stutters, sparks falling from it, a little smoke. */
  weld(w: { on: boolean; x: number; y: number; z: number; hx: number; hz: number; heading: number }, dt: number): void {
    if (!w.on) return;
    const r = this.rnd, A = this.arc;
    A.left -= dt;
    if (A.left <= 0) {
      // A seam at a time, somewhere along either side or an end.
      A.left = 0.9 + 1.4 * r();
      A.burn = !A.burn;
      const side = r() < 0.5 ? -1 : 1, end = r() < 0.25;
      A.u = end ? w.hx * (r() * 1.4 - 0.7) : side * w.hx * 1.01;
      A.v = end ? side * w.hz * 1.01 : w.hz * (r() * 1.4 - 0.7);
      A.y = -0.35 + 0.9 * r();
    }
    if (!A.burn) return;
    const c = Math.cos(w.heading), s = Math.sin(w.heading);
    const x = w.x + A.u * c - A.v * s, z = w.z + A.u * s + A.v * c, y = w.y + A.y;
    if (r() < 0.75) this.fire.emit(x, y, z, 0, 0, 0, 0.05, 0.16 + 0.3 * r(), 0.1, 0.75, 0.88, 1, 0.9, 0, 0);
    A.owed += dt * 55;
    for (; A.owed >= 1; A.owed--) {
      const a = r() * Math.PI * 2, k = 0.6 + 2.2 * r();
      this.fire.emit(x, y, z, Math.cos(a) * k, 0.4 + 2 * r(), Math.sin(a) * k, 0.25 + 0.45 * r(), 0.035, 0.012, 1, 0.72, 0.32, 1, 0.6, -9);
    }
    if (r() < dt * 7) this.soft.emit(x, y + 0.1, z, 0, 0.5, 0, 1.6, 0.1, 0.8, 0.72, 0.74, 0.78, 0.14, 0.6, 0.6);
  }

  /** Forget everything in flight (after a respawn). */
  reset(): void {
    this.soft.clear();
    this.fire.clear();
    this.sparks.clear();
    this.wasDestroyed = false;
    this.flashLight.intensity = 0;
  }

  update(f: EffectsFrame): void {
    const dt = f.dt;
    const o = this.engine.origin;
    if (dt > 0) {
      this.wakes.forEach((m, i) => (m.visible = i < this.wakesUsed));
      this.wakesUsed = 0;
      this.emitWash(f);
      this.emitDamage(f);
    }
    const cam = this.engine.camera;
    const scale = (this.engine.renderer.domElement.height * 0.5) / Math.tan((cam.fov * Math.PI) / 360);
    const light = 0.3 + 0.7 * f.daylight;
    this.lastLight = 0.08 + 0.92 * f.daylight;
    this.soft.update(dt, o.x, o.z, f.windX, f.windZ, scale, light);
    this.fire.update(dt, o.x, o.z, f.windX * 0.5, f.windZ * 0.5, scale, 1);
    this.sparks.update(dt);
    this.flashLight.intensity *= Math.exp(-dt * 3.5);
    if (f.destroyed) this.flashLight.intensity = Math.max(this.flashLight.intensity, 60 + 40 * this.rnd());
    this.flashLight.position.set(f.exX - o.x, f.exY + 1.5, f.exZ - o.z);
    this.updatePrecip(f);
  }

  private emitWash(f: EffectsFrame): void {
    const r = this.rnd;
    const R = f.rotorRadius;
    const h = f.hubY - f.groundY;
    const reach = 2.4 * R;
    if (f.wash < 0.05 || h > reach || h < -1) {
      this.washAcc = 0;
      return;
    }
    const k = f.wash * (1 - h / reach);
    const water = f.surface === 1;
    const paved = f.surface >= 2;
    // Paved surfaces throw up little; water throws up the most.
    const rate = k * (water ? 260 : paved ? 40 : 150) * (0.5 + R / 16);
    this.washAcc += rate * f.dt;
    const c = f.dust;
    while (this.washAcc >= 1) {
      this.washAcc -= 1;
      const a = r() * Math.PI * 2;
      const rad = R * (0.35 + 0.8 * r());
      const speed = (7 + 10 * r()) * k * (0.6 + R / 12);
      const x = f.hubX + Math.cos(a) * rad, z = f.hubZ + Math.sin(a) * rad;
      if (water) {
        this.soft.emit(x, f.groundY + 0.3, z, Math.cos(a) * speed, 0.8 + 2.5 * r(), Math.sin(a) * speed, 1.2 + r() * 1.4, 1.2, 5 + R * 0.4, 0.88, 0.92, 0.95, 0.42 * k + 0.1, 0.9, -0.6);
      } else {
        const s = 0.85 + 0.3 * r();
        this.soft.emit(x, f.groundY + 0.4, z, Math.cos(a) * speed, 0.5 + 2.2 * r(), Math.sin(a) * speed, 1.6 + r() * 1.8, 1.5, 6 + R * 0.5, c.r * s, c.g * s, c.b * s, (paved ? 0.18 : 0.38) * k + 0.05, 0.7, 0.4);
      }
    }
  }

  /**
   * A vehicle in the water: spray off the bow to both sides, and the foam spreading out behind
   * it on the surface. (x, z) is its middle, (fx, fz) the way it points, `half` half its length and width.
   */
  wake(st: TrailState, x: number, z: number, fx: number, fz: number, vx: number, vz: number, half: [number, number], dt: number): void {
    const r = this.rnd, along = vx * fx + vz * fz, speed = Math.abs(along), dir = along < 0 ? -1 : 1;
    const k = Math.min(1, speed / 7), plunge = Math.max(0, speed - 9), [L, W] = half;
    const o = this.engine.origin, len = L * 2 + 3 + 13 * k;
    if (speed > 0.3) {
      const m = (this.wakes[this.wakesUsed] ??= this.newWake());
      this.wakesUsed++;
      const back = -dir * (len / 2 - L - 0.4);
      m.position.set(x + fx * back - o.x, 0.07, z + fz * back - o.z);
      m.rotation.y = Math.atan2(-fx * dir, -fz * dir);
      m.scale.set(W * 2 + 2.4 + 4.5 * k, 1, len);
      (m.material as THREE.MeshBasicMaterial).opacity = 0.75 * k;
      (m.material as THREE.MeshBasicMaterial).color.setScalar(this.lastLight);
    }
    st.foam = Math.min(12, (st.foam ?? 0) + (speed < 0.8 ? 0 : 70 * k + Math.min(160, plunge * 20)) * dt);
    while (st.foam >= 1) {
      st.foam -= 1;
      const side = r() < 0.5 ? -1 : 1, a = dir * L * (0.72 + 0.28 * r()), w = side * W * (0.85 + 0.2 * r());
      const out = side * (0.7 + 1.5 * r()) * (0.4 + k), up = (0.3 + 1.1 * r()) * (0.3 + k) + plunge * 0.35 * r();
      this.soft.emit(x + fx * a - fz * w, 0.08, z + fz * a + fx * w, vx * 0.55 - fz * out, up, vz * 0.55 + fx * out,
        0.4 + 0.35 * r(), 0.1, 0.32 + 0.35 * r() + Math.min(1.5, plunge * 0.12), 0.92, 0.96, 0.98, 0.32, 0.9, -3.6);
    }
  }

  private newWake(): THREE.Mesh {
    this.wakeTex ??= wakeTexture();
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: this.wakeTex, transparent: true, depthWrite: false, fog: true }));
    m.renderOrder = 2;
    m.frustumCulled = false;
    this.engine.scene.add(m);
    return m;
  }

  private emitDamage(f: EffectsFrame): void {
    if (f.destroyed && !this.wasDestroyed) {
      this.blowUp(f.exX, f.exY, f.exZ, f.velX, f.velZ);
      this.flashLight.intensity = 320;
    }
    this.wasDestroyed = f.destroyed;
    this.trail(this.ownTrail, f.exX, f.exY, f.exZ, f.velX, f.velY, f.velZ, f.health, f.destroyed, f.dt);
  }

  /** An aircraft blowing up: burning fuel rolling out and up into black smoke, and hot fragments. */
  blowUp(x: number, y: number, z: number, vx: number, vz: number): void {
    const r = this.rnd;
    for (let i = 0; i < 70; i++) {
      const a = r() * Math.PI * 2, e = r() * Math.PI - Math.PI / 2, s = 3 + 13 * r();
      this.soft.emit(x, y, z, Math.cos(a) * Math.cos(e) * s + vx * 0.35, Math.abs(Math.sin(e)) * s + 3, Math.sin(a) * Math.cos(e) * s + vz * 0.35, 3 + 4 * r(), 2.5, 11 + 9 * r(), 0.075, 0.068, 0.062, 0.95, 0.9, 2.2, 0.8 + 0.5 * r());
    }
    for (let i = 0; i < 26; i++) {
      const a = r() * Math.PI * 2, s = 4 + 14 * r();
      this.fire.emit(x, y, z, Math.cos(a) * s + vx * 0.3, 2 + 9 * r(), Math.sin(a) * s + vz * 0.3, 0.3 + 0.5 * r(), 2, 6 + 4 * r(), 1.0, 0.38 + 0.25 * r(), 0.08, 0.4, 2.2, 3);
    }
    for (let i = 0; i < 70; i++) {
      const a = r() * Math.PI * 2, s = 12 + 42 * r();
      this.sparks.add(x, y, z, Math.cos(a) * s + vx * 0.4, 4 + 30 * r(), Math.sin(a) * s + vz * 0.4, 0.7 + 1.6 * r(), 0.018 + 0.02 * r(), 0.022, 3, 1.7, 0.7);
    }
  }

  /**
   * Smoke from a damaged engine, thick and black once burning, and fire when
   * it is badly hit or wrecked. `st` keeps each aircraft's emission steady.
   */
  trail(st: TrailState, x: number, y: number, z: number, vx: number, vy: number, vz: number, health: number, destroyed: boolean, dt: number): void {
    const r = this.rnd;
    const smoke = destroyed ? 15 : health < 0.6 ? 6 + 24 * (0.6 - health) : 0;
    st.smoke += smoke * dt;
    while (st.smoke >= 1) {
      st.smoke -= 1;
      const g = destroyed || health < 0.3 ? 0.06 : 0.32;
      this.soft.emit(x + (r() - 0.5), y, z + (r() - 0.5), vx * 0.6 + (r() - 0.5) * 1.5, vy * 0.6 + 1.5 + r(), vz * 0.6 + (r() - 0.5) * 1.5, 4 + 4 * r(), 0.7, 8 + 7 * r(), g, g * 0.97, g * 0.94, destroyed ? 0.42 : 0.4, 0.35, 2.6);
    }
    const fire = destroyed ? 40 : health < 0.3 ? 22 : 0;
    st.fire += fire * dt;
    while (st.fire >= 1) {
      st.fire -= 1;
      this.fire.emit(x + (r() - 0.5) * 1.2, y + (r() - 0.5) * 0.6, z + (r() - 0.5) * 1.2, vx * 0.8, vy * 0.8 + 2 + 2 * r(), vz * 0.8, 0.35 + 0.35 * r(), 1.4, 0.4, 1.0, 0.42 + 0.3 * r(), 0.1, 0.55, 1.5, 4);
    }
  }

  private updatePrecip(f: EffectsFrame): void {
    const rain = f.snow ? 0 : f.precip;
    const snow = f.snow ? f.precip : 0;
    this.rain.visible = rain > 0.02;
    this.snow.visible = snow > 0.02;
    if (!this.rain.visible && !this.snow.visible) return;
    const cam = this.engine.camera.position;
    const dt = f.dt;
    const fall = f.snow ? 1.3 : 9.5;
    // Drop velocity relative to the camera: falling, blown by the wind, and the camera's own motion.
    const rvx = f.windX - f.camVX, rvy = -fall - f.camVY, rvz = f.windZ - f.camVZ;
    const half = RAIN_BOX / 2;
    const off = this.rainOff;
    const n = Math.floor(this.drops * f.precip);
    const t = this.engine.timeUniform.value;
    for (let i = 0; i < this.drops; i++) {
      let x = off[i * 3] + rvx * dt, y = off[i * 3 + 1] + rvy * dt, z = off[i * 3 + 2] + rvz * dt;
      if (f.snow) {
        x += Math.sin(t * 1.3 + i) * 0.6 * dt;
        z += Math.cos(t * 1.1 + i * 1.7) * 0.6 * dt;
      }
      // Wrap into the box around the camera.
      x = ((((x + half) % RAIN_BOX) + RAIN_BOX) % RAIN_BOX) - half;
      y = ((((y + half) % RAIN_BOX) + RAIN_BOX) % RAIN_BOX) - half;
      z = ((((z + half) % RAIN_BOX) + RAIN_BOX) % RAIN_BOX) - half;
      off[i * 3] = x; off[i * 3 + 1] = y; off[i * 3 + 2] = z;
    }
    if (this.rain.visible) {
      const p = this.rainPos;
      // Streak length is the distance moved in 1/30 s, so fast flight stretches the rain.
      const sl = 1 / 30;
      for (let i = 0; i < this.drops; i++) {
        const live = i < n;
        const x = cam.x + off[i * 3], y = cam.y + off[i * 3 + 1], z = cam.z + off[i * 3 + 2];
        p[i * 6] = x; p[i * 6 + 1] = live ? y : -1e5; p[i * 6 + 2] = z;
        p[i * 6 + 3] = x - rvx * sl; p[i * 6 + 4] = live ? y - rvy * sl : -1e5; p[i * 6 + 5] = z - rvz * sl;
      }
      (this.rain.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      this.rainMat.opacity = 0.18 + 0.25 * rain;
      this.rainMat.color.setRGB(0.55, 0.6, 0.66).multiplyScalar(0.25 + 0.75 * f.daylight);
    }
    if (this.snow.visible) {
      const attr = this.snow.geometry.getAttribute('position') as THREE.BufferAttribute;
      const p = attr.array as Float32Array;
      for (let i = 0; i < this.drops; i++) {
        p[i * 3] = cam.x + off[i * 3];
        p[i * 3 + 1] = i < n ? cam.y + off[i * 3 + 1] : -1e5;
        p[i * 3 + 2] = cam.z + off[i * 3 + 2];
      }
      attr.needsUpdate = true;
      this.snowMat.opacity = 0.85;
      this.snowMat.color.setScalar(0.3 + 0.7 * f.daylight);
    }
  }
}
