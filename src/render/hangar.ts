import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { VehicleSpec } from '../data/vehicles';
import type { Engine } from './engine';
import { buildVehicleModel, type VehicleModel } from './vehicleModels';

/** Inside measurements, metres: x across, z from the back wall (−) to the door (+). */
const W = 100;
const D = 116;
const H = 26;
/** The door opening in the +z wall. */
const DOOR_W = 64;
const DOOR_H = 18;
/** Truss spacing along the hangar. */
const BAY = 12;

/** Seconds from pressing Fly to the door starting to move, the door's travel, and the hand-over to the flight. */
export const DOOR_DELAY = 0.3;
export const DOOR_TRAVEL = 1.9;
const LAUNCH_TIME = 2.5;

/**
 * The menu's backdrop: the chosen aircraft parked in a hangar, with the camera
 * drifting slowly round it. A scene of its own, so the menu never shows (or
 * sits on) a helipad other pilots spawn on. Built once from simple boxes and
 * canvas textures; only the aircraft is rebuilt when the choice changes.
 *
 * The door stays shut while the menu is up. Pressing Fly slides it open as the
 * camera swings round behind the aircraft to look out at the daylight.
 */
export class Hangar {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 1, 0.3, 500);
  private model: VehicleModel | null = null;
  private modelId = '';
  private readonly target = new THREE.Vector3();
  private radius = 8;
  private yaw = 2.35;
  private readonly size = { w: 0, h: 0 };
  private readonly still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly sky: THREE.MeshBasicMaterial;
  private readonly doorLight: THREE.DirectionalLight;
  private readonly blob: THREE.Mesh;
  private readonly aniso: number;
  /** The two door leaves, left then right, and how far open they are (0–1). */
  private leaves: THREE.Mesh[] = [];
  private door = 0;
  /** Seconds since Fly was pressed, or −1 when not launching. */
  private launchT = -1;
  private onOpened: (() => void) | null = null;
  private yawGoal = 0;
  private vYaw = 0;
  /** How much of the frame leaves room for the menu panels (1 in the menu, 0 once they are gone). */
  private frame = 1;
  private readonly look = new THREE.Vector3();

  constructor(private engine: Engine) {
    const s = this.scene;
    this.aniso = engine.renderer.capabilities.getMaxAnisotropy();
    s.background = new THREE.Color(0x0d0b09);
    s.fog = new THREE.Fog(0x16130f, 70, 230);
    const pmrem = new THREE.PMREMGenerator(engine.renderer);
    const room = new RoomEnvironment();
    s.environment = pmrem.fromScene(room, 0.04).texture;
    s.environmentIntensity = 0.8;
    room.dispose();
    pmrem.dispose();

    this.buildShell();
    this.sky = this.buildDoor();
    this.setDoor(0);
    this.buildStructure();
    this.buildProps();

    // Light: a warm fill from the roof, high-bay lamps over the parking spot, and daylight from the door.
    s.add(new THREE.HemisphereLight(0xfff2de, 0x3b342b, 0.85));
    const key = new THREE.SpotLight(0xfff1dc, 9500, 0, 0.62, 0.85, 2);
    key.position.set(-6, H - 1.2, 4);
    key.castShadow = engine.quality.shadows;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0002;
    key.shadow.normalBias = 0.03;
    const fill = new THREE.SpotLight(0xffe4c0, 4200, 0, 0.7, 0.9, 2);
    fill.position.set(10, H - 1.2, -12);
    s.add(key, key.target, fill, fill.target);
    this.doorLight = new THREE.DirectionalLight(0xdfe8ff, 1.2);
    this.doorLight.position.set(6, 9, D);
    s.add(this.doorLight, this.doorLight.target);

    // Soft contact shadow, so the aircraft sits on the floor even without shadow maps.
    this.blob = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ alphaMap: radialTexture(), transparent: true, depthWrite: false, opacity: 0.7, color: 0x000000 }),
    );
    this.blob.rotation.x = -Math.PI / 2;
    this.blob.position.y = 0.025;
    this.blob.renderOrder = 1;
    s.add(this.blob);
  }

  /** Park this aircraft in the hangar (rebuilt only when it changes). */
  show(data: VehicleSpec): void {
    if (this.model && this.modelId === data.id) return;
    if (this.model) {
      this.scene.remove(this.model.root);
      this.model.dispose();
    }
    const m = buildVehicleModel(data);
    m.rotorBlur.visible = false;
    m.tailBlur.visible = false;
    m.cockpit.visible = false;
    m.landingLight.visible = false;
    m.landingLight.intensity = 0;
    for (const l of m.navLights) l.color.multiplyScalar(0.25);
    m.beacon.color.multiplyScalar(0.1);
    // Blades at rest droop on their hinges.
    for (const t of m.bladeTilts) t.rotation.x = -m.droop;
    m.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh !== m.rotorBlur && mesh !== m.tailBlur) mesh.castShadow = true;
    });
    // Nose toward the door, along the painted lead-in line.
    m.root.rotation.y = Math.PI;
    m.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(m.exterior);
    m.root.position.y = -box.min.y;
    m.root.updateMatrixWorld(true);
    box.setFromObject(m.exterior);
    box.getCenter(this.target);
    const size = box.getSize(new THREE.Vector3());
    this.radius = size.length() / 2;
    this.blob.scale.set(size.x * 1.1 + 2, size.z * 1.1 + 2, 1);
    this.blob.position.x = this.target.x;
    this.blob.position.z = this.target.z;
    this.scene.add(m.root);
    this.model = m;
    this.modelId = data.id;
  }

  /**
   * Open the door and swing the camera round to look out of it; `done` runs once it
   * is open. With reduced motion there is nothing to watch, so `done` runs at once.
   */
  launch(done: () => void): void {
    if (this.still) {
      done();
      return;
    }
    this.launchT = 0;
    this.onOpened = done;
    // The camera's drift carries into the swing, so it never jolts.
    this.vYaw = 0.045;
    // Behind the tail, a little to one side: whichever way round is nearer.
    const goal = Math.PI + 0.5;
    this.yawGoal = goal + Math.round((this.yaw - goal) / (Math.PI * 2)) * Math.PI * 2;
  }

  /** Cut the door short and go straight to the flight. */
  skip(): void {
    if (this.launchT >= 0) this.finish();
  }

  /** Back to the menu: door shut, framing beside the panels. */
  reset(): void {
    this.launchT = -1;
    this.onOpened = null;
    this.frame = 1;
    this.setDoor(0);
  }

  get launching(): boolean {
    return this.launchT >= 0;
  }

  private finish(): void {
    const done = this.onOpened;
    this.launchT = -1;
    this.onOpened = null;
    done?.();
  }

  private setDoor(v: number): void {
    this.door = v;
    const half = DOOR_W / 4 + 0.05;
    // Each leaf slides out along its track behind the cladding beside the opening.
    this.leaves[0].position.x = -half - v * (DOOR_W / 2 + 0.6);
    this.leaves[1].position.x = half + v * (DOOR_W / 2 + 0.6);
  }

  /** Draw the hangar. `daylight` (0–1) colours the sky seen through the door. */
  render(dt: number, daylight: number): void {
    const r = this.engine.renderer, cam = this.camera;
    const el = r.domElement;
    const w = el.clientWidth || window.innerWidth, h = el.clientHeight || window.innerHeight;
    let p = 0;
    if (this.launchT >= 0) {
      const t = (this.launchT += dt);
      p = smooth(t / 1.4);
      // A heavy motorised door: slow to start, slow to stop.
      this.setDoor(smooth((t - DOOR_DELAY) / DOOR_TRAVEL));
      // Critically damped swing round to the goal, starting from the drift it had.
      const k = 6, c = 2 * Math.sqrt(k);
      this.vYaw += (k * (this.yawGoal - this.yaw) - c * this.vYaw) * dt;
      this.yaw += this.vYaw * dt;
      // The panels are gone: let the aircraft come back to the middle of the frame.
      this.frame = 1 - p;
      if (t >= LAUNCH_TIME) this.finish();
    } else if (!this.still) this.yaw += dt * 0.045;

    if (w !== this.size.w || h !== this.size.h || this.launchT >= 0) {
      this.size.w = w;
      this.size.h = h;
      cam.aspect = w / h;
      // The menu's panels cover the left of the screen: frame the aircraft in the space to their right.
      const shift = (w > 1050 ? w * 0.23 : w > 760 ? w * 0.12 : 0) * this.frame;
      if (shift > 0.5) cam.setViewOffset(w, h, -shift, 0, w, h);
      else cam.clearViewOffset();
      cam.updateProjectionMatrix();
    }
    // Fit the aircraft's bounding sphere to the open part of the view, then drift round it a little above eye level.
    const vFov = THREE.MathUtils.degToRad(cam.fov);
    const fit = Math.min(vFov, 2 * Math.atan(Math.tan(vFov / 2) * cam.aspect * (0.5 + 0.2 * p)));
    const want = (this.radius / Math.sin(fit / 2)) * 0.8;
    const dist = THREE.MathUtils.clamp(want, 3.4, 44);
    // Too big to back away from inside the hangar (a heavy bomber): widen the lens instead.
    const zoom = Math.min(1, dist / want);
    if (Math.abs(cam.zoom - zoom) > 1e-3) {
      cam.zoom = zoom;
      cam.updateProjectionMatrix();
    }
    const elev = 0.26 - 0.12 * p;
    const t = this.target;
    cam.position.set(
      t.x + Math.sin(this.yaw) * Math.cos(elev) * dist,
      Math.max(1.35, t.y + Math.sin(elev) * dist),
      t.z + Math.cos(this.yaw) * Math.cos(elev) * dist,
    );
    // While launching, the eye is drawn past the aircraft toward the door.
    this.look.set(t.x, t.y - 0.2, t.z).lerp(new THREE.Vector3(0, DOOR_H * 0.4, D / 2), 0.22 * p);
    cam.lookAt(this.look);

    const day = THREE.MathUtils.clamp(daylight, 0, 1);
    this.sky.color.setRGB(0.05 + 0.85 * day, 0.07 + 0.86 * day, 0.13 + 0.87 * day);
    this.doorLight.intensity = (0.12 + 0.95 * day) * (0.06 + 0.94 * this.door);
    this.doorLight.color.setRGB(0.55 + 0.4 * day, 0.62 + 0.36 * day, 0.85 + 0.15 * day);
    r.info.reset();
    r.render(this.scene, cam);
  }

  // ---- Building ---------------------------------------------------------------------

  private box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, ry = 0): THREE.Mesh {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.rotation.y = ry;
    m.castShadow = m.receiveShadow = true;
    this.scene.add(m);
    return m;
  }

  private cladding(len: number, height = H, from = 0): THREE.MeshStandardMaterial {
    const t = claddingTexture();
    t.anisotropy = this.aniso;
    // The texture spans the full wall height: a shorter piece takes its slice of it.
    t.repeat.set(len / 12, height / H);
    t.offset.set(0, from / H);
    return new THREE.MeshStandardMaterial({ map: t, roughness: 0.62, metalness: 0.25, side: THREE.DoubleSide });
  }

  private wall(len: number, x: number, z: number, ry: number, height = H, from = 0): void {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(len, height), this.cladding(len, height, from));
    m.position.set(x, from + height / 2, z);
    m.rotation.y = ry;
    m.receiveShadow = true;
    this.scene.add(m);
  }

  /** Floor, walls and roof. */
  private buildShell(): void {
    const s = this.scene;

    // Sealed concrete with expansion joints every 6 m, a little sheen from the roof lamps.
    const conc = concreteTexture();
    conc.anisotropy = this.aniso;
    conc.repeat.set(W / 6, D / 6);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshStandardMaterial({ map: conc, roughness: 0.42, color: 0xb8b3aa }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    s.add(floor);

    // Painted parking spot under the aircraft.
    const marks = markingTexture();
    marks.anisotropy = this.aniso;
    const spot = new THREE.Mesh(
      new THREE.PlaneGeometry(30, 30),
      new THREE.MeshStandardMaterial({ map: marks, transparent: true, roughness: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
    );
    spot.rotation.x = -Math.PI / 2;
    spot.position.y = 0.01;
    spot.receiveShadow = true;
    s.add(spot);

    // Ribbed steel cladding; the door wall is two pieces either side of the opening and a lintel.
    this.wall(W, 0, -D / 2, 0);
    this.wall(D, -W / 2, 0, Math.PI / 2);
    this.wall(D, W / 2, 0, -Math.PI / 2);
    const side = (W - DOOR_W) / 2;
    this.wall(side, -W / 2 + side / 2, D / 2, Math.PI);
    this.wall(side, W / 2 - side / 2, D / 2, Math.PI);
    this.wall(DOOR_W, 0, D / 2, Math.PI, H - DOOR_H, DOOR_H);

    // Roof: dark insulated panels.
    const roof = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshStandardMaterial({ color: 0x2a2724, roughness: 0.9 }));
    roof.rotation.x = Math.PI / 2;
    roof.position.y = H;
    s.add(roof);

    // Hangar number, stencilled high on the back wall.
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(22, 5.5), new THREE.MeshStandardMaterial({ map: signTexture(), transparent: true, roughness: 0.7, depthWrite: false }));
    sign.position.set(0, H - 6.2, -D / 2 + 0.05);
    s.add(sign);
  }

  /** The open door, with daylight and the apron beyond. Returns the sky material, tinted by the time of day. */
  private buildDoor(): THREE.MeshBasicMaterial {
    const s = this.scene;
    const sky = new THREE.MeshBasicMaterial({ map: skyTexture(), fog: false });
    const back = new THREE.Mesh(new THREE.PlaneGeometry(DOOR_W * 4, DOOR_H * 3.2), sky);
    back.position.set(0, DOOR_H * 1.4, D / 2 + 70);
    back.rotation.y = Math.PI;
    s.add(back);
    // The door: two leaves on tracks just outside the wall, shut to begin with.
    const leafTex = claddingTexture();
    leafTex.repeat.set(DOOR_W / 2 / 12, 1);
    leafTex.anisotropy = this.aniso;
    const leaf = new THREE.MeshStandardMaterial({ map: leafTex, color: 0xc4c6c8, roughness: 0.55, metalness: 0.35 });
    for (const sx of [-1, 1]) this.leaves.push(this.box(DOOR_W / 2 + 0.1, DOOR_H + 0.4, 0.4, leaf, sx * (DOOR_W / 4 + 0.05), (DOOR_H + 0.4) / 2, D / 2 + 0.45));
    const steel = new THREE.MeshStandardMaterial({ color: 0x3a3d41, roughness: 0.5, metalness: 0.6 });
    this.box(DOOR_W + 6, 1.2, 1, steel, 0, DOOR_H + 0.6, D / 2 - 0.2);
    // Apron: concrete running out to the horizon, with the taxi line carried on from the parking spot.
    const apron = new THREE.Mesh(new THREE.PlaneGeometry(DOOR_W * 4, 140), new THREE.MeshStandardMaterial({ color: 0x8b8780, roughness: 0.85 }));
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(0, -0.02, D / 2 + 70);
    s.add(apron);
    // From the edge of the painted circle (11.7 m) out through the door.
    const z0 = 11.7, z1 = D / 2 + 140;
    const line = new THREE.Mesh(new THREE.PlaneGeometry(0.4, z1 - z0), new THREE.MeshStandardMaterial({ color: 0xd8a52c, roughness: 0.6 }));
    line.rotation.x = -Math.PI / 2;
    line.position.set(0, 0.012, (z0 + z1) / 2);
    line.receiveShadow = true;
    s.add(line);
    return sky;
  }

  /** Steel frames: columns along the walls and a truss across the roof at each one, with lamps between. */
  private buildStructure(): void {
    const steel = new THREE.MeshStandardMaterial({ color: 0x4b4f54, roughness: 0.48, metalness: 0.7 });
    const lampBody = new THREE.MeshStandardMaterial({ color: 0x24262a, roughness: 0.5, metalness: 0.5 });
    const lampGlow = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.93, 0.8).multiplyScalar(3.2), fog: false });
    const lampG = new THREE.CylinderGeometry(0.55, 0.75, 0.55, 20);
    const glowG = new THREE.CircleGeometry(0.62, 20);
    const yTruss = H - 2.6, depth = 2.4;
    for (let z = -D / 2 + BAY / 2; z < D / 2 - 2; z += BAY) {
      for (const sx of [-1, 1]) this.box(0.7, H, 0.7, steel, sx * (W / 2 - 0.45), H / 2, z);
      // Top and bottom chords, and the web between them.
      this.box(W, 0.35, 0.35, steel, 0, yTruss + depth, z);
      this.box(W, 0.35, 0.35, steel, 0, yTruss, z);
      let k = 0;
      for (let x = -W / 2 + 2; x < W / 2 - 1; x += 4, k++) {
        this.box(0.16, depth, 0.16, steel, x, yTruss + depth / 2, z);
        const diag = this.box(0.14, Math.hypot(depth, 4), 0.14, steel, x + 2, yTruss + depth / 2, z);
        diag.rotation.z = Math.atan2(4, depth) * (k % 2 ? 1 : -1);
      }
      // High-bay lamps hang between the trusses.
      const lz = z + BAY / 2;
      if (lz > D / 2 - 3) continue;
      for (const x of [-W / 4, 0, W / 4]) {
        const body = new THREE.Mesh(lampG, lampBody);
        body.position.set(x, yTruss - 0.4, lz);
        const glow = new THREE.Mesh(glowG, lampGlow);
        glow.rotation.x = Math.PI / 2;
        glow.position.set(x, yTruss - 0.69, lz);
        this.scene.add(body, glow);
      }
    }
    // Purlins along the roof.
    for (let x = -W / 2 + 6; x < W / 2; x += 9) this.box(0.25, 0.4, D, steel, x, H - 0.3, 0);
  }

  /** A few things a working hangar keeps along its walls. */
  private buildProps(): void {
    const red = new THREE.MeshStandardMaterial({ color: 0x8a1d18, roughness: 0.45, metalness: 0.3 });
    const grey = new THREE.MeshStandardMaterial({ color: 0x5c6066, roughness: 0.5, metalness: 0.4 });
    const steel = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.35, metalness: 0.8 });
    const wood = new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 0.85 });
    const drumBlue = new THREE.MeshStandardMaterial({ color: 0x24466e, roughness: 0.5, metalness: 0.35 });
    const drumYellow = new THREE.MeshStandardMaterial({ color: 0xc2902a, roughness: 0.5, metalness: 0.35 });
    const back = -D / 2 + 0.6;

    // Tool chests along the back wall, a workbench and pegboard between them.
    for (const x of [-14, -11.7, 11.7, 14]) {
      this.box(2.1, 1.05, 0.75, red, x, 0.62, back);
      this.box(2.1, 0.5, 0.7, red, x, 1.42, back + 0.02);
      this.box(2.0, 0.04, 0.02, steel, x, 1.05, back + 0.39);
    }
    this.box(5, 0.08, 1, wood, 0, 0.95, back + 0.1);
    for (const x of [-2.3, 2.3]) this.box(0.1, 0.9, 0.9, grey, x, 0.46, back + 0.1);
    this.box(5, 2.2, 0.06, grey, 0, 2.3, back - 0.2);

    // Crates in one back corner, drums in the other.
    const cx = -W / 2 + 3, cz = -D / 2 + 4;
    this.box(1.8, 1.4, 1.6, wood, cx, 0.7, cz, 0.1);
    this.box(1.6, 1.0, 1.4, wood, cx + 0.1, 1.9, cz, 0.3);
    this.box(1.8, 1.1, 1.6, wood, cx + 0.3, 0.55, cz + 2.1, -0.06);
    const drum = new THREE.CylinderGeometry(0.29, 0.29, 0.88, 18);
    let i = 0;
    for (let row = 0; row < 2; row++) {
      for (let k = 0; k < 3; k++) {
        const m = new THREE.Mesh(drum, i++ % 3 === 1 ? drumYellow : drumBlue);
        m.position.set(W / 2 - 2 - k * 0.62, 0.44, -D / 2 + 3 + row * 0.62);
        m.castShadow = m.receiveShadow = true;
        this.scene.add(m);
      }
    }
    // A rolling maintenance stand, parked out of the way.
    const sx = W / 2 - 9, sz = -8;
    for (const [dx, dz] of [[-0.8, -1.2], [0.8, -1.2], [-0.8, 1.2], [0.8, 1.2]]) this.box(0.08, 2.6, 0.08, steel, sx + dx, 1.3, sz + dz);
    this.box(1.8, 0.08, 2.6, grey, sx, 2.6, sz);
    for (let k = 0; k < 6; k++) this.box(1.5, 0.05, 0.28, grey, sx, 0.35 + k * 0.38, sz + 1.6 + k * 0.28);

    // Fire extinguishers on the side walls.
    const ext = new THREE.CylinderGeometry(0.12, 0.12, 0.6, 12);
    for (const z of [-24, 0, 24]) {
      for (const s of [-1, 1]) {
        const m = new THREE.Mesh(ext, red);
        m.position.set(s * (W / 2 - 0.25), 1.2, z);
        this.scene.add(m);
      }
    }
  }
}

