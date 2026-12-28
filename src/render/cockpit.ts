import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AircraftVisual } from '../data/aircraftVisual';
import {
  ATLAS_H, ATLAS_W, DIAL, DIAL_COLS, DIAL_ROWS, DialAtlas, displayCanvas, drawEngines, drawMap, drawPFD,
  FACE_PARTS, FACES, panelAtlas, type DialKind, type FaceKind, type InstrumentFeed,
} from './cockpitDisplays';
import { instrumentPaint, plate, standbyInstruments } from './heliInstruments';
import { PartBatch } from './heliDetail';
import { CanopyGlass, InteriorFinish, PilotBody, softBox, type Finish, type Grip } from './interiorFinish';

/** What a cockpit is built from. */
export interface CockpitSpec {
  name?: string;
  vne?: number;
  /** Pilot eye point in body axes. */
  eye: THREE.Vector3;
  c: AircraftVisual['cockpit'];
  /** Round dials instead of glass displays. */
  analog: boolean;
  military: boolean;
  engines: number;
}

/** What the jet and ground-vehicle interiors show beyond the shared flight values. */
export interface VehicleFeed {
  /** Jets: throttle lever 0–1, afterburner lit, gear travel 0–1 and handle, airbrake 0–1, rudder command, angle of attack (rad), Mach. */
  throttle?: number;
  afterburner?: boolean;
  gearPos?: number;
  gearDown?: boolean;
  airbrake?: number;
  yaw?: number;
  aoa?: number;
  mach?: number;
  /** Ground: turret bearing from the bow and gun elevation (rad), steering −1…1. */
  turretYaw?: number;
  gunPitch?: number;
  steer?: number;
  /** Weapons: the round selected, how many are left, reload progress 0–1 (1 = just fired). */
  ammo?: string;
  rounds?: number;
  reload?: number;
  missiles?: number;
  missilesMax?: number;
  bombs?: number;
  bombsMax?: number;
  /** Bomb load by type (stock left of each, the types, the one selected), a bomb run under way, the bay doors open. */
  bombStock?: number[];
  bombTypes?: import('../data/weapons').BombSpec[];
  bombType?: number;
  bombRun?: boolean;
  bayOpen?: boolean;
  /** A target locked, lock progress 0–1, and a threat on this vehicle. */
  lock?: boolean;
  locking?: number;
  threat?: boolean;
  /** Aircraft the radar can see, world positions. */
  contacts?: { x: number; y: number; z: number }[];
  /** Gunship: the battery (selected gun first in `gunSel`), whether it bears and the round's flight time. */
  guns?: { name: string; short: string; rounds: number; max: number }[];
  gunSel?: number;
  bears?: boolean;
  tof?: number;
  /** The sight line in body axes: angle forward of abeam left, and below the horizontal (rad); the range along it, m. */
  sightAz?: number;
  sightEl?: number;
  range?: number;
  /** The orbit: phase, radius, where the aircraft is from the locked point (m), the status line. */
  orbit?: 'off' | 'inbound' | 'orbit';
  orbitR?: number;
  orbitDx?: number;
  orbitDz?: number;
  orbitText?: string;
  /** Countermeasures left, and the warning system's salvos so far. */
  flares?: number;
  flaresMax?: number;
  chaff?: number;
  chaffMax?: number;
  autoSalvos?: number;
  /** Each engine's propeller speed 0–1 and power 0–1. */
  props?: number;
  power?: number;
}

/** One frame of what the cockpit shows and how its controls sit. */
export interface CockpitFrame extends Omit<InstrumentFeed, 'engines'> {
  /** Cyclic commands (pitch and roll rates, rad/s), shown as stick deflection. */
  stickPitch: number;
  stickRoll: number;
  daylight: number;
  /** World direction to the sun, and how hard it is raining (0 to 1): what shows on the canopy. */
  sun: THREE.Vector3;
  rain: number;
  dt: number;
  veh?: VehicleFeed;
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const ONE = V(1, 1, 1);
const NIGHT_INK = new THREE.Color(0x8cebb1);
const tr = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) =>
  new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), ONE);
/** A frame with `right` as x and `up` as y (unit, at right angles), at `o`; its z faces the viewer. */
const basis = (o: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3) =>
  new THREE.Matrix4().makeBasis(right, up, right.clone().cross(up)).setPosition(o);
const box = softBox;
/** A cylinder standing out of a face (axis along z). */
const cylZ = (r0: number, r1: number, h: number, seg = 16) => new THREE.CylinderGeometry(r0, r1, h, seg).rotateX(Math.PI / 2);
const clamp = THREE.MathUtils.clamp;

/**
 * The cockpit as the pilot sees it: windscreen frame and glareshield, an
 * instrument panel with live glass displays or round dials, a centre pedestal
 * (or side consoles) and an overhead console of labelled control heads with
 * knobs, switches and breakers, seats with harnesses, and a cyclic, collective
 * and pedals that move with the controls. Built in eye-centred axes.
 */
export class Cockpit {
  readonly group = new THREE.Group();
  private owned: { dispose(): void }[] = [];
  private batch = new PartBatch();
  private quads = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private pages: { g: CanvasRenderingContext2D; texture: THREE.CanvasTexture; draw: (g: CanvasRenderingContext2D, f: InstrumentFeed) => void }[] = [];
  private dials: DialAtlas | null = null;
  private screens: THREE.MeshStandardMaterial[] = [];
  private fill: THREE.MeshStandardMaterial[] = [];
  private faceMat: THREE.MeshStandardMaterial;
  private dialMat: THREE.MeshStandardMaterial;
  private standby = standbyInstruments();
  private legends: THREE.MeshStandardMaterial;
  private sticks: THREE.Group[] = [];
  private levers: THREE.Group[] = [];
  private pedals: THREE.Group[] = [];
  private trail: number[] = [];
  private trailT = 0;
  private redraw = 0;
  private stick = V();
  private look: InteriorFinish;
  private glass: CanopyGlass;
  private pilot: PilotBody | null = null;

