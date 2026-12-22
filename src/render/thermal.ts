import * as THREE from 'three';

/** The gunship sensor's pictures: infrared with hot shown white or black, and daylight TV. */
export type SensorMode = 'tv' | 'whot' | 'bhot';
export const SENSOR_MODES: SensorMode[] = ['whot', 'bhot', 'tv'];
export const SENSOR_LABEL: Record<SensorMode, string> = { tv: 'TV', whot: 'IR WHT', bhot: 'IR BHT' };

/**
 * The gunship's sensor as a full-screen pass. The scene is drawn into a linear HDR target, then
 * read as heat: warm colours and bright light (fire, engines, burning wrecks) run hot, green
 * growth and water cold. Auto-gain stretches the picture about its own level, edges are
 * sharpened the way a sensor's processing does, and a little noise and bloom on hot spots finish
 * it. TV is the daylight camera: the scene in muted colour, sharpened and noisy.
 */
export class ThermalSensor {
  /** The picture the sensor shows. */
  mode: SensorMode = 'whot';
  /** The sensor view is up: the engine draws the frame through this pass. */
  on = false;
  private target: THREE.WebGLRenderTarget;
  private quad: THREE.Mesh;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private material: THREE.ShaderMaterial;
  private size = new THREE.Vector2();
  /** Auto-gain: the level the picture is stretched about, eased toward the scene's own. */
  private level = 0.3;

  constructor(private renderer: THREE.WebGLRenderer, samples: number) {
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples, depthBuffer: true });
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: this.target.texture },
        uRes: { value: new THREE.Vector2(1, 1) },
        uTime: { value: 0 },
        uMode: { value: 1 },
        uLevel: { value: 0.3 },
        uExposure: { value: 1 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tScene;
        uniform vec2 uRes;
        uniform float uTime, uMode, uLevel, uExposure;
        varying vec2 vUv;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        // Heat from colour: reds and bright light hot, greens cool.
        float heat(vec2 uv) {
          vec3 c = texture2D(tScene, uv).rgb * uExposure;
          float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
          float warm = max(0.0, c.r - c.g * 0.85) + max(0.0, c.r + c.g - 2.2 * c.b) * 0.25;
          float h = l * 0.55 + warm * 1.6 - max(0.0, c.g - c.r) * 0.6;
          return 1.0 - exp(-max(h, 0.0) * 2.2);
        }
        vec3 tv(vec2 uv) { return texture2D(tScene, uv).rgb * uExposure; }
        void main() {
          vec2 px = 1.0 / uRes;
          float grain = hash(floor(vUv * uRes) + fract(uTime * 23.0) * 131.0) - 0.5;
          // Fixed-pattern column noise, as a focal-plane array shows.
          float column = hash(vec2(floor(vUv.x * uRes.x), 7.0)) - 0.5;
          if (uMode < 0.5) {
            vec3 c = tv(vUv);
            vec3 b = (tv(vUv + vec2(px.x, 0.0)) + tv(vUv - vec2(px.x, 0.0)) + tv(vUv + vec2(0.0, px.y)) + tv(vUv - vec2(0.0, px.y))) * 0.25;
            c += (c - b) * 1.2;
            c = max(c, 0.0);
            c = c / (1.0 + c);
            float g = dot(c, vec3(0.299, 0.587, 0.114));
            c = mix(vec3(g), c, 0.35);
            c += grain * 0.04;
            gl_FragColor = vec4(pow(clamp(c, 0.0, 1.0), vec3(0.8)), 1.0);
            return;
          }
          float h = heat(vUv);
          float b = (heat(vUv + vec2(px.x, 0.0)) + heat(vUv - vec2(px.x, 0.0)) + heat(vUv + vec2(0.0, px.y)) + heat(vUv - vec2(0.0, px.y))) * 0.25;
          h += (h - b) * 1.6;
          // Bloom round the hottest spots: blasts and fires flare in the sensor.
          float bloom = 0.0;
          for (int i = 0; i < 8; i++) {
            float a = float(i) * 0.785398;
            bloom += max(0.0, heat(vUv + vec2(cos(a), sin(a)) * px * 6.0) - 0.8);
          }
          float v = clamp((h - uLevel) * 1.8 + 0.42, 0.0, 1.0) + bloom * 0.12;
          v += grain * 0.05 + column * 0.025;
          v = clamp(v, 0.0, 1.0);
          if (uMode > 1.5) v = 1.0 - v;
          gl_FragColor = vec4(vec3(v), 1.0);
        }`,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  /** Step to the next picture. */
  cycle(): void {
    const i = SENSOR_MODES.indexOf(this.mode);
    this.mode = SENSOR_MODES[(i + 1) % SENSOR_MODES.length];
  }

  /** Draw the scene through the sensor. `daylight` 0–1 sets where the auto-gain settles. */
  render(scene: THREE.Scene, camera: THREE.Camera, dt: number, daylight: number, exposure: number, scale = 1): void {
    const r = this.renderer;
    r.getDrawingBufferSize(this.size).multiplyScalar(scale).floor();
    if (this.target.width !== this.size.x || this.target.height !== this.size.y) this.target.setSize(this.size.x, this.size.y);
    const u = this.material.uniforms;
    u.uMode.value = this.mode === 'tv' ? 0 : this.mode === 'bhot' ? 2 : 1;
    // At night the scene is dark: the gain climbs so the picture reads as well as by day.
    const day = THREE.MathUtils.clamp(daylight, 0, 1);
    const want = 0.12 + 0.3 * Math.sqrt(day);
    this.level += (want - this.level) * Math.min(1, dt * 2);
    u.uLevel.value = this.level;
    u.uExposure.value = exposure * (this.mode === 'tv' ? 1 : 1 + (1 - day) * 9);
    u.uTime.value += dt;
    u.uRes.value.copy(this.size);
    r.setRenderTarget(this.target);
    r.render(scene, camera);
    r.setRenderTarget(null);
    r.render(this.scene, this.camera);
  }

  dispose(): void {
    this.target.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
  }
}