/** Smoothstep on 0–1: eases in and out. */
function smooth(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

// ---- Canvas textures ----------------------------------------------------------------

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

function texture(c: HTMLCanvasElement, repeat = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Deterministic noise for the textures, so the hangar looks the same every visit. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One 6 m slab of concrete: mottled, flecked, with a joint along two edges. */
function concreteTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(512, 512);
  const r = rng(7);
  g.fillStyle = '#8d8983';
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 70; i++) {
    const x = r() * 512, y = r() * 512, rad = 30 + r() * 110;
    const grd = g.createRadialGradient(x, y, 0, x, y, rad);
    const v = r() < 0.5 ? '255,250,240' : '40,36,30';
    grd.addColorStop(0, `rgba(${v},${0.04 + r() * 0.05})`);
    grd.addColorStop(1, `rgba(${v},0)`);
    g.fillStyle = grd;
    g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  for (let i = 0; i < 5000; i++) {
    g.fillStyle = r() < 0.5 ? `rgba(30,28,24,${r() * 0.25})` : `rgba(255,255,250,${r() * 0.18})`;
    g.fillRect(r() * 512, r() * 512, 1 + r() * 1.5, 1 + r() * 1.5);
  }
  // Tyre scuffs.
  g.strokeStyle = 'rgba(20,18,16,0.06)';
  g.lineWidth = 10;
  for (let i = 0; i < 3; i++) {
    g.beginPath();
    g.moveTo(r() * 512, 0);
    g.bezierCurveTo(r() * 512, 170, r() * 512, 340, r() * 512, 512);
    g.stroke();
  }
  g.fillStyle = 'rgba(25,22,18,0.55)';
  g.fillRect(0, 0, 512, 2);
  g.fillRect(0, 0, 2, 512);
  return texture(c);
}

/** Yellow parking circle, a lead-in line toward the door, and tick marks. */
function markingTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(1024, 1024);
  const m = 512;
  g.strokeStyle = 'rgba(226,176,52,0.9)';
  g.lineWidth = 16;
  g.beginPath();
  g.arc(m, m, 400, 0, Math.PI * 2);
  g.stroke();
  g.lineWidth = 6;
  g.beginPath();
  g.arc(m, m, 372, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = 'rgba(226,176,52,0.9)';
  for (const a of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
    g.save();
    g.translate(m, m);
    g.rotate(a);
    g.fillRect(-7, -440, 14, 70);
    g.restore();
  }
  g.fillStyle = 'rgba(236,232,222,0.85)';
  g.font = '800 64px system-ui, sans-serif';
  g.textAlign = 'center';
  g.fillText('BAY 1', m, m - 250);
  // Wear: knock the paint back in places.
  const r = rng(3);
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `rgba(0,0,0,${r() * 0.6})`;
    g.fillRect(r() * 1024, r() * 1024, 2 + r() * 8, 1 + r() * 4);
  }
  return texture(c, false);
}

