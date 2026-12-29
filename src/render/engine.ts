import * as THREE from 'three';
import { drawingRatio, GRAPHICS, TERRAIN_LOD, type GraphicsPreset, type QualityName } from '../data/graphics';
import { installAtmosphere } from './atmosphere';
import { installNukeWarp } from './nukeWarp';
import { DynamicResolution } from './dynamicResolution';
import { NightVision } from './nightVision';
import { ThermalSensor } from './thermal';
import { PostFX } from './postfx';

// Sun-lit haze for every fogged material: must be in place before any is compiled.
installAtmosphere();
installNukeWarp();

/**
 * Renderer, scene, camera and the floating origin.
 *
 * World coordinates are doubles and can be millions of metres from zero.
 * Everything handed to the GPU is positioned relative to `origin`, which is
 * re-centred on the camera in whole steps so 32-bit floats never lose precision.
 */
export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly canvas: HTMLCanvasElement;
  quality: GraphicsPreset;
  qualityName: QualityName;

  /** World position of the scene origin (x, z only: heights stay small). */
  readonly origin = { x: 0, z: 0 };
  private rebaseListeners: (() => void)[] = [];
  /** Passes drawn before the frame itself (the water's reflection). */
  private preRender: (() => void)[] = [];
  /** Shared uniform: the origin wrapped to a tile period, for world-anchored shader noise. */
  readonly originUniform = { value: new THREE.Vector2() };
  /** The same, wrapped over a far longer period, for noise too broad to repeat within the short one. */
  readonly originFarUniform = { value: new THREE.Vector2() };
  /** Liquid precipitation shared by terrain, roads and landing surfaces. */
  readonly wetness = { value: 0 };
  /** Scene to hull space, plus half-width, ride height and half-length. */
  readonly hullInverse = { value: new THREE.Matrix4() };
  readonly hullSize = { value: new THREE.Vector3() };
  readonly mist = { offset: new THREE.Vector2(), density: 0 };
  readonly timeUniform = { value: 0 };
  readonly nightVision: NightVision;
  /** The gunship's sensor picture (drawn instead of the scene while its view is up). */
  readonly sensor: ThermalSensor;
  /** HDR bloom, sun shafts and grading (null on low quality). */
  postfx: PostFX | null = null;
  /** How much of the canvas's resolution the 3-D picture is drawn at. */
  resolution!: DynamicResolution;
  private lastRender = 0;
  /** Share of the screen-space ambient occlusion to draw (less inside a closed compartment). */
  aoAmount = 1;
  motionBlur = true;
  readonly daylight = { value: 1 };
  /** Sun direction (world) and its colour × strength, shared with particle lighting. Set by the sky. */
  readonly sunDir = { value: new THREE.Vector3(0.4, 0.7, 0.5).normalize() };
  readonly sunColor = { value: new THREE.Color(1, 1, 1) };
  /** How much of the sun is in view past a mushroom cloud, which leaves nothing in the depth buffer for the glare to go by. */
  sunSeen = 1;
  /** Linear multiplier on fire and other self-lit effects: bright enough to bloom when post is on. */
  readonly hdrGain = { value: 1 };
  /** A flash over the whole frame (big blasts), linear; decays on its own. */
  flash = 0;
  private sunUv = new THREE.Vector2();
  private tmp = new THREE.Vector3();
  private fwd = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement, quality: QualityName) {
    this.canvas = canvas;
    this.qualityName = quality;
    this.quality = GRAPHICS[quality];
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: this.quality.antialias,
      powerPreference: 'high-performance',
      reversedDepthBuffer: true,
    });
    // Accumulate scene, reflections and post passes for the in-game frame counter.
    this.renderer.info.autoReset = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.82;
    this.renderer.shadowMap.enabled = this.quality.shadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.setClearColor(0x000000, 1);
    // Without a reversed depth buffer the far terrain needs a more distant near plane.
    const reversed = this.renderer.capabilities.reversedDepthBuffer;
    this.camera = new THREE.PerspectiveCamera(62, 1, reversed ? 0.35 : 1.2, 60000);
    this.scene.add(this.camera);
    this.nightVision = new NightVision(this.renderer, this.quality.antialias ? 4 : 0);
    this.sensor = new ThermalSensor(this.renderer, this.quality.antialias ? 4 : 0);
    this.setupPost();
    this.resize();
  }

  setQuality(name: QualityName): void {
    this.qualityName = name;
    this.quality = GRAPHICS[name];
    this.renderer.shadowMap.enabled = this.quality.shadows;
    this.setupPost();
    this.resize();
  }

  private postKey = '';

  private setupPost(): void {
    const q = this.quality;
    const want = q.postfx;
    const opts = { shaftSamples: q.shaftSamples, samples: q.antialias ? 4 : 0, aoSamples: q.aoSamples, mistSteps: q.mistSteps };
    const key = want ? JSON.stringify(opts) : '';
    if (key !== this.postKey) {
      this.postfx?.dispose();
      this.postfx = want ? new PostFX(this.renderer, opts) : null;
      this.postKey = key;
    }
    this.hdrGain.value = want ? 1.9 : 1.1;
    const S = q.renderScale;
    this.resolution = new DynamicResolution(S.start, S.min, S.max);
  }

  resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    const ratio = drawingRatio(this.quality, w, h, window.devicePixelRatio || 1, this.resolution.scale);
    this.renderer.setDrawingBufferSize(w, h, ratio);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Run a pass before each frame is drawn (not through the night-vision goggles). */
  beforeRender(fn: () => void): void {
    this.preRender.push(fn);
  }

  onRebase(fn: () => void): void {
    this.rebaseListeners.push(fn);
  }

  /** World → scene coordinates. */
  toScene(x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(x - this.origin.x, y, z - this.origin.z);
  }

  /** Move the origin if the focus point has wandered too far. Returns true if it moved. */
  updateOrigin(focusX: number, focusZ: number): boolean {
    const L = TERRAIN_LOD;
    if (Math.abs(focusX - this.origin.x) < L.rebaseDistance && Math.abs(focusZ - this.origin.z) < L.rebaseDistance) return false;
    this.origin.x = Math.round(focusX / L.rebaseSnap) * L.rebaseSnap;
    this.origin.z = Math.round(focusZ / L.rebaseSnap) * L.rebaseSnap;
    const wrap = (v: number, period: number) => ((v % period) + period) % period;
    this.originUniform.value.set(wrap(this.origin.x, 4096), wrap(this.origin.z, 4096));
    this.originFarUniform.value.set(wrap(this.origin.x, 262144), wrap(this.origin.z, 262144));
    for (const fn of this.rebaseListeners) fn();
    return true;
  }

  /** Compile an object's shaders for this scene without holding up the game, before it is shown. */
  async prepare(object: THREE.Object3D): Promise<void> {
    const r = this.renderer, was = r.getRenderTarget();
    // The shaders depend on what they draw into.
    r.setRenderTarget(this.postfx?.sceneTarget ?? null);
    const done = r.compileAsync(object, this.camera, this.scene);
    r.setRenderTarget(was);
    await done.catch(() => {});
  }

  /** Does the picture go through the pass that shows `flash`? (Not at low quality, nor through the goggles or a sensor.) */
  get showsFlash(): boolean {
    return !!this.postfx && !this.sensor.on && !this.nightVision.enabled;
  }

  /** Draw a frame, through the night-vision goggles when they are on. */
  render(dt = 0, daylight = 1, allowBlur = false): void {
    this.renderer.info.reset();
    this.daylight.value = daylight;
    const flash = this.flash;
    // Real time between frames, not the game's clamped step.
    const now = performance.now();
    if (this.resolution.frame((now - this.lastRender) / 1000) && !this.postfx) this.resize();
    this.lastRender = now;
    const scale = this.postfx ? this.resolution.scale : 1;
    this.flash *= Math.exp(-dt * 4);
    for (const fn of this.preRender) fn();
    if (this.sensor.on || this.nightVision.enabled) this.postfx?.resetMotion();
    if (this.sensor.on) {
      this.sensor.render(this.scene, this.camera, dt, daylight, this.renderer.toneMappingExposure, scale);
      return;
    }
    if (this.nightVision.enabled) {
      this.nightVision.render(this.scene, this.camera, dt, daylight, this.renderer.toneMappingExposure, scale);
      return;
    }
    if (!this.postfx) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    // Where the sun is on screen, and how much of it is in front of the camera.
    const cam = this.camera;
    const sun = this.sunDir.value;
    cam.getWorldDirection(this.fwd);
    const facing = this.fwd.dot(sun);
    this.tmp.copy(cam.position).addScaledVector(sun, 1000).project(cam);
    this.sunUv.set(this.tmp.x * 0.5 + 0.5, this.tmp.y * 0.5 + 0.5);
    const c = this.sunColor.value;
    const strength = Math.max(c.r, c.g, c.b);
    const onScreen = 1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(this.tmp.x), Math.abs(this.tmp.y)), 1.0, 1.6);
    const amount = facing > 0 ? THREE.MathUtils.smoothstep(facing, 0.0, 0.5) * onScreen * Math.min(1, strength) * THREE.MathUtils.smoothstep(sun.y, -0.02, 0.08) * this.sunSeen : 0;
    this.postfx.render(this.scene, cam, {
      dt, daylight, mist: this.mist, motionBlur: allowBlur && this.motionBlur,
      exposure: this.renderer.toneMappingExposure,
      sunUv: this.sunUv,
      sunAmount: amount,
      sunColor: c,
      flash,
      ao: this.aoAmount,
      scale,
    });
  }
}