  constructor(private spec: CockpitSpec) {
    const keep = <T extends { dispose(): void }>(o: T): T => {
      this.owned.push(o);
      return o;
    };
    const { eye, c } = spec;
    const top = c.shield - eye.y, fz = -c.reach;
    const floor = Math.min(-1.1, top - 0.85);
    this.look = new InteriorFinish(this.group, {
      floor, sill: top, panel: V(0, top - 0.26, fz + 0.1), half: c.pillar * 0.9, eye: V(eye.x, 0, 0),
    });
    // Interior surfaces carry a little emissive of their own colour: daylight bouncing round the cabin.
    const std = (color: number, roughness: number, metalness = 0, finish: Finish = 'paint') => {
      const m = keep(new THREE.MeshStandardMaterial({ color, roughness, metalness, emissive: color, emissiveIntensity: 0 }));
      this.look.apply(m, finish);
      this.fill.push(m);
      return m;
    };
    const mil = spec.military;
    const M = {
      panel: std(mil ? 0x4a4e49 : 0x4b4e52, 0.8, 0.04),
      shield: std(0x141516, 0.93, 0, 'rubber'),
      frame: std(mil ? 0x30342f : 0x2c2f33, 0.55, 0.35),
      trim: std(mil ? 0x4c5249 : 0x4d5157, 0.8, 0.05),
      bezel: std(0x141618, 0.5, 0.25),
      key: std(0x4a4d52, 0.55, 0.1),
      knob: std(0x0e0e0f, 0.45, 0.1, 'rubber'),
      metal: std(0xa4a8ad, 0.32, 0.9, 'metal'),
      floor: std(0x222324, 0.94, 0, 'floor'),
      seat: std(mil ? 0x454a39 : 0x283040, 0.9),
      cushion: std(mil ? 0x3b402f : 0x202837, 0.97, 0, 'fabric'),
      strap: std(mil ? 0x6c674b : 0x24345a, 0.9, 0, 'fabric'),
      rubber: std(0x0d0d0d, 0.9, 0, 'rubber'),
      red: std(0x9c1a14, 0.5, 0.05),
      cream: std(0xd8d2bd, 0.6),
      suit: std(mil ? 0x55593f : 0x2b3644, 0.95, 0, 'fabric'),
      glove: std(mil ? 0x4d5138 : 0x24211d, 0.85, 0, 'fabric'),
      boot: std(0x1a1714, 0.6, 0, 'rubber'),
    };
    const ink = keep(instrumentPaint(spec.name ?? 'Osprey', spec.vne ?? 0, mil));
    this.legends = keep(new THREE.MeshStandardMaterial({
      map: ink, roughness: 0.67, metalness: 0.14, emissiveMap: ink, emissive: 0xfff5cd, emissiveIntensity: 0.5,
    }));
    const annunciators = keep(new THREE.MeshBasicMaterial({ map: keep(this.standby.texture) }));
    const atlas = panelAtlas();
    keep(atlas.map);
    keep(atlas.glow);
    this.faceMat = keep(new THREE.MeshStandardMaterial({ map: atlas.map, emissiveMap: atlas.glow, emissive: 0xd6e8c4, emissiveIntensity: 0, roughness: 0.7, metalness: 0.1 }));

    const ex = eye.x;
    const tandem = Math.abs(ex) < 0.05;
    const seats = tandem ? [0] : [ex, -ex];
    const hw = c.pillar;
    const seatY = floor + 0.42;
    const roofY = tandem ? 0.36 : c.roof - eye.y + 0.15;
    const scout = !tandem && hw < 0.7;
    const G = this.group;
    G.position.copy(eye).setX(0);

    const put = (geo: THREE.BufferGeometry, mat: THREE.Material, m: THREE.Matrix4, parent: THREE.Object3D = G) => {
      geo.applyMatrix4(m);
      this.batch.add(geo, mat, parent);
    };
    const strut = (a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material, seg = 8) => {
      const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), b.clone().sub(a).normalize());
      put(new THREE.CylinderGeometry(r, r, a.distanceTo(b), seg), mat, new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, ONE));
    };
    const quad = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      let list = this.quads.get(mat);
      if (!list) this.quads.set(mat, (list = []));
      list.push(geo);
    };

    // A labelled face from the panel atlas, with its knobs, keys and switches raised off it.
    const face = (kind: FaceKind, w: number, h: number, m: THREE.Matrix4) => {
      const [px, py, pw, ph] = FACES[kind];
      const geo = new THREE.PlaneGeometry(w, h);
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (px + uv.getX(i) * pw) / ATLAS_W, 1 - (py + (1 - uv.getY(i)) * ph) / ATLAS_H);
      geo.applyMatrix4(m);
      quad(geo, this.faceMat);
      const parts = FACE_PARTS[kind];
      if (!parts) return;
      const s = clamp(Math.min(w / 0.3, h / 0.15), 0.5, 1.2);
      const at = (u: number, v: number) => m.clone().multiply(tr(-w / 2 + u * w, h / 2 - v * h, 0));
      for (const [u, v] of parts.knobs ?? []) {
        put(cylZ(0.016 * s, 0.017 * s, 0.01), M.knob, at(u, v).multiply(tr(0, 0, 0.005)));
        put(cylZ(0.01 * s, 0.011 * s, 0.016), M.knob, at(u, v).multiply(tr(0, 0, 0.018)));
        put(box(0.002, 0.008 * s, 0.002), M.metal, at(u, v).multiply(tr(0, 0.005 * s, 0.027)));
      }
      for (const [u, v] of parts.keys ?? []) put(box(0.026 * s, 0.014 * s, 0.008), M.key, at(u, v).multiply(tr(0, 0, 0.004)));
      for (const [u, v] of parts.toggles ?? []) {
        put(cylZ(0.006 * s, 0.006 * s, 0.006, 10), M.metal, at(u, v).multiply(tr(0, 0, 0.003)));
        put(new THREE.CylinderGeometry(0.0022, 0.003, 0.022 * s, 6).translate(0, 0.011 * s, 0), M.metal, at(u, v).multiply(tr(0, 0, 0.006, 0.55)));
      }
      for (const [u, v] of parts.guard ?? []) {
        put(cylZ(0.006 * s, 0.006 * s, 0.006, 10), M.metal, at(u, v).multiply(tr(0, 0, 0.003)));
        put(box(0.018 * s, 0.032 * s, 0.014), M.red, at(u, v).multiply(tr(0, 0.004, 0.008)));
      }
      for (const [u, v] of parts.breakers ?? []) put(cylZ(0.0045 * s, 0.0045 * s, 0.01, 8), M.knob, at(u, v).multiply(tr(0, 0, 0.005)));
    };
    /** Faces in a row along a console top, each at its atlas aspect, from z0 back to z1. */
    const consoleFaces = (kinds: FaceKind[], x: number, y: number, fw: number, z0: number, z1: number) => {
      let z = z0 + 0.01;
      for (const k of kinds) {
        const [, , pw, ph] = FACES[k];
        const fh = (fw * ph) / pw;
        if (z + fh > z1) break;
        face(k, fw, fh, basis(V(x, y, z + fh / 2), V(1, 0, 0), V(0, 0, -1)));
        z += fh + 0.008;
      }
    };

    // ─── Glareshield and instrument panel ───────────────────────────────────
    const W = hw * 2.1;
    put(box(W, 0.045, 0.24), M.shield, tr(0, top - 0.02, fz + 0.02, 0.1));
    put(new THREE.CylinderGeometry(0.022, 0.022, W * 0.98, 10).rotateZ(Math.PI / 2), M.shield, tr(0, top - 0.045, fz + 0.14));
    for (const s of [-1, 1]) put(box(0.03, 0.12, 0.24), M.shield, tr((s * W) / 2, top - 0.08, fz + 0.04));

    const sill = top - 0.07;
    const tilt = 0.25;
    const PH = tandem ? 0.45 : 0.47;
    const PW = W * 0.96;
    const PM = basis(V(0, top - 0.04, fz + 0.06), V(1, 0, 0), V(0, Math.cos(tilt), -Math.sin(tilt)));
    const onPanel = (x: number, y: number, z = 0) => PM.clone().multiply(tr(x, y, z));
    put(box(PW, PH, 0.05), M.panel, onPanel(0, -PH / 2, -0.025));
    const bottom = V(0, -PH, 0).applyMatrix4(PM);
    const legend = (kind: Parameters<typeof plate>[0], w: number, h: number, at: THREE.Matrix4) =>
      quad(plate(kind, w, h).applyMatrix4(at), this.legends);
    // Raised coaming with ventilation slots, stitched edge, and a separate
    // instrument rail. Keep the hardware below the existing sight line.
    for (const s of [-1, 1]) {
      const width = W / 2 - 0.09;
      legend('strip', width, 0.058, tr(s * W * 0.25, top + 0.005, fz + 0.004, -Math.PI / 2 + 0.10));
      put(box(width, 0.009, 0.008), M.trim, tr(s * W * 0.25, top - 0.016, fz + 0.133));
      const x = s * (W * 0.5 - 0.07);
      put(box(0.085, 0.047, 0.05), M.bezel, tr(x, top - 0.046, fz + 0.161));
      for (const dx of [-0.02, 0.02]) {
        put(cylZ(0.015, 0.016, 0.016), M.key, tr(x + dx, top - 0.046, fz + 0.192));
        put(box(0.0025, 0.011, 0.003), M.cream, tr(x + dx, top - 0.041, fz + 0.201, 0, 0, s * 0.35));
      }
    }
    const rail = tr(0, top - 0.019, fz + 0.153, 0.18);
    put(box(0.322, 0.058, 0.042), M.bezel, rail);
    quad(this.standby.readout().applyMatrix4(rail.clone().multiply(tr(0, 0, 0.0215))), annunciators);
    // The outboard bays carry the electrical panel, a rotary vent and the type plate.
    for (const s of [-1, 1]) {
      const inside = tandem ? 0.32 : Math.abs(ex) + (spec.analog ? 0.16 : 0.185);
      const width = Math.min(0.206, PW / 2 - inside - 0.021);
      if (width < 0.1) continue;
      const x = s * (PW / 2 - 0.016 - width / 2);
      put(box(width, 0.38, 0.026), M.bezel, onPanel(x, -0.237, 0.013));
      legend('switches', width - 0.01, 0.208, onPanel(x, -0.267, 0.0265));
      legend('data', width - 0.01, 0.044, onPanel(x, -0.397, 0.0265));
      legend('vent', width - 0.01, 0.102, onPanel(x, -0.105, 0.0265));
      const vent = onPanel(x, -0.099, 0.034);
      put(cylZ(0.034, 0.037, 0.014), M.knob, vent);
      put(new THREE.TorusGeometry(0.034, 0.004, 5, 18), M.key, onPanel(x, -0.099, 0.041));
      for (let j = -2; j <= 2; j++) {
        put(box(0.058 - 0.004 * j * j, 0.004, 0.008), M.trim, onPanel(x, -0.099 + j * 0.011, 0.045));
      }
      for (const k of [-1, 1]) for (let row = 0; row < 3; row++) {
        const dx = x + k * (width - 0.01) * 0.25, y = -0.217 - row * 0.0475;
        put(cylZ(0.009, 0.01, 0.009, 8), M.metal, onPanel(dx, y, 0.031));
        put(cylZ(0.0035, 0.005, 0.027, 6), M.cream, onPanel(dx, y + 0.004, 0.044).multiply(tr(0, 0, 0, -0.46)));
        if (row === 0) {
          for (const side of [-1, 1]) put(box(0.004, 0.033, 0.021), M.red, onPanel(dx + side * 0.016, y, 0.037));
          put(box(0.036, 0.006, 0.022), M.red, onPanel(dx, y + 0.015, 0.037));
        }
      }
    }

    // Glass display: bezel with line keys and knobs, and a live page behind glass.
    const pages: Partial<Record<'pfd' | 'map' | 'eng', THREE.Material>> = {};
    const page = (k: 'pfd' | 'map' | 'eng') => {
      const have = pages[k];
      if (have) return have;
      const p = displayCanvas();
      keep(p.texture);
      const draw = k === 'pfd' ? drawPFD : k === 'eng' ? drawEngines : (g: CanvasRenderingContext2D, f: InstrumentFeed) => drawMap(g, f, this.trail);
      this.pages.push({ ...p, draw });
      const mat = keep(new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: p.texture, emissiveIntensity: 1.25, roughness: 0.12, metalness: 0 }));
      this.screens.push(mat);
      return (pages[k] = mat);
    };
    const display = (k: 'pfd' | 'map' | 'eng', x: number, yTop: number, w: number, h: number) => {
      const y = yTop - 0.0225 - h / 2;
      put(box(w + 0.05, h + 0.045, 0.03), M.bezel, onPanel(x, y, 0.015));
      legend('bezel', w + 0.05, h + 0.045, onPanel(x, y, 0.0305));
      for (const side of [-1, 1]) {
        put(box(0.005, h + 0.006, 0.009), M.knob, onPanel(x + side * (w * 0.5 + 0.002), y, 0.034));
        put(box(w, 0.004, 0.009), M.knob, onPanel(x, y + side * (h * 0.5 + 0.002), 0.034));
      }
      const geo = new THREE.PlaneGeometry(w, h);
      geo.applyMatrix4(onPanel(x, y, 0.031));
      quad(geo, page(k));
      for (let i = 0; i < 5; i++) put(box(0.022, 0.009, 0.008), M.key, onPanel(x - w / 2 + ((i + 0.5) * w) / 5, y - h / 2 - 0.012, 0.033));
      for (const s of [-1, 1]) {
        for (let j = 0; j < 4; j++) put(box(0.009, 0.022, 0.008), M.key, onPanel(x + s * (w / 2 + 0.0135), y + h / 2 - ((j + 0.5) * h) / 4, 0.033));
        put(cylZ(0.009, 0.01, 0.014, 12), M.knob, onPanel(x + s * (w / 2 + 0.008), y + h / 2 + 0.012, 0.035));
      }
      return y - h / 2 - 0.0225;
    };
    // Round dial: housing, bezel ring and a face from the dial atlas.
    const dialKinds = new Set<DialKind>();
    const dialGeos: THREE.BufferGeometry[] = [];
    const dial = (k: DialKind, x: number, y: number, r: number) => {
      dialKinds.add(k);
      legend('dial', r * 2.31, r * 2.31, onPanel(x, y, 0.0015));
      put(cylZ(r + 0.009, r + 0.009, 0.022, 28), M.bezel, onPanel(x, y, 0.001));
      put(new THREE.TorusGeometry(r + 0.004, 0.004, 6, 32), M.knob, onPanel(x, y, 0.014));
      const geo = new THREE.CircleGeometry(r, 36);
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      const i = DIAL[k], col = i % DIAL_COLS, row = Math.floor(i / DIAL_COLS);
      for (let n = 0; n < uv.count; n++) uv.setXY(n, (col + uv.getX(n)) / DIAL_COLS, 1 - (row + 1 - uv.getY(n)) / DIAL_ROWS);
      geo.applyMatrix4(onPanel(x, y, 0.0125));
      dialGeos.push(geo);
      if (k === 'alt' || k === 'att' || k === 'hdg') put(cylZ(0.007, 0.008, 0.012, 10), M.knob, onPanel(x - r * 0.8, y - r * 0.85, 0.016));
    };
    // Master warning and caution lamps on the glareshield lip, in front of each pilot.
    const lamps = (x: number) => {
      const lip = tr(x, top - 0.019, fz + 0.153, 0.18);
      put(box(0.124, 0.051, 0.036), M.bezel, lip);
      quad(this.standby.lamps().applyMatrix4(lip.clone().multiply(tr(0, 0, 0.0185))), annunciators);
    };

    const yTop = -0.08;
    if (tandem) {
      display('pfd', -0.2, yTop, 0.17, 0.2);
      display('map', 0.2, yTop, 0.17, 0.2);
      dial('att', 0, -0.145, 0.03);
      dial('alt', 0, -0.235, 0.03);
      face('annun', 0.42, 0.045, onPanel(0, -0.35, 0.002));
      face('keys', 0.2, 0.06, onPanel(0, -0.41, 0.002));
      lamps(-0.242);
      lamps(0.242);
    } else if (spec.analog) {
      // Six-pack in front of the pilot, engine dials in the middle, avionics in front of the other seat.
      const r = 0.044, dy = 0.104, y1 = yTop - r - 0.012;
      (['asi', 'att', 'alt'] as DialKind[]).forEach((k, i) => dial(k, ex + (i - 1) * 0.104, y1, r));
      (['turn', 'hdg', 'vsi'] as DialKind[]).forEach((k, i) => dial(k, ex + (i - 1) * 0.104, y1 - dy, r));
      const ew = 0.058;
      dial('tq', -ew, y1, r * 0.85);
      dial('nr', ew, y1, r * 0.85);
      dial('tot', -ew, y1 - dy, r * 0.85);
      dial('fuel', ew, y1 - dy, r * 0.85);
      if (Math.abs(ex) >= 0.45) {
        // Room for a second set of flight dials in front of the other seat, avionics below them.
        (['asi', 'att', 'alt'] as DialKind[]).forEach((k, i) => dial(k, -ex + (i - 1) * 0.104, y1, r));
        // The utility panel also has room for an avionics stack by each seat.
        const gap = Math.abs(ex) - 0.28;
        if (gap >= 0.18) {
          const x = (gap / 2 + 0.115) * Math.sign(ex);
          face('lights', gap - 0.02, 0.09, onPanel(x, y1, 0.002));
          face('autopilot', gap - 0.02, 0.09, onPanel(x, y1 - dy, 0.002));
          face('keys', gap - 0.02, 0.09, onPanel(-x, y1, 0.002));
          face('placard', gap - 0.02, 0.09, onPanel(-x, y1 - dy, 0.002));
        }
        face('radio', 0.24, 0.09, onPanel(-ex, y1 - dy, 0.002));
        face('xpdr', 0.24, 0.09, onPanel(-ex, y1 - 2 * dy, 0.002));
      } else {
        face('radio', 0.24, 0.09, onPanel(-ex, yTop - 0.05, 0.002));
        face('xpdr', 0.24, 0.09, onPanel(-ex, yTop - 0.15, 0.002));
      }
      face('annun', Math.min(0.42, Math.abs(ex) * 1.1), 0.045, onPanel(0, y1 - 2 * dy + 0.01, 0.002));
      face('placard', 0.16, 0.07, onPanel(ex, y1 - 2 * dy, 0.002));
      for (const x of seats) lamps(x);
    } else {
      // Glass: flight display outboard and map inboard for each pilot, engine page and standbys in the middle.
      const w = 0.2, h = 0.21;
      for (const x of seats) {
        const out = Math.sign(x);
        display('pfd', x + out * 0.05, yTop, w, h);
        const yb = display('map', x - out * 0.225, yTop, w, h);
        face('keys', 0.2, 0.08, onPanel(x - out * 0.225, yb - 0.05, 0.002));
        face('placard', 0.15, 0.065, onPanel(x + out * 0.05, yb - 0.05, 0.002));
        lamps(x);
      }
      // Wide panels: radios in the gaps either side of the engine page.
      const gap = Math.abs(ex) - 0.225 - 0.125 - 0.12;
      if (gap >= 0.24) {
        for (const sgn of [-1, 1]) {
          const x = sgn * (0.12 + gap / 2), fw = gap - 0.05, fh = fw / 2;
          let y = yTop - 0.01;
          for (const k of ['radio', 'xpdr', 'lights'] as FaceKind[]) {
            if (y - fh < -PH + 0.02) break;
            face(k, fw, fh, onPanel(x, y - fh / 2, 0.002));
            y -= fh + 0.015;
          }
        }
      }
      const yb = display('eng', 0, yTop, 0.19, 0.2);
      (['asi', 'att', 'alt'] as DialKind[]).forEach((k, i) => dial(k, (i - 1) * 0.078, yb - 0.04, 0.031));
      face('annun', 0.36, 0.045, onPanel(0, yb - 0.11, 0.002));
    }
    // Panel screws along the edges.
    for (let i = 0; i <= 8; i++) for (const y of [-0.012, -PH + 0.012]) put(cylZ(0.004, 0.004, 0.004, 8), M.metal, onPanel(-PW / 2 + 0.02 + (i * (PW - 0.04)) / 8, y, 0.002));

    // ─── Centre pedestal or side consoles ───────────────────────────────────
    if (!tandem) {
      const pw = Math.min(0.34, (Math.abs(ex) - 0.18) * 2);
      const long = Math.abs(ex) - 0.31 > pw / 2;
      const z0 = bottom.z - 0.01, z1 = long ? 0.15 : -0.45;
      const y0 = bottom.y + 0.005, y1 = seatY + 0.1;
      const len = Math.hypot(z1 - z0, y1 - y0);
      const dir = V(0, y1 - y0, z1 - z0).divideScalar(len);
      put(box(pw, 0.03, len), M.panel, tr(0, (y0 + y1) / 2 - 0.016, (z0 + z1) / 2, Math.asin((y0 - y1) / len)));
      const low = Math.min(y0, y1) - 0.03;
      put(box(pw - 0.01, low - floor, Math.abs(z1 - z0)), M.panel, tr(0, (low + floor) / 2, (z0 + z1) / 2));
      const kinds: FaceKind[] = ['radio', 'xpdr', 'autopilot', 'lights', 'keys'];
      const n = clamp(Math.round(len / 0.13), 1, kinds.length);
      const up = dir.clone().negate();
      for (let i = 0; i < n; i++) {
        const o = V(0, y0, z0).addScaledVector(dir, (len * (i + 0.5)) / n).add(V(0, 0.0005, 0));
        face(kinds[i], pw - 0.03, len / n - 0.012, basis(o, V(1, 0, 0), up));
      }
    } else {
      // Side consoles beside the seat.
      for (const s of [-1, 1]) {
        const x = s * (hw - 0.07), cw = 0.13, z0 = fz + 0.35, z1 = 0.3, y = seatY + 0.16;
        put(box(cw, y - floor, z1 - z0), M.panel, tr(x, (y + floor) / 2 - 0.0005, (z0 + z1) / 2));
        consoleFaces(s < 0 ? ['lights', 'autopilot', 'engine', 'keys'] : ['radio', 'xpdr', 'keys', 'placard'], x, y + 0.0005, cw - 0.015, z0, z1);
      }
    }

    // ─── Windscreen and canopy frame ────────────────────────────────────────
    if (!tandem) {
      const headerZ = fz + 0.38;
      for (const s of [-1, 1]) {
        strut(V(s * hw, top - 0.01, fz - 0.08), V(s * hw * 0.96, roofY, headerZ), 0.036, M.frame);
        strut(V(s * hw * 0.96, roofY, headerZ), V(s * (hw + 0.02), roofY, 0.42), 0.03, M.frame);
        strut(V(s * (hw + 0.04), floor + 0.25, 0.42), V(s * (hw + 0.02), roofY, 0.42), 0.034, M.frame);
        strut(V(s * hw, sill, fz + 0.1), V(s * (hw + 0.04), sill, 0.45), 0.028, M.frame);
        // Wiper parked along the bottom of each pane, outside the glass.
        const px = s * hw * 0.55;
        put(cylZ(0.012, 0.012, 0.03, 10), M.knob, tr(px, top + 0.02, fz - 0.14));
        const arm = Math.min(0.36, hw * 0.42);
        strut(V(px, top + 0.03, fz - 0.15), V(px - s * arm, top + 0.08, fz - 0.14), 0.006, M.knob, 6);
        strut(V(px - s * arm * 0.33, top + 0.055, fz - 0.165), V(px - s * arm * 1.28, top + 0.1, fz - 0.155), 0.008, M.rubber, 6);
        if (!scout) {
          // Lower door: trim panel, armrest, handle, map case.
          const dz0 = fz + 0.15, dz1 = 0.45, x = s * (hw + 0.07);
          put(box(0.03, sill - floor, dz1 - dz0), M.trim, tr(x, (sill + floor) / 2, (dz0 + dz1) / 2));
          put(box(0.07, 0.05, 0.4), M.cushion, tr(x - s * 0.045, seatY + 0.22, 0.05));
          put(box(0.02, 0.025, 0.12), M.metal, tr(x - s * 0.03, sill - 0.12, -0.25));
          put(box(0.025, 0.16, 0.26), M.floor, tr(x - s * 0.03, floor + 0.32, -0.15));
        }
      }
      strut(V(-hw * 0.96, roofY, headerZ), V(hw * 0.96, roofY, headerZ), 0.04, M.frame);
      if (hw > 0.7) strut(V(0, top, fz - 0.06), V(0, roofY, headerZ - 0.02), 0.026, M.frame);
      // Headliner and overhead console (bubble-canopy scouts keep their glass roof).
      const ow = scout ? 0.24 : 0.38, oz0 = headerZ + 0.02, oz1 = scout ? 0.15 : fz + 1.0;
      if (!scout) put(box(hw * 2.05, 0.03, 0.42 - headerZ), M.trim, tr(0, roofY + 0.03, (headerZ + 0.42) / 2));
      put(box(ow, 0.1, oz1 - oz0), M.panel, tr(0, roofY - 0.04, (oz0 + oz1) / 2));
      const kinds: FaceKind[] = ['engine', 'breakers'];
      const fl = (oz1 - oz0) / 2;
      kinds.forEach((k, i) => face(k, ow - 0.02, fl - 0.012, basis(V(0, roofY - 0.0905, oz0 + fl * (i + 0.5)), V(-1, 0, 0), V(0, 0, -1))));
      // Shrouded standby compass with a moving card.
      put(box(0.109, 0.062, 0.086), M.knob, tr(0, top + 0.034, fz - 0.025));
      put(box(0.118, 0.009, 0.107), M.trim, tr(0, top + 0.064, fz - 0.017));
      quad(this.standby.compass().applyMatrix4(tr(0, top + 0.036, fz + 0.019)), annunciators);
    } else {
      const bowZ = -0.08, bowY = 0.36;
      for (const s of [-1, 1]) {
        strut(V(s * hw, top - 0.01, fz - 0.06), V(s * hw * 0.88, 0.28, fz + 0.3), 0.032, M.frame);
        strut(V(s * hw * 0.88, 0.28, fz + 0.3), V(s * hw * 0.78, bowY, bowZ), 0.03, M.frame);
        strut(V(s * (hw + 0.02), sill, bowZ), V(s * hw * 0.78, bowY, bowZ), 0.034, M.frame);
        strut(V(s * hw, sill, fz + 0.1), V(s * (hw + 0.02), sill, 0.5), 0.03, M.frame);
      }
      strut(V(-hw * 0.78, bowY, bowZ), V(hw * 0.78, bowY, bowZ), 0.034, M.frame);
      // Canopy jettison handle and a grab bar on the bow.
      put(box(0.018, 0.018, 0.07), M.red, tr(hw * 0.78, sill - 0.03, -0.25));
      strut(V(-0.12, bowY - 0.04, bowZ), V(0.12, bowY - 0.04, bowZ), 0.008, M.metal, 6);
    }

    // Twin seals, pillar hardware and low grab handles follow each windshield rake.
    for (const side of [-1, 1]) {
      const foot = V(side * hw, top - 0.01, fz - (tandem ? 0.06 : 0.08));
      const head = tandem ? V(side * hw * 0.88, 0.28, fz + 0.3) : V(side * hw * 0.96, roofY, fz + 0.38);
      const post = (t: number, dx: number, dz: number) => foot.clone().lerp(head, t).add(V(side * dx, 0, dz));
      for (const dx of [-0.029, 0.029]) strut(post(0, dx, 0.014), post(1, dx, 0.014), 0.008, M.rubber);
      for (const at of [0.12, 0.31, 0.57, 0.82]) {
        const p = post(at, -0.01, 0.031);
        put(cylZ(0.006, 0.007, 0.009, 6), M.metal, tr(p.x, p.y, p.z, 0.38));
      }
      const a = post(0.13, 0.007, 0.09), b = post(0.44, 0.007, 0.09);
      strut(a, b, 0.014, M.knob);
      strut(post(0.13, 0, 0), a, 0.012, M.trim);
      strut(post(0.44, 0, 0), b, 0.012, M.trim);
      const p = post(0.69, -0.009, 0.036);
      const up = head.clone().sub(foot).normalize();
      legend('grab', 0.183, 0.031, basis(p, up, V(-1, 0, 0)));
    }

    // ─── Floor, footwell, seats and flight controls ─────────────────────────
    put(box(hw * 2 + 0.24, 0.03, 0.66 - fz), M.floor, tr(0, floor - 0.015, (0.54 + fz) / 2));
    // Footwell under the panel, closed off except for the scout's chin windows.
    const wellTop = bottom.y - 0.01, wellZ = fz - 0.03;
    if (!scout) {
      put(box(hw * 2 + 0.22, wellTop + 0.12 - floor, 0.03), M.trim, tr(0, (wellTop + 0.12 + floor) / 2, wellZ));
    } else {
      put(box(PW, 0.05, 0.03), M.trim, tr(0, wellTop - 0.025, wellZ));
      for (const x of [-PW / 2, 0, PW / 2]) put(box(0.04, wellTop - floor, 0.04), M.frame, tr(x, (wellTop + floor) / 2, wellZ));
    }
    // Side walls from the floor up to the sill, ahead of the doors (all the way back in a tandem cockpit).
    for (const s of [-1, 1]) {
      const x = s * (hw + (tandem ? 0.03 : 0.07)), z0 = wellZ, z1 = tandem ? 0.5 : fz + 0.15;
      if (!scout || tandem) put(box(0.03, sill - floor, z1 - z0), M.trim, tr(x, (sill + floor) / 2, (z0 + z1) / 2));
    }
    let hands: { right: Grip; left: Grip } | null = null;
    for (const sx of seats) {
      const y = seatY;
      put(box(0.5, 0.09, 0.5), M.seat, tr(sx, y - 0.06, 0.08));
      put(box(0.46, 0.06, 0.44), M.cushion, tr(sx, y, 0.06));
      put(box(0.5, 0.8, 0.08), M.seat, tr(sx, y + 0.4, 0.38, 0.12));
      put(box(0.44, 0.64, 0.05), M.cushion, tr(sx, y + 0.42, 0.325, 0.12));
      put(box(0.28, 0.2, 0.1), M.cushion, tr(sx, y + 0.9, 0.42, 0.12));
      if (mil) for (const s of [-1, 1]) put(box(0.035, 0.62, 0.32), M.seat, tr(sx + s * 0.265, y + 0.33, 0.25, 0.12));
      for (const s of [-1, 1]) {
        put(box(0.05, 0.6, 0.012), M.strap, tr(sx + s * 0.1, y + 0.42, 0.297, 0.12));
        put(box(0.05, 0.012, 0.32), M.strap, tr(sx + s * 0.17, y + 0.036, 0.02));
        put(box(0.04, y - 0.1 - floor, 0.4), M.metal, tr(sx + s * 0.2, (y - 0.1 + floor) / 2, 0.1));
      }
      put(new THREE.CylinderGeometry(0.035, 0.035, 0.012, 16), M.metal, tr(sx + 0.17, y + 0.045, -0.14));

      // Cyclic: boot, shaft, and grip with its buttons and trigger.
      const cyc = new THREE.Group();
      cyc.position.set(sx, floor + 0.01, -0.36);
      G.add(cyc);
      this.sticks.push(cyc);
      put(new THREE.CylinderGeometry(0.03, 0.075, 0.12, 14), M.rubber, tr(0, 0.06, 0), cyc);
      put(new THREE.CylinderGeometry(0.013, 0.015, 0.46, 10), M.knob, tr(0, 0.34, 0), cyc);
      put(new THREE.CylinderGeometry(0.024, 0.021, 0.13, 12), M.rubber, tr(0, 0.6, -0.012, -0.18), cyc);
      put(box(0.05, 0.045, 0.06), M.knob, tr(0, 0.68, -0.03, -0.2), cyc);
      put(cylZ(0.007, 0.007, 0.012, 8), M.key, tr(0, 0.7, -0.065, 0.3), cyc);
      put(box(0.012, 0.012, 0.01), M.red, tr(0.018, 0.695, -0.06), cyc);
      put(box(0.014, 0.03, 0.012), M.knob, tr(0, 0.63, -0.04, 0.4), cyc);

      // Collective at the left hand: pivot, lever, throttle twist grip, switch head.
      const col = new THREE.Group();
      col.position.set(sx - 0.29, y - 0.03, 0.16);
      G.add(col);
      this.levers.push(col);
      put(cylZ(0.035, 0.035, 0.05, 14).rotateY(Math.PI / 2), M.metal, tr(0, 0, 0), col);
      put(cylZ(0.016, 0.016, 0.5), M.knob, tr(0, 0, -0.25), col);
      put(cylZ(0.026, 0.026, 0.12, 14), M.rubber, tr(0, 0, -0.46), col);
      put(box(0.06, 0.06, 0.09), M.knob, tr(0, 0.01, -0.56), col);
      put(box(0.014, 0.012, 0.012), M.red, tr(0, 0.044, -0.55), col);
      put(cylZ(0.006, 0.006, 0.01, 8), M.key, tr(0.02, 0.044, -0.58, -Math.PI / 2), col);
      put(cylZ(0.006, 0.006, 0.01, 8), M.metal, tr(-0.02, 0.044, -0.58, -Math.PI / 2), col);
      if (sx === ex) hands = { right: { on: cyc, at: tr(0.004, 0.6, -0.008, -0.18) }, left: { on: col, at: tr(0, 0.002, -0.45, -1.2, 0.25) } };

      // Pedals.
      const pz = fz + 0.06;
      for (const s of [-1, 1]) {
        const p = new THREE.Group();
        p.position.set(sx + s * 0.13, floor + 0.12, pz);
        p.userData.z0 = pz;
        p.userData.side = s;
        G.add(p);
        this.pedals.push(p);
        put(box(0.085, 0.17, 0.02), M.knob, tr(0, 0, 0, -0.55), p);
        put(box(0.07, 0.01, 0.022), M.metal, tr(0, -0.05, 0.03, -0.55), p);
        put(box(0.02, 0.02, 0.2), M.metal, tr(0, -0.06, -0.1), p);
      }
    }

    if (hands) {
      this.pilot = new PilotBody(put, { suit: M.suit, glove: M.glove, boot: M.boot, paper: M.cream, board: M.bezel }, G, {
        x: ex, seat: seatY, floor, pedal: fz + 0.06, back: 0.36, right: hands['right'], left: hands['left'],
      });
    }

    for (const g of this.batch.flush()) keep(g);
    if (dialKinds.size) {
      this.dials = new DialAtlas([...dialKinds]);
      keep(this.dials.texture);
      this.dialMat = keep(new THREE.MeshStandardMaterial({ map: this.dials.texture, emissiveMap: this.dials.texture, emissive: 0xffffff, emissiveIntensity: 0.08, roughness: 0.22, metalness: 0 }));
      for (const g of dialGeos) quad(g, this.dialMat);
    } else {
      this.dialMat = keep(new THREE.MeshStandardMaterial());
    }
    for (const [mat, list] of this.quads) {
      const geo = keep(mergeGeometries(list, false)!);
      for (const g of list) g.dispose();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      G.add(mesh);
    }
    this.look.apply(this.faceMat, 'paint');
    this.look.attach();
    this.glass = keep(new CanopyGlass(V(ex, 0, 0), top - 0.02));
    G.add(this.glass.mesh);
  }

  /** Move the controls with the pilot's inputs and refresh the instruments. */
  update(f: CockpitFrame): void {
    const dt = f.dt, t = f.tel;
    const k = Math.min(1, dt * 12);
    this.stick.x += (clamp(f.stickPitch * 0.2, -0.2, 0.2) - this.stick.x) * k;
    this.stick.z += (clamp(f.stickRoll * 0.2, -0.2, 0.2) - this.stick.z) * k;
    for (const s of this.sticks) s.rotation.set(this.stick.x, 0, this.stick.z);
    for (const l of this.levers) l.rotation.x = 0.06 + t.collective * 0.3;
    for (const p of this.pedals) p.position.z = p.userData.z0 - p.userData.side * t.pedal * 0.05;
    this.pilot?.update();
    this.glass.update(dt, f.sun, f.rain, t.airspeed, f.daylight);

    // The map's track: a point every two seconds, the last fifteen minutes.
    this.trailT -= dt;
    if (this.trailT <= 0) {
      this.trailT = 2;
      this.trail.push(f.x, f.z);
      if (this.trail.length > 900) this.trail.splice(0, 2);
    }

    const night = 1 - THREE.MathUtils.smoothstep(f.daylight, 0.12, 0.5);
    this.look.update(night, f.engine === 'running' ? 1 : 0.7, THREE.MathUtils.smoothstep(f.daylight, 0.05, 0.6));
    this.faceMat.emissiveIntensity = 0.19 + night * 0.68;
    this.legends.emissiveIntensity = 0.52 + 0.16 * night;
    this.legends.emissive.setHex(0xfff5dc).lerp(NIGHT_INK, night);
    const bounce = 0.35 * THREE.MathUtils.smoothstep(f.daylight, 0.05, 0.6);
    for (const m of this.fill) m.emissiveIntensity = bounce;
    this.dialMat.emissiveIntensity = 0.08 + night * 0.45;
    for (const m of this.screens) m.emissiveIntensity = 1.25 - night * 0.55;

    this.redraw -= dt;
    if (this.redraw > 0) return;
    this.redraw = 1 / 20;
    const feed: InstrumentFeed = { tel: t, x: f.x, z: f.z, engine: f.engine, engines: this.spec.engines };
    for (const p of this.pages) {
      p.draw(p.g, feed);
      p.texture.needsUpdate = true;
    }
    this.standby.draw(feed);
    this.standby.texture.needsUpdate = true;
    this.dials?.draw(feed);
  }

  dispose(): void {
    for (const o of this.owned) o.dispose();
  }
}