/** 12 m of ribbed steel cladding, the full wall height, with a dark painted dado at the bottom. */
function claddingTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(512, 512);
  g.fillStyle = '#a9a69f';
  g.fillRect(0, 0, 512, 512);
  // A rib every 0.75 m: lit on one face, shaded on the other.
  const ribs = 16, pw = 512 / ribs;
  for (let i = 0; i < ribs; i++) {
    const x = i * pw;
    const grd = g.createLinearGradient(x, 0, x + pw, 0);
    grd.addColorStop(0, 'rgba(255,255,255,0.10)');
    grd.addColorStop(0.35, 'rgba(255,255,255,0.0)');
    grd.addColorStop(0.55, 'rgba(0,0,0,0.16)');
    grd.addColorStop(0.7, 'rgba(0,0,0,0.04)');
    grd.addColorStop(1, 'rgba(255,255,255,0.06)');
    g.fillStyle = grd;
    g.fillRect(x, 0, pw, 512);
  }
  const grime = g.createLinearGradient(0, 512, 0, 300);
  grime.addColorStop(0, 'rgba(40,34,26,0.35)');
  grime.addColorStop(1, 'rgba(40,34,26,0)');
  g.fillStyle = grime;
  g.fillRect(0, 300, 512, 212);
  const dado = Math.round(512 * (3 / H));
  g.fillStyle = 'rgba(52,56,60,0.94)';
  g.fillRect(0, 512 - dado, 512, dado);
  g.fillStyle = 'rgba(226,176,52,0.85)';
  g.fillRect(0, 512 - dado - 4, 512, 4);
  return texture(c);
}

function signTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(1024, 256);
  g.fillStyle = 'rgba(232,186,64,0.82)';
  g.font = '900 190px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('HANGAR 3', 512, 136);
  const r = rng(11);
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 500; i++) {
    g.fillStyle = `rgba(0,0,0,${r() * 0.5})`;
    g.fillRect(r() * 1024, r() * 256, 2 + r() * 10, 1 + r() * 3);
  }
  return texture(c, false);
}

/** Sky over the apron: pale at the horizon, deeper above, a strip of distant land below. */
function skyTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(16, 256);
  const grd = g.createLinearGradient(0, 0, 0, 256);
  grd.addColorStop(0, '#7fa6d6');
  grd.addColorStop(0.62, '#cfdced');
  grd.addColorStop(0.7, '#e9eef2');
  grd.addColorStop(0.71, '#7c8a78');
  grd.addColorStop(0.76, '#9aa08f');
  grd.addColorStop(1, '#a8a59c');
  g.fillStyle = grd;
  g.fillRect(0, 0, 16, 256);
  return texture(c, false);
}

function radialTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(128, 128);
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, '#fff');
  grd.addColorStop(0.5, '#777');
  grd.addColorStop(1, '#000');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  return t;
}
