import { JetPanel } from './jetPanel';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { GroundClass } from '../data/vehicles';
import type { CockpitFrame, VehicleFeed } from './cockpit';
import {
  ATLAS_H, ATLAS_W, DIAL, DIAL_COLS, DIAL_ROWS, DialAtlas, drawMap, drawPFD, FACE_PARTS, FACES, liveTexture, panelAtlas,
  type DialKind, type FaceKind, type InstrumentFeed,
} from './cockpitDisplays';
import { PartBatch } from './heliDetail';
import { CanopyGlass, InteriorFinish, PilotBody, softBox, type CabinShape, type Finish } from './interiorFinish';

/**
 * Interiors for the jets and ground vehicles, built to the helicopter cockpits'
 * standard: labelled console faces with raised knobs and switches, live glass
 * displays, dials, lamps that light with the systems, and controls that move.
 *
 * Jets: a fighter cockpit under the canopy (HUD, displays, side stick, throttle,
 * ejection seat, pedals, gear handle). Ground vehicles: the crew station the
 * interior camera sits in — a tank commander's cupola with vision blocks over the
 * fighting compartment, the fire-control cabins of the air-defence trucks, and the
 * Humvee's ring-mount gunner's position.
 */

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const ONE = V(1, 1, 1);
const tr = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) =>
  new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), ONE);
/** A face looking at +Z, tilted back (top away, so it faces up) by `tilt`, then turned about the vertical by `yaw`. */
const pose = (x: number, y: number, z: number, tilt = 0, yaw = 0) =>
  new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(-tilt, yaw, 0, 'YXZ')), ONE);
const basis = (o: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3) =>
  new THREE.Matrix4().makeBasis(right, up, right.clone().cross(up)).setPosition(o);
const box = softBox;
/** Cylinders along z (r0 toward +Z), x and y. */
const cylZ = (r0: number, r1: number, h: number, seg = 16) => new THREE.CylinderGeometry(r0, r1, h, seg).rotateX(Math.PI / 2);
const cylX = (r0: number, r1: number, h: number, seg = 16) => new THREE.CylinderGeometry(r0, r1, h, seg).rotateZ(Math.PI / 2);
const cylY = (r0: number, r1: number, h: number, seg = 16) => new THREE.CylinderGeometry(r0, r1, h, seg);
const clamp = THREE.MathUtils.clamp;
const smooth = THREE.MathUtils.smoothstep;
const D = 180 / Math.PI;
const KT = 1.943844;
const FONT = '"SF Mono", Menlo, Consolas, monospace';
const mod = (a: number, n: number) => ((a % n) + n) % n;

/** Everything a page draws from. */
export interface InteriorFeed extends InstrumentFeed {
  veh: VehicleFeed;
  trail: number[];
}
export type Draw = (g: CanvasRenderingContext2D, f: InteriorFeed) => void;

interface Palette {
  panel: number;
  trim: number;
  wall: number;
  frame: number;
  floor: number;
  seat: number;
  cushion: number;
  strap: number;
}

type MatName =
  | 'panel' | 'shield' | 'frame' | 'trim' | 'wall' | 'wallIn' | 'bezel' | 'key' | 'knob' | 'metal' | 'steel' | 'brass'
  | 'floor' | 'seat' | 'cushion' | 'strap' | 'rubber' | 'red' | 'yellow' | 'olive' | 'cream' | 'mirror' | 'glass' | 'lens'
  | 'suit' | 'glove' | 'boot';

// ─── The builder shared by every interior ──────────────────────────────────

class Kit {
  readonly group = new THREE.Group();
  readonly M: Record<MatName, THREE.MeshStandardMaterial>;
  private owned: { dispose(): void }[] = [];
  private batch = new PartBatch();
  private quads = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private fill: THREE.MeshStandardMaterial[] = [];
  private screens: THREE.MeshStandardMaterial[] = [];
  private pages: { g: CanvasRenderingContext2D; texture: THREE.CanvasTexture; draw: Draw; live: boolean }[] = [];
  private lamps: { mat: THREE.MeshBasicMaterial; on: THREE.Color; off: THREE.Color; when: (f: InteriorFeed) => boolean }[] = [];
  private faceMat: THREE.MeshStandardMaterial;
  private dialKinds = new Set<DialKind>();
  private dialGeos: THREE.BufferGeometry[] = [];
  private dials: DialAtlas | null = null;
  private dialMat: THREE.MeshStandardMaterial | null = null;
  private trail: number[] = [];
  private trailT = 0;
  private redraw = 0;
  private look: InteriorFinish;

  /** `cabin`: the least fill light, for closed compartments lit by their own lamps. `shape`: where the shade and the glow of the displays fall. */
  constructor(private engines: number, pal: Palette, private cabin: number, shape: CabinShape) {
    this.look = new InteriorFinish(this.group, shape);
    const std = (color: number, roughness: number, metalness = 0, finish: Finish = 'paint') => {
      const m = this.keep(new THREE.MeshStandardMaterial({ color, roughness, metalness, emissive: color, emissiveIntensity: 0 }));
      this.look.apply(m, finish);
      this.fill.push(m);
      return m;
    };
    const wall = std(pal.wall, 0.86, 0.05);
    const wallIn = std(pal.wall, 0.86, 0.05);
    wallIn.side = THREE.BackSide;
    this.M = {
      panel: std(pal.panel, 0.8, 0.04),
      shield: std(0x141516, 0.93, 0, 'rubber'),
      frame: std(pal.frame, 0.55, 0.35),
      trim: std(pal.trim, 0.82, 0.05),
      wall,
      wallIn,
      bezel: std(0x141618, 0.5, 0.25),
      key: std(0x4a4d52, 0.55, 0.1),
      knob: std(0x0e0e0f, 0.45, 0.1, 'rubber'),
      metal: std(0xa4a8ad, 0.32, 0.85, 'metal'),
      steel: std(0x5c6064, 0.45, 0.6, 'metal'),
      brass: std(0xb08a3c, 0.35, 0.85, 'metal'),
      floor: std(pal.floor, 0.95, 0.1, 'floor'),
      seat: std(pal.seat, 0.9),
      cushion: std(pal.cushion, 0.97, 0, 'fabric'),
      strap: std(pal.strap, 0.9, 0, 'fabric'),
      rubber: std(0x0d0d0d, 0.9, 0, 'rubber'),
      red: std(0x9c1a14, 0.5, 0.05),
      yellow: std(0xd8a818, 0.6, 0.05),
      olive: std(0x4c5434, 0.85, 0.05),
      cream: std(0xd8d2bd, 0.6),
      suit: std(0x55593f, 0.95, 0, 'fabric'),
      glove: std(0x4d5138, 0.85, 0, 'fabric'),
      boot: std(0x1a1714, 0.6, 0, 'rubber'),
      mirror: this.keep(new THREE.MeshStandardMaterial({ color: 0xe4e8ec, roughness: 0.04, metalness: 1 })),
      glass: this.keep(new THREE.MeshStandardMaterial({ color: 0x9cc0b8, roughness: 0.04, metalness: 0.6, transparent: true, opacity: 0.09, depthWrite: false, side: THREE.DoubleSide })),
      lens: this.keep(new THREE.MeshStandardMaterial({ color: 0x0c1418, roughness: 0.05, metalness: 0.9 })),
    };
    // A closed compartment sees little of the sky: most of its light is its own lamps.
    // The scene's sky and ground light reach everything, walls or not, so the albedo carries the shade.
    if (cabin > 0.15) {
      for (const m of this.fill) {
        // Sealed in steel, the walls do not mirror the sky (its clouds would show on them).
        m.envMapIntensity = 0.04;
        m.color.multiplyScalar(0.3);
        m.emissive.multiplyScalar(0.6);
      }
    }
    const atlas = panelAtlas();
    this.keep(atlas.map);
    this.keep(atlas.glow);
    this.faceMat = this.keep(new THREE.MeshStandardMaterial({ map: atlas.map, emissiveMap: atlas.glow, emissive: 0xd6e8c4, emissiveIntensity: 0, roughness: 0.7, metalness: 0.1 }));
  }

  keep<T extends { dispose(): void }>(o: T): T {
    this.owned.push(o);
    return o;
  }

  put(geo: THREE.BufferGeometry, mat: THREE.Material, m: THREE.Matrix4, parent: THREE.Object3D = this.group): void {
    geo.applyMatrix4(m);
    this.batch.add(geo, mat, parent);
  }

  strut(a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material, parent: THREE.Object3D = this.group, seg = 8): void {
    const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), b.clone().sub(a).normalize());
    this.put(new THREE.CylinderGeometry(r, r, a.distanceTo(b), seg), mat, new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, ONE), parent);
  }

  /** A mesh of its own (transparent parts, which must not be merged with the rest). */
  mesh(geo: THREE.BufferGeometry, mat: THREE.Material, m: THREE.Matrix4, order = 0): THREE.Mesh {
    geo.applyMatrix4(m);
    this.keep(geo);
    const o = new THREE.Mesh(geo, mat);
    o.renderOrder = order;
    this.group.add(o);
    return o;
  }

  private deck?: JetPanel;

  airplane(id: string) {
    return this.deck = new JetPanel(this, id);
  }

  flightReadout(draw: Draw, width: number, height: number, at: THREE.Matrix4) {
    this.quad(new THREE.PlaneGeometry(width, height).applyMatrix4(at), this.page(draw, false, 512, false, 80));
  }

  quad(geo: THREE.BufferGeometry, mat: THREE.Material): void {
    let list = this.quads.get(mat);
    if (!list) this.quads.set(mat, (list = []));
    list.push(geo);
  }

  /** A labelled face from the panel atlas, with its knobs, keys and switches raised off it. */
  face(kind: FaceKind, w: number, h: number, m: THREE.Matrix4): void {
    const M = this.M;
    const [px, py, pw, ph] = FACES[kind];
    const geo = new THREE.PlaneGeometry(w, h);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (px + uv.getX(i) * pw) / ATLAS_W, 1 - (py + (1 - uv.getY(i)) * ph) / ATLAS_H);
    geo.applyMatrix4(m);
    this.quad(geo, this.faceMat);
    const parts = FACE_PARTS[kind];
    if (!parts) return;
    const s = clamp(Math.min(w / 0.3, h / 0.15), 0.5, 1.2);
    const at = (u: number, v: number) => m.clone().multiply(tr(-w / 2 + u * w, h / 2 - v * h, 0));
    for (const [u, v] of parts.knobs ?? []) {
      this.put(cylZ(0.016 * s, 0.017 * s, 0.01), M.knob, at(u, v).multiply(tr(0, 0, 0.005)));
      this.put(cylZ(0.01 * s, 0.011 * s, 0.016), M.knob, at(u, v).multiply(tr(0, 0, 0.018)));
      this.put(box(0.002, 0.008 * s, 0.002), M.metal, at(u, v).multiply(tr(0, 0.005 * s, 0.027)));
    }
    for (const [u, v] of parts.keys ?? []) this.put(box(0.026 * s, 0.014 * s, 0.008), M.key, at(u, v).multiply(tr(0, 0, 0.004)));
    for (const [u, v] of parts.toggles ?? []) {
      this.put(cylZ(0.006 * s, 0.006 * s, 0.006, 10), M.metal, at(u, v).multiply(tr(0, 0, 0.003)));
      this.put(new THREE.CylinderGeometry(0.0022, 0.003, 0.022 * s, 6).translate(0, 0.011 * s, 0), M.metal, at(u, v).multiply(tr(0, 0, 0.006, 0.55)));
    }
    for (const [u, v] of parts.guard ?? []) {
      this.put(cylZ(0.006 * s, 0.006 * s, 0.006, 10), M.metal, at(u, v).multiply(tr(0, 0, 0.003)));
      this.put(box(0.018 * s, 0.032 * s, 0.014), M.red, at(u, v).multiply(tr(0, 0.004, 0.008)));
    }
    for (const [u, v] of parts.breakers ?? []) this.put(cylZ(0.0045 * s, 0.0045 * s, 0.01, 8), M.knob, at(u, v).multiply(tr(0, 0, 0.005)));
  }

  /** Faces in a row along a console top (facing up), each at its atlas aspect, from z0 back to z1. */
  consoleFaces(kinds: FaceKind[], x: number, y: number, fw: number, z0: number, z1: number): void {
    let z = z0 + 0.01;
    for (const k of kinds) {
      const [, , pw, ph] = FACES[k];
      const fh = (fw * ph) / pw;
      if (z + fh > z1) break;
      this.face(k, fw, fh, basis(V(x, y, z + fh / 2), V(1, 0, 0), V(0, 0, -1)));
      z += fh + 0.008;
    }
  }

  /** A live page on a canvas: an emissive material for a display, or a transparent one for a HUD. */
  private page(draw: Draw, live: boolean, px: number, hud: boolean, height = px): THREE.Material {
    const c = document.createElement('canvas');
    c.width = px; c.height = height;
    const g = c.getContext('2d')!;
    const texture = this.keep(liveTexture(c));
    this.pages.push({ g, texture, draw, live });
    if (hud) return this.keep(new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false }));
    const mat = this.keep(new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: texture, emissiveIntensity: 1.25, roughness: 0.12, metalness: 0 }));
    this.screens.push(mat);
    return mat;
  }

  /** A display: bezel, glass page, and (optionally) the push buttons round its edge. Centred on `m`, facing its +Z. */
  screen(draw: Draw, w: number, h: number, m: THREE.Matrix4, opt: { keys?: boolean; bezel?: number } = {}): void {
    const M = this.M, b = opt.bezel ?? 0.022;
    this.put(box(w + b * 2, h + b * 2, 0.026), M.bezel, m.clone().multiply(tr(0, 0, 0.013)));
    const geo = new THREE.PlaneGeometry(w, h);
    geo.applyMatrix4(m.clone().multiply(tr(0, 0, 0.0265)));
    this.quad(geo, this.page(draw, false, 256, false));
    if (!opt.keys) return;
    if (this.deck) {
      this.deck.plate('bezel', w + 2 * b, h + 2 * b, m.clone().multiply(tr(0, 0, 0.0262)));
      for (const s of [-1, 1]) {
        this.put(box(0.004, h + 0.004, 0.005), M.knob, m.clone().multiply(tr(s * (w / 2 + 0.002), 0, 0.028)));
        this.put(box(w, 0.004, 0.005), M.knob, m.clone().multiply(tr(0, s * (h / 2 + 0.002), 0.028)));
      }
    }
    for (let i = 0; i < 5; i++) {
      const u = -w / 2 + ((i + 0.5) * w) / 5, v = -h / 2 + ((i + 0.5) * h) / 5;
      for (const s of [-1, 1]) {
        this.put(box(0.016, 0.008, 0.007), M.key, m.clone().multiply(tr(u, s * (h / 2 + b / 2), 0.028)));
        this.put(box(0.008, 0.016, 0.007), M.key, m.clone().multiply(tr(s * (w / 2 + b / 2), v, 0.028)));
      }
    }
  }

  /** Several pages behind one glass (a panoramic display): one bezel round them all. */
  portals(draws: Draw[], w: number, h: number, gap: number, m: THREE.Matrix4): void {
    const total = draws.length * w + (draws.length - 1) * gap;
    this.put(box(total + 0.03, h + 0.03, 0.026), this.M.bezel, m.clone().multiply(tr(0, 0, 0.013)));
    draws.forEach((d, i) => {
      const geo = new THREE.PlaneGeometry(w, h);
      geo.applyMatrix4(m.clone().multiply(tr(-total / 2 + w / 2 + i * (w + gap), 0, 0.0265)));
      this.quad(geo, this.page(d, false, 256, false));
    });
  }

  /** A head-up display's symbology: a transparent plane redrawn every frame. */
  hud(draw: Draw, size: number, m: THREE.Matrix4): void {
    this.mesh(new THREE.PlaneGeometry(size, size), this.page(draw, true, 512, true), m, 12);
  }

  /** A round dial: housing, bezel ring and a face from the dial atlas. */
  dial(k: DialKind, r: number, m: THREE.Matrix4): void {
    const M = this.M;
    this.dialKinds.add(k);
    this.deck?.plate('dial', r * 2.38, r * 2.38, m.clone().multiply(tr(0, 0, 0.001)));
    this.put(cylZ(r + 0.009, r + 0.009, 0.022, 28), M.bezel, m.clone().multiply(tr(0, 0, 0.001)));
    this.put(new THREE.TorusGeometry(r + 0.004, 0.004, 6, 32), M.knob, m.clone().multiply(tr(0, 0, 0.014)));
    const geo = new THREE.CircleGeometry(r, 36);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    const i = DIAL[k], col = i % DIAL_COLS, row = Math.floor(i / DIAL_COLS);
    for (let n = 0; n < uv.count; n++) uv.setXY(n, (col + uv.getX(n)) / DIAL_COLS, 1 - (row + 1 - uv.getY(n)) / DIAL_ROWS);
    geo.applyMatrix4(m.clone().multiply(tr(0, 0, 0.0125)));
    this.dialGeos.push(geo);
  }

  /** A lamp that lights when `when` holds. */
  lamp(w: number, h: number, m: THREE.Matrix4, on: number, when: (f: InteriorFeed) => boolean, d = 0.012): void {
    const off = new THREE.Color(on).multiplyScalar(0.07);
    const mat = this.keep(new THREE.MeshBasicMaterial({ color: off }));
    this.lamps.push({ mat, on: new THREE.Color(on), off, when });
    this.put(box(w, h, d), mat, m);
  }

  /** A light that is always lit (dome lights). */
  glow(geo: THREE.BufferGeometry, color: number, m: THREE.Matrix4, strength = 1.6): void {
    const mat = this.keep(new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(strength), toneMapped: false }));
    this.put(geo, mat, m);
  }

  /** Merge everything built so far into meshes. */
  finish(): void {
    for (const g of this.batch.flush()) this.keep(g);
    if (this.dialKinds.size) {
      this.dials = new DialAtlas([...this.dialKinds]);
      this.keep(this.dials.texture);
      this.dialMat = this.keep(new THREE.MeshStandardMaterial({ map: this.dials.texture, emissiveMap: this.dials.texture, emissive: 0xffffff, emissiveIntensity: 0.08, roughness: 0.22, metalness: 0 }));
      for (const g of this.dialGeos) this.quad(g, this.dialMat);
    }
    for (const [mat, list] of this.quads) {
      const geo = this.keep(mergeGeometries(list, false)!);
      for (const g of list) g.dispose();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    this.quads.clear();
    this.look.apply(this.faceMat, 'paint');
    this.look.attach();
  }

  /** Lighting, lamps and pages for this frame. */
  update(f: CockpitFrame): void {
    const dt = f.dt;
    this.trailT -= dt;
    if (this.trailT <= 0) {
      this.trailT = 2;
      this.trail.push(f.x, f.z);
      if (this.trail.length > 900) this.trail.splice(0, 2);
    }
    const feed: InteriorFeed = { tel: f.tel, x: f.x, z: f.z, engine: f.engine, engines: this.engines, veh: f.veh ?? {}, trail: this.trail };
    const night = 1 - smooth(f.daylight, 0.12, 0.5);
    this.deck?.light(night);
    this.faceMat.emissiveIntensity = Math.max(night * 0.9, this.cabin * 0.6, this.deck ? 0.24 : 0);
    this.look.update(Math.max(night, this.cabin > 0.15 ? 0.5 : 0), f.engine === 'running' ? 1 : 0.7, this.cabin > 0.15 ? 0 : smooth(f.daylight, 0.05, 0.6));
    const bounce = this.cabin > 0.15 ? this.cabin : Math.max(this.cabin, 0.35 * smooth(f.daylight, 0.05, 0.6));
    for (const m of this.fill) m.emissiveIntensity = bounce;
    if (this.dialMat) this.dialMat.emissiveIntensity = 0.08 + night * 0.45;
    for (const m of this.screens) m.emissiveIntensity = 1.25 - night * 0.55;
    for (const l of this.lamps) l.mat.color.copy(l.when(feed) ? l.on : l.off);

    this.redraw -= dt;
    const all = this.redraw <= 0;
    if (all) this.redraw = 1 / 20;
    for (const p of this.pages) {
      if (!p.live && !all) continue;
      p.draw(p.g, feed);
      p.texture.needsUpdate = true;
    }
    if (all) this.dials?.draw(feed);
  }

  dispose(): void {
    for (const o of this.owned) o.dispose();
  }
}

// ─── Pages ───────────────────────────────────────────────────────────────────

const GREEN = '#5dff8e', AMBER = '#ffb627', CYAN = '#5fd8ff', WHITE = '#e8eef2', RED = '#ff4a3a', DIM = '#2e6b45';

function frame(g: CanvasRenderingContext2D, title: string, color = CYAN): void {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#000';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#1d2b30';
  g.lineWidth = 2;
  g.strokeRect(4, 4, 248, 248);
  g.fillStyle = color;
  g.font = `bold 15px ${FONT}`;
  g.textAlign = 'left';
  g.textBaseline = 'top';
  g.fillText(title, 12, 10);
}

/** A labelled horizontal bar gauge, `lw` px of label and `vw` px of value either side of it. */
function bar(g: CanvasRenderingContext2D, x: number, y: number, w: number, label: string, frac: number, text: string, color = GREEN, lw = 54, vw = 62): void {
  g.font = `bold 13px ${FONT}`;
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.fillStyle = WHITE;
  g.fillText(label, x, y);
  const bx = x + lw, bw = w - lw - vw;
  g.strokeStyle = '#4a5a60';
  g.lineWidth = 1.5;
  g.strokeRect(bx, y - 7, bw, 14);
  g.fillStyle = color;
  g.fillRect(bx + 2, y - 5, (bw - 4) * clamp(frac, 0, 1), 10);
  g.textAlign = 'right';
  g.fillText(text, x + w, y);
}

/** Text on a wide, short screen: drawn stretched so it reads undistorted. */
function textPage(lines: (f: InteriorFeed) => [string, string][], aspect: number, color = GREEN): Draw {
  return (g, f) => {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#020604';
    g.fillRect(0, 0, 256, 256);
    g.setTransform(1, 0, 0, aspect, 0, 0);
    const rows = lines(f), h = 256 / aspect;
    g.font = `bold 17px ${FONT}`;
    g.textBaseline = 'middle';
    rows.forEach(([a, b], i) => {
      const y = ((i + 0.5) * h) / rows.length;
      g.fillStyle = color;
      g.textAlign = 'left';
      g.fillText(a, 10, y);
      g.textAlign = 'right';
      g.fillText(b, 246, y);
    });
    g.setTransform(1, 0, 0, 1, 0, 0);
  };
}

/** The moving map with the track flown. */
const mapPage: Draw = (g, f) => drawMap(g, f, f.trail);

/** The jet's head-up display, for an eye `yEye` pixels down the canvas and `ppr` pixels per radian. */
function hudPage(yEye: number, ppr: number): Draw {
  return (g, f) => {
    const t = f.tel, v = f.veh, S = 512, cx = 256;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, S, S);
    g.strokeStyle = g.fillStyle = GREEN;
    g.shadowColor = 'rgba(80,255,140,0.8)';
    g.shadowBlur = 6;
    g.lineWidth = 4;
    g.lineCap = 'round';
    const at = (deg: number) => Math.tan(clamp(deg, -60, 60) / D) * ppr;

    // Pitch ladder, rolled about the boresight: solid above the horizon, dashed below.
    g.save();
    g.beginPath();
    g.rect(70, 20, S - 140, S - 120);
    g.clip();
    g.translate(cx, yEye);
    g.rotate(-t.roll);
    const p0 = t.pitch * D;
    g.font = `bold 20px ${FONT}`;
    g.textBaseline = 'middle';
    for (let a = Math.ceil((p0 - 30) / 5) * 5; a <= p0 + 30; a += 5) {
      if (a < -90 || a > 90) continue;
      const y = at(p0 - a);
      if (a === 0) {
        g.setLineDash([]);
        g.beginPath();
        g.moveTo(-230, y); g.lineTo(-36, y);
        g.moveTo(36, y); g.lineTo(230, y);
        g.stroke();
        continue;
      }
      g.setLineDash(a < 0 ? [12, 9] : []);
      const tick = a > 0 ? 12 : -12;
      g.beginPath();
      g.moveTo(-120, y + tick); g.lineTo(-120, y); g.lineTo(-44, y);
      g.moveTo(44, y); g.lineTo(120, y); g.lineTo(120, y + tick);
      g.stroke();
      g.setLineDash([]);
      g.textAlign = 'right';
      g.fillText(String(Math.abs(a)), -128, y);
      g.textAlign = 'left';
      g.fillText(String(Math.abs(a)), 128, y);
    }
    g.restore();
    g.setLineDash([]);

    // Gun cross on the boresight; flight path marker below it by the angle of attack.
    g.beginPath();
    g.moveTo(cx - 16, yEye); g.lineTo(cx - 5, yEye);
    g.moveTo(cx + 5, yEye); g.lineTo(cx + 16, yEye);
    g.moveTo(cx, yEye - 16); g.lineTo(cx, yEye - 5);
    g.moveTo(cx, yEye + 5); g.lineTo(cx, yEye + 10);
    g.stroke();
    const fy = yEye + at((v.aoa ?? 0) * D);
    if (fy < S - 100) {
      g.beginPath();
      g.arc(cx, fy, 10, 0, Math.PI * 2);
      g.moveTo(cx - 10, fy); g.lineTo(cx - 26, fy);
      g.moveTo(cx + 10, fy); g.lineTo(cx + 26, fy);
      g.moveTo(cx, fy - 10); g.lineTo(cx, fy - 20);
      g.stroke();
    }

    // Airspeed (left) and altitude (right) boxes, vertical speed under the altitude.
    const by = yEye + 70;
    g.font = `bold 24px ${FONT}`;
    g.textBaseline = 'middle';
    g.lineWidth = 2;
    g.strokeRect(24, by - 18, 86, 36);
    g.strokeRect(S - 124, by - 18, 100, 36);
    g.textAlign = 'right';
    g.fillText(String(Math.round(t.airspeed * KT)), 104, by);
    g.fillText(String(Math.round((t.baroAlt * 3.28084) / 10) * 10), S - 30, by);
    g.font = `bold 16px ${FONT}`;
    g.fillText(`${Math.round((t.verticalSpeed * 196.85) / 100) * 100}`, S - 30, by + 32);
    g.textAlign = 'left';
    g.fillText('KCAS', 24, by - 34);
    g.fillText(t.radarAlt < 450 ? `R ${Math.round(t.radarAlt * 3.28084)}` : 'BARO', S - 124, by - 34);

    // G, Mach, throttle; weapons and warnings.
    const ly = S - 150;
    g.font = `bold 18px ${FONT}`;
    g.fillText(`${t.gLoad.toFixed(1)} G`, 24, ly);
    g.fillText(`M ${(v.mach ?? 0).toFixed(2)}`, 24, ly + 24);
    g.fillText(v.afterburner ? 'AB' : `${Math.round((v.throttle ?? 0) * 100)}%`, 24, ly + 48);
    g.textAlign = 'right';
    const wpn = (v.missiles ?? 0) > 0 ? `MSL ${v.missiles}` : (v.bombs ?? 0) > 0 ? `BMB ${v.bombs}` : 'GUN';
    g.fillText(wpn, S - 24, ly);
    g.fillText(`GUN ${v.rounds ?? 0}`, S - 24, ly + 24);
    const blink = Math.floor(t.time * 3) % 2 === 0;
    if (v.lock) g.fillText('LOCK', S - 24, ly + 48);
    else if ((v.locking ?? 0) > 0) g.fillText(`LCK ${Math.round((v.locking ?? 0) * 100)}`, S - 24, ly + 48);
    g.textAlign = 'center';
    g.font = `bold 22px ${FONT}`;
    const stall = (v.aoa ?? 0) > 0.42 && !t.onGround && t.airspeed > 20;
    const pull = !t.onGround && t.radarAlt < 90 && t.verticalSpeed < -12;
    if ((pull || stall) && blink) g.fillText(pull ? 'PULL UP' : 'AOA', cx, yEye + 120);
    else if (v.gearDown && t.airspeed > 150 && blink) g.fillText('GEAR', cx, yEye + 120);
    if (v.threat && blink) g.fillText('MISSILE', cx, yEye - 70);

    // Heading tape along the bottom.
    const hy = S - 52, hd = mod(t.heading * D, 360);
    g.save();
    g.beginPath();
    g.rect(130, hy - 30, S - 260, 60);
    g.clip();
    g.font = `bold 16px ${FONT}`;
    g.lineWidth = 2;
    for (let a = Math.floor((hd - 30) / 5) * 5; a <= hd + 30; a += 5) {
      const x = cx + (a - hd) * 7.5;
      const big = mod(a, 10) === 0;
      g.beginPath();
      g.moveTo(x, hy);
      g.lineTo(x, hy + (big ? 12 : 6));
      g.stroke();
      if (big) g.fillText(String(mod(a, 360) / 10).padStart(2, '0'), x, hy - 12);
    }
    g.restore();
    g.beginPath();
    g.moveTo(cx, hy + 14); g.lineTo(cx - 7, hy + 24); g.lineTo(cx + 7, hy + 24); g.closePath();
    g.stroke();
    g.shadowBlur = 0;
  };
}

/** Engine and systems: spool, nozzle, temperature, fuel, gear, brakes. */
const jetSystems: Draw = (g, f) => {
  const t = f.tel, v = f.veh;
  frame(g, 'ENG / SYS');
  const thr = v.throttle ?? 0, rpm = t.rotorRpm * 100;
  bar(g, 12, 46, 232, 'RPM', rpm / 105, `${Math.round(rpm)}%`);
  bar(g, 12, 70, 232, 'NOZ', v.afterburner ? 0.9 : (1 - thr) * 0.4, v.afterburner ? 'OPEN' : `${Math.round((1 - thr) * 40)}%`);
  const ftit = f.engine === 'running' ? 520 + 420 * clamp(t.torque, 0, 1.2) : 30;
  bar(g, 12, 94, 232, 'FTIT', ftit / 1000, `${Math.round(ftit)}`, ftit > 900 ? AMBER : GREEN);
  bar(g, 12, 118, 232, 'FUEL', t.fuelFraction, `${Math.round(t.fuel)}`, t.fuelFraction < 0.15 ? AMBER : GREEN);
  bar(g, 12, 142, 232, 'FF', (t.fuelFlow * 3600) / 30000, `${Math.round(t.fuelFlow * 3600)}`);
  // Gear: three greens down, red in transit.
  g.font = `bold 13px ${FONT}`;
  g.fillStyle = WHITE;
  g.textAlign = 'left';
  g.fillText('GEAR', 12, 178);
  const gp = v.gearPos ?? 0;
  g.fillStyle = gp > 0.98 ? GREEN : gp > 0.02 ? RED : '#1c2a22';
  for (const [x, y] of [[150, 168], [120, 190], [180, 190]]) g.fillRect(x - 12, y - 8, 24, 16);
  g.fillStyle = (v.airbrake ?? 0) > 0.05 ? AMBER : '#3a3a2a';
  g.fillText('SPD BRK', 12, 214);
  g.fillStyle = v.afterburner ? AMBER : '#3a3a2a';
  g.fillText('A/B', 110, 214);
  g.fillStyle = t.warnings ? AMBER : '#3a3a2a';
  g.fillText('CAUTION', 160, 214);
  g.fillStyle = f.engine === 'running' ? GREEN : AMBER;
  g.fillText(f.engine.toUpperCase(), 12, 236);
};

/** Stores: a planform with what is left on each station, the gun, and the lock. */
const jetStores: Draw = (g, f) => {
  const v = f.veh, t = f.tel;
  frame(g, 'SMS  A-A');
  g.strokeStyle = WHITE;
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(128, 40); g.lineTo(138, 90); g.lineTo(226, 140); g.lineTo(226, 152); g.lineTo(140, 140);
  g.lineTo(140, 196); g.lineTo(168, 214); g.lineTo(168, 222); g.lineTo(128, 214);
  g.lineTo(88, 222); g.lineTo(88, 214); g.lineTo(116, 196); g.lineTo(116, 140);
  g.lineTo(30, 152); g.lineTo(30, 140); g.lineTo(118, 90); g.closePath();
  g.stroke();
  const n = v.missilesMax ?? 0, left = v.missiles ?? 0;
  for (let i = 0; i < n; i++) {
    const side = i % 2 ? 1 : -1, k = Math.floor(i / 2);
    const x = 128 + side * (96 - k * 24), y = 140 - (96 - k * 24) * 0.35 + 10;
    g.fillStyle = i < n - left ? '#333' : GREEN;
    g.fillRect(x - 3, y - 16, 6, 30);
  }
  const nb = v.bombsMax ?? 0, bl = v.bombs ?? 0;
  for (let i = 0; i < nb; i++) {
    const side = i % 2 ? 1 : -1, k = Math.floor(i / 2);
    g.fillStyle = i < nb - bl ? '#333' : AMBER;
    g.beginPath();
    g.arc(128 + side * (40 + k * 16), 150, 7, 0, Math.PI * 2);
    g.fill();
  }
  g.font = `bold 14px ${FONT}`;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillStyle = WHITE;
  g.fillText(`MSL ${left}/${n}`, 12, 238);
  g.textAlign = 'right';
  g.fillText(`GUN ${v.rounds ?? 0}`, 244, 238);
  g.textAlign = 'center';
  const blink = Math.floor(t.time * 3) % 2 === 0;
  g.fillStyle = v.lock ? RED : (v.locking ?? 0) > 0 && blink ? AMBER : DIM;
  g.fillText(v.lock ? 'LOCKED' : (v.locking ?? 0) > 0 ? 'LOCKING' : 'NO TGT', 128, 30);
  g.fillStyle = GREEN;
  g.fillText('MASTER ARM', 128, 230);
};

/** Threat warning scope: rings, own ship, and a threat strobe when something is inbound. */
const rwrPage: Draw = (g, f) => {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#000';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = DIM;
  g.lineWidth = 3;
  for (const r of [40, 80, 118]) {
    g.beginPath();
    g.arc(128, 128, r, 0, Math.PI * 2);
    g.stroke();
  }
  g.strokeStyle = GREEN;
  g.beginPath();
  g.moveTo(128, 112); g.lineTo(128, 146); g.moveTo(110, 128); g.lineTo(146, 128);
  g.stroke();
  if (f.veh.threat) {
    const a = f.tel.time * 0.7;
    g.fillStyle = Math.floor(f.tel.time * 4) % 2 ? RED : AMBER;
    g.font = `bold 34px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('M', 128 + Math.sin(a) * 70, 128 - Math.cos(a) * 70);
  }
};

/** Ground vehicles: a top-down hull with the turret's bearing, drive state, fuel and the gun. */
const crewStatus: Draw = (g, f) => {
  const t = f.tel, v = f.veh;
  frame(g, 'CID  TURRET');
  // Hull outline (bow up) and the turret's bearing.
  const a = v.turretYaw ?? 0;
  g.save();
  g.translate(64, 120);
  g.strokeStyle = WHITE;
  g.lineWidth = 2;
  g.strokeRect(-24, -46, 48, 92);
  g.rotate(a);
  g.fillStyle = '#1e3a2a';
  g.beginPath();
  g.arc(0, 0, 17, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = GREEN;
  g.stroke();
  g.lineWidth = 4;
  g.beginPath();
  g.moveTo(0, -13);
  g.lineTo(0, -60);
  g.stroke();
  g.restore();
  g.font = `bold 13px ${FONT}`;
  g.fillStyle = GREEN;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(`${String(Math.round(mod(a * D, 360))).padStart(3, '0')}°`, 64, 192);
  g.fillText(`EL ${((v.gunPitch ?? 0) * D).toFixed(1)}`, 64, 210);
  // Drive and weapon state.
  const x0 = 120, w = 128;
  const thr = v.throttle ?? 0;
  g.textAlign = 'left';
  g.fillStyle = WHITE;
  g.fillText('SPD', x0, 46);
  g.font = `bold 26px ${FONT}`;
  g.fillStyle = GREEN;
  g.fillText(`${Math.round(t.groundSpeed * 3.6)}`, x0 + 36, 48);
  g.font = `bold 15px ${FONT}`;
  g.fillStyle = thr < -0.05 ? AMBER : GREEN;
  g.textAlign = 'right';
  g.fillText(thr < -0.05 ? 'R' : Math.abs(thr) < 0.05 ? 'N' : 'D', x0 + w, 46);
  bar(g, x0, 78, w, 'RPM', t.rotorRpm, `${Math.round(t.rotorRpm * 100)}`, GREEN, 40, 30);
  bar(g, x0, 100, w, 'FUEL', t.fuelFraction, `${Math.round(t.fuelFraction * 100)}`, t.fuelFraction < 0.15 ? AMBER : GREEN, 40, 30);
  g.fillStyle = WHITE;
  g.textAlign = 'left';
  g.fillText('ROUND', x0, 130);
  g.fillStyle = AMBER;
  g.font = `bold 14px ${FONT}`;
  g.fillText((v.ammo ?? '').slice(0, 13).toUpperCase(), x0, 150);
  g.font = `bold 13px ${FONT}`;
  g.fillStyle = WHITE;
  g.fillText(`LEFT ${v.rounds ?? 0}`, x0, 172);
  const r = v.reload ?? 0;
  bar(g, x0, 198, w, r > 0 ? 'LOAD' : 'RDY', 1 - r, r > 0 ? '..' : 'UP', r > 0 ? AMBER : GREEN, 40, 24);
  g.textAlign = 'left';
  g.fillStyle = t.health < 0.35 ? RED : t.warnings ? AMBER : DIM;
  g.fillText(t.health < 0.35 ? 'HULL DAMAGE' : 'SYSTEMS OK', x0, 226);
  g.fillStyle = f.engine === 'running' ? GREEN : AMBER;
  g.fillText(f.engine === 'running' ? 'ENG RUN' : f.engine.toUpperCase(), 14, 236);
};

/** The gunner's thermal sight repeater: hot spots on the ground, the reticle, the round. */
const sightPage: Draw = (g, f) => {
  const v = f.veh, t = f.tel;
  g.setTransform(1, 0, 0, 1, 0, 0);
  const sky = g.createLinearGradient(0, 0, 0, 256);
  sky.addColorStop(0, '#0b0f0c');
  sky.addColorStop(0.55, '#26302a');
  sky.addColorStop(0.56, '#5d6b5f');
  sky.addColorStop(1, '#8a9a8c');
  g.fillStyle = sky;
  g.fillRect(0, 0, 256, 256);
  const a = (v.turretYaw ?? 0) + t.heading;
  g.fillStyle = 'rgba(235,245,235,0.55)';
  for (let i = 0; i < 9; i++) {
    const x = mod(i * 61 - a * 160, 300) - 20, y = 150 + ((i * 37) % 30);
    g.fillRect(x, y, 6 + (i % 3) * 4, 3 + (i % 2) * 3);
  }
  g.strokeStyle = '#f2f2f2';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(20, 128); g.lineTo(108, 128); g.moveTo(148, 128); g.lineTo(236, 128);
  g.moveTo(128, 140); g.lineTo(128, 220);
  g.stroke();
  g.strokeRect(118, 118, 20, 20);
  g.fillStyle = '#f2f2f2';
  g.font = `bold 14px ${FONT}`;
  g.textAlign = 'left';
  g.textBaseline = 'top';
  g.fillText('TIS  WFOV', 10, 10);
  g.textAlign = 'right';
  g.fillText(`${v.rounds ?? 0} ${(v.ammo ?? '').slice(0, 6).toUpperCase()}`, 246, 10);
  g.fillText((v.reload ?? 0) > 0 ? 'LOADING' : 'READY', 246, 230);
};

/** Air-defence radar: a scope with range rings, the sweep, and aircraft as blips, turret bearing up. */
function radarPage(rangeKm: number, missiles: boolean): Draw {
  return (g, f) => {
    const v = f.veh, t = f.tel;
    frame(g, missiles ? 'FCR  SAM' : 'FCR  GUN');
    const cx = 128, cy = 138, R = 100, k = R / (rangeKm * 1000);
    g.strokeStyle = DIM;
    g.lineWidth = 1.5;
    for (let i = 1; i <= 4; i++) {
      g.beginPath();
      g.arc(cx, cy, (R * i) / 4, 0, Math.PI * 2);
      g.stroke();
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      g.beginPath();
      g.moveTo(cx + Math.sin(a) * R * 0.92, cy - Math.cos(a) * R * 0.92);
      g.lineTo(cx + Math.sin(a) * R, cy - Math.cos(a) * R);
      g.stroke();
    }
    const sweep = mod(t.time * 2.6, Math.PI * 2);
    g.fillStyle = 'rgba(60,255,120,0.16)';
    g.beginPath();
    g.moveTo(cx, cy);
    g.arc(cx, cy, R, sweep - Math.PI / 2 - 0.6, sweep - Math.PI / 2);
    g.closePath();
    g.fill();
    g.strokeStyle = GREEN;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(cx, cy);
    g.lineTo(cx + Math.sin(sweep) * R, cy - Math.cos(sweep) * R);
    g.stroke();
    const up = t.heading + (v.turretYaw ?? 0);
    for (const c of v.contacts ?? []) {
      const dx = c.x - f.x, dz = c.z - f.z, d = Math.hypot(dx, dz);
      if (d > rangeKm * 1000) continue;
      const rel = Math.atan2(dx, -dz) - up;
      const x = cx + Math.sin(rel) * d * k, y = cy - Math.cos(rel) * d * k;
      const fade = 1 - mod(sweep - rel, Math.PI * 2) / (Math.PI * 2);
      g.fillStyle = `rgba(120,255,160,${0.35 + 0.65 * fade})`;
      g.fillRect(x - 3, y - 3, 6, 6);
    }
    g.fillStyle = GREEN;
    g.beginPath();
    g.moveTo(cx, cy - 7); g.lineTo(cx - 5, cy + 5); g.lineTo(cx + 5, cy + 5); g.closePath();
    g.fill();
    g.font = `bold 13px ${FONT}`;
    g.textBaseline = 'middle';
    g.textAlign = 'right';
    g.fillStyle = WHITE;
    g.fillText(`${rangeKm} KM`, 246, 18);
    const blink = Math.floor(t.time * 3) % 2 === 0;
    g.textAlign = 'left';
    g.fillStyle = v.lock ? RED : (v.locking ?? 0) > 0 && blink ? AMBER : DIM;
    g.fillText(v.lock ? 'TRACK' : (v.locking ?? 0) > 0 ? 'ACQ' : 'SEARCH', 12, 246);
    g.textAlign = 'right';
    g.fillStyle = GREEN;
    g.fillText(missiles ? `MSL ${v.missiles ?? 0}` : `RDS ${v.rounds ?? 0}`, 244, 246);
  };
}

/** The launcher's cells: ready, fired, and the one coming up next. */
const cellsPage: Draw = (g, f) => {
  const v = f.veh, t = f.tel;
  frame(g, 'LAUNCHER');
  const n = Math.max(v.missilesMax ?? 8, 1), left = v.missiles ?? 0;
  for (let i = 0; i < n; i++) {
    const col = i % 4, row = Math.floor(i / 4);
    const x = 26 + col * 54, y = 50 + row * 70;
    const fired = i < n - left;
    g.strokeStyle = fired ? '#3a3a3a' : GREEN;
    g.lineWidth = 2;
    g.strokeRect(x, y, 44, 56);
    if (!fired) {
      g.fillStyle = i === n - left ? AMBER : '#1c4a2a';
      g.fillRect(x + 6, y + 6, 32, 44);
    }
  }
  g.font = `bold 14px ${FONT}`;
  g.fillStyle = WHITE;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillText(`READY ${left}/${n}`, 14, 214);
  const blink = Math.floor(t.time * 3) % 2 === 0;
  g.fillStyle = v.lock ? RED : (v.locking ?? 0) > 0 && blink ? AMBER : DIM;
  g.textAlign = 'right';
  g.fillText(v.lock ? 'LAUNCH OK' : (v.locking ?? 0) > 0 ? 'LOCKING' : 'NO TRACK', 244, 214);
  g.fillStyle = f.engine === 'running' ? GREEN : AMBER;
  g.textAlign = 'left';
  g.fillText(f.engine === 'running' ? 'PWR ON' : 'PWR OFF', 14, 238);
};

// ─── Jets ───────────────────────────────────────────────────────────────────

/** Where a jet's cockpit tub starts and ends along the fuselage, from the eye and canopy. */
export function jetTub(eyeZ: number, cz: number, canopyLen: number): { zFront: number; zBack: number } {
  return { zFront: eyeZ - 1.06, zBack: cz + canopyLen / 2 - 0.05 };
}

export interface JetCockpitSpec {
  id: string;
  /** Pilot eye point in body axes. */
  eye: THREE.Vector3;
  sillY: number;
  /** Canopy centre along the fuselage and its size (half width and height). */
  cz: number;
  canopy: { len: number; w: number; h: number; framed: boolean };
  engines: number;
}

/**
 * A fighter cockpit in body axes: tub, glareshield and HUD, a panel laid out per
 * type (the F-16's two displays and up-front controls, the F-22's six screens, the
 * F-35's one wide display), side consoles, a side stick and throttle that move,
 * rudder pedals, the gear handle with its lights, the ejection seat, the canopy frame.
 */
export class JetCockpit {
  readonly group: THREE.Group;
  private kit: Kit;
  private stick = new THREE.Group();
  private throttle = new THREE.Group();
  private gear = new THREE.Group();
  private pedals: THREE.Group[] = [];
  private sp = 0;
  private sr = 0;
  private thr = 0;
  private yaw = 0;
  private gearA = -0.45;
  private glass: CanopyGlass;
  private pilot: PilotBody;

  constructor(s: JetCockpitSpec) {
    const kit = (this.kit = new Kit(s.engines, { panel: 0x464a4e, trim: 0x3c4044, wall: 0x363a3e, frame: 0x2a2d30, floor: 0x1e2022, seat: 0x3e4336, cushion: 0x2e3328, strap: 0x6c674b }, 0.12, {
      floor: s.eye.y - 1.1, sill: s.sillY, panel: V(0, s.eye.y - 0.46, s.eye.z - 0.62), half: s.canopy.w * 0.8, eye: s.eye.clone(),
    }));
    this.group = kit.group;
    const M = kit.M, put = kit.put.bind(kit), strut = kit.strut.bind(kit);
    const deck = kit.airplane(s.id);
    const { eye, sillY, cz, canopy: cp } = s;
    const ey = eye.y, ez = eye.z;
    const hw = cp.w - 0.03;
    const floorY = ey - 1.1, seatY = ey - 0.8, conY = ey - 0.5, gy = ey - 0.25;
    const pz = ez - 0.7;
    const { zFront, zBack } = jetTub(ez, cz, cp.len);
    const mid = (zFront + zBack) / 2, len = zBack - zFront;

    // ─── Tub: floor, walls, sill ledges and canopy rails, rear bulkhead ───────
    put(box(hw * 2, 0.03, len), M.floor, tr(0, floorY, mid));
    for (const sx of [-1, 1]) {
      put(box(0.03, sillY - floorY, len), M.wall, tr(sx * hw, (sillY + floorY) / 2, mid));
      put(box(0.15, 0.035, len + 0.08), M.trim, tr(sx * (hw + 0.065), sillY - 0.02, mid));
      strut(V(sx * (cp.w - 0.02), sillY + 0.01, cz - cp.len / 2 + 0.3), V(sx * (cp.w - 0.02), sillY + 0.01, zBack), 0.018, M.frame);
      // Wall detail: a stiffener and a map case on each side.
      put(box(0.02, 0.03, len * 0.8), M.frame, tr(sx * (hw - 0.02), sillY - 0.12, mid));
      put(box(0.03, 0.14, 0.24), M.floor, tr(sx * (hw - 0.03), conY + 0.12, ez + 0.05));
    }
    put(box(hw * 2, sillY + 0.14 - floorY, 0.04), M.wall, tr(0, (sillY + 0.14 + floorY) / 2, zBack));

    // ─── Coaming, glareshield, warning lamps ─────────────────────────────────
    // The coaming narrows forward under the windscreen, so it never stands out past the canopy.
    const zc = pz - 0.24;
    put(box(hw * 2, gy - (sillY - 0.08), pz - 0.02 - zc), M.shield, tr(0, (gy + sillY - 0.08) / 2, (zc + pz - 0.02) / 2));
    put(box(hw * 1.6, gy - 0.03 - (sillY - 0.08), zc - zFront), M.shield, tr(0, (gy - 0.03 + sillY - 0.08) / 2, (zFront + zc) / 2));
    put(box(hw * 2 - 0.06, 0.035, 0.16), M.shield, tr(0, gy - 0.005, pz + 0.05));
    put(cylX(0.019, 0.019, hw * 2 - 0.06, 10), M.shield, tr(0, gy - 0.022, pz + 0.13));
    for (const sx of [-1, 1]) {
      deck.coaming(sx * (hw - 0.108), gy + 0.013, pz + 0.052, 0.15, 0.145);
      strut(V(sx * (hw - 0.026), sillY + 0.007, pz), V(sx * (hw - 0.026), sillY + 0.007, ez), 0.012, M.rubber);
      for (let i = 0; i < 7; i++) put(cylY(0.005, 0.006, 0.006, 6), M.metal, tr(sx * hw, sillY - 0.001, pz + 0.086 * i));
      if (s.id !== 'f35') {
        strut(V(sx * 0.116, gy + 0.039, pz + 0.18), V(sx * 0.116, gy + 0.11, pz + 0.14), 0.009, M.steel);
        put(cylX(0.013, 0.013, 0.019, 10), M.key, tr(sx * 0.11, gy + 0.07, pz + 0.16));
      }
    }
    deck.strip(0, gy + (s.id === 'f35' ? -0.01 : 0.024), pz + (s.id === 'f35' ? 0.152 : 0.238), s.id === 'f35' ? 0.183 : 0.192);
    const lip = (x: number) => tr(x, gy - 0.018, pz + 0.164);
    deck.labels([-0.207, -0.146, 0.132, 0.18], gy - 0.018, pz + 0.1704, 0.055);
    kit.lamp(0.055, 0.024, lip(-0.207), 0xffa600, (f) => !!f.tel.warnings || f.tel.fuelFraction < 0.15);
    kit.lamp(0.055, 0.024, lip(-0.146), 0xff2a14, (f) => (f.engine === 'failed' || f.tel.health < 0.35 || !!f.veh.threat) && Math.floor(f.tel.time * 2.5) % 2 === 0);
    kit.lamp(0.04, 0.024, lip(0.132), 0x40ff70, (f) => !!f.veh.lock);
    if (s.id !== 'a10') kit.lamp(0.04, 0.024, lip(0.18), 0xffa600, (f) => !!f.veh.afterburner);

    // ─── Instrument panel ─────────────────────────────────────────────────────
    const tilt = 0.2, PH = 0.44, PW = hw * 2 - 0.03;
    const PM = basis(V(0, gy - 0.035, pz + 0.035), V(1, 0, 0), V(0, Math.cos(tilt), -Math.sin(tilt)));
    const on = (x: number, y: number, z = 0) => PM.clone().multiply(tr(x, y, z));
    put(box(PW, PH, 0.05), M.panel, on(0, -PH / 2, -0.025));
    const bottom = V(0, -PH, 0).applyMatrix4(PM);
    // Knee well and footwell under the panel.
    put(box(PW, bottom.y - floorY, 0.03), M.wall, tr(0, (bottom.y + floorY) / 2, pz - 0.3));
    for (const sx of [-1, 1]) put(box(0.12, 0.25, 0.04), M.floor, tr(sx * 0.13, floorY + 0.14, pz - 0.28));

    const dedLines = (f: InteriorFeed): [string, string][] => [
      ['UHF 251.00', 'STPT 1'],
      [`FUEL ${Math.round(f.tel.fuel)}`, `${String(Math.floor(f.tel.time / 60) % 60).padStart(2, '0')}:${String(Math.floor(f.tel.time) % 60).padStart(2, '0')}`],
      [f.veh.afterburner ? 'A/B' : `THR ${Math.round((f.veh.throttle ?? 0) * 100)}`, `G ${f.tel.gLoad.toFixed(1)}`],
    ];
    for (const side of [-1, 1]) {
      const px = side * (PW / 2 - 0.055);
      if (s.id === 'a10' || s.id === 'f35') deck.switches(on(px, -0.124), 0.093, 0.161);
      else deck.plate('vent', 0.089, 0.078, on(px, -0.083, 0.002));
      if (s.id === 'f35') deck.plate('vent', 0.09, 0.071, on(px, -0.25, 0.002));
    }
    deck.plate('type', 0.094, 0.051, pose(hw - 0.016, gy - 0.082, pz + 0.22, 0, -Math.PI / 2));
    deck.plate('eject', 0.15, 0.044, pose(-hw + 0.016, gy - 0.082, pz + 0.23, 0, Math.PI / 2));
    if (s.id === 'f22') {
      kit.face('keys', 0.17, 0.075, on(0, -0.06, 0.002));
      kit.screen(textPage(dedLines, 2), 0.13, 0.065, on(-0.2, -0.065), { bezel: 0.014 });
      kit.screen(textPage((f) => [[f.veh.lock ? 'TGT LOCK' : 'COM1 ARM', 'NAV'], [`M ${(f.veh.mach ?? 0).toFixed(2)}`, `AOA ${((f.veh.aoa ?? 0) * D).toFixed(0)}`]], 2, CYAN), 0.13, 0.065, on(0.2, -0.065), { bezel: 0.014 });
      kit.screen(mapPage, 0.19, 0.19, on(0, -0.255), { keys: true });
      kit.screen(drawPFD, 0.15, 0.15, on(-0.28, -0.24), { keys: true });
      kit.screen(jetStores, 0.15, 0.15, on(0.28, -0.24), { keys: true });
      kit.screen(jetSystems, 0.09, 0.09, on(-0.3, -0.39), { bezel: 0.014 });
      kit.screen(rwrPage, 0.09, 0.09, on(0.3, -0.39), { bezel: 0.014 });
      kit.face('annun', 0.24, 0.03, on(0, -0.395, 0.002));
    } else if (s.id === 'f35') {
      // One panoramic display: three portals behind a single glass.
      kit.portals([jetStores, mapPage, drawPFD], 0.19, 0.19, 0.008, on(0, -0.2));
      for (let i = 0; i < 9; i++) put(box(0.02, 0.008, 0.007), M.key, on(-0.28 + i * 0.07, -0.307, 0.027));
      kit.screen(jetSystems, 0.085, 0.085, on(0, -0.37), { bezel: 0.014 });
      kit.face('lights', 0.15, 0.075, on(-0.25, -0.37, 0.002));
      kit.face('xpdr', 0.15, 0.075, on(0.25, -0.37, 0.002));
    } else if (s.id === 'a10') {
      // The A-10: a wall of round gauges, one for each engine's speed and heat, with a pair of colour displays let into it.
      kit.face('keys', 0.17, 0.075, on(0, -0.06, 0.002));
      kit.screen(textPage(dedLines, 2.8), 0.13, 0.046, on(0, -0.135), { bezel: 0.01 });
      kit.screen(mapPage, 0.12, 0.12, on(-0.17, -0.12), { keys: true });
      kit.screen(jetStores, 0.12, 0.12, on(0.17, -0.12), { keys: true });
      kit.dial('att', 0.044, on(0, -0.225));
      kit.dial('alt', 0.033, on(-0.1, -0.265));
      kit.dial('vsi', 0.033, on(0.1, -0.265));
      kit.dial('nr', 0.029, on(0.21, -0.25));
      kit.dial('tot', 0.029, on(0.21, -0.32));
      kit.dial('nr', 0.029, on(0.285, -0.25));
      kit.dial('tot', 0.029, on(0.285, -0.32));
      kit.dial('fuel', 0.033, on(-0.21, -0.255));
      kit.screen(rwrPage, 0.075, 0.075, on(-0.21, -0.345), { bezel: 0.014 });
      kit.face('lights', 0.13, 0.065, on(0, -0.335, 0.002));
      kit.face('annun', 0.3, 0.032, on(0.12, -0.4, 0.002));
    } else {
      // F-16: up-front controls and data entry display under the HUD, two displays, standbys.
      kit.face('keys', 0.17, 0.075, on(0, -0.06, 0.002));
      kit.screen(textPage(dedLines, 2.8), 0.13, 0.046, on(0, -0.135), { bezel: 0.01 });
      kit.screen(mapPage, 0.13, 0.13, on(-0.2, -0.245), { keys: true });
      kit.screen(jetStores, 0.13, 0.13, on(0.2, -0.245), { keys: true });
      kit.face('lights', 0.15, 0.075, on(-0.2, -0.065, 0.002));
      kit.screen(rwrPage, 0.075, 0.075, on(0.2, -0.078), { bezel: 0.014 });
      kit.dial('att', 0.034, on(0, -0.225));
      kit.dial('alt', 0.03, on(0, -0.31));
      kit.dial('fuel', 0.029, on(-0.35, -0.2));
      kit.dial('vsi', 0.029, on(-0.35, -0.29));
      kit.dial('nr', 0.029, on(0.35, -0.2));
      kit.dial('tot', 0.029, on(0.35, -0.29));
      kit.face('annun', 0.3, 0.032, on(0, -0.385, 0.002));
    }
    // Panel screws.
    for (let i = 0; i <= 8; i++) for (const y of [-0.012, -PH + 0.012]) put(cylZ(0.004, 0.004, 0.004, 8), M.metal, on(-PW / 2 + 0.02 + (i * (PW - 0.04)) / 8, y, 0.002));

    // Gear handle low on the left of the panel, with its three greens and the red transit light.
    const gx = -PW / 2 + 0.05, gyP = s.id === 'f35' ? -0.36 : -0.39;
    put(box(0.06, 0.1, 0.012), M.knob, on(gx, gyP + 0.01, 0.006));
    const gm = new THREE.Group();
    gm.applyMatrix4(on(gx, gyP + 0.01, 0.012));
    kit.group.add(gm);
    gm.add(this.gear);
    put(box(0.012, 0.012, 0.07), M.metal, tr(0, 0, 0.035), this.gear);
    put(cylX(0.022, 0.022, 0.018, 16), M.cream, tr(0, 0, 0.075), this.gear);
    const down = (f: InteriorFeed) => (f.veh.gearPos ?? 0) > 0.98;
    for (let i = 0; i < 3; i++) kit.lamp(0.012, 0.012, on(gx + 0.045, gyP + 0.04 - i * 0.02, 0.008), 0x40ff60, down);
    kit.lamp(0.016, 0.012, on(gx + 0.045, gyP - 0.025, 0.008), 0xff2a14, (f) => { const p = f.veh.gearPos ?? 0; return p > 0.02 && p < 0.98; });

    // ─── HUD (the F-35's symbology is its helmet's, so no combiner glass) ────
    const hz = ez - 0.62, hs = 0.3, hy = ey - 0.07;
    if (s.id !== 'f35') {
      put(box(0.22, 0.075, 0.24), M.shield, tr(0, gy + 0.03, hz + 0.03));
      put(box(0.15, 0.006, 0.14), M.lens, tr(0, gy + 0.07, hz + 0.02));
      for (const sx of [-1, 1]) strut(V(sx * 0.11, gy + 0.065, hz + 0.08), V(sx * 0.11, ey + 0.04, hz - 0.01), 0.004, M.metal, kit.group, 6);
      strut(V(-0.11, ey + 0.04, hz - 0.01), V(0.11, ey + 0.04, hz - 0.01), 0.004, M.metal, kit.group, 6);
      kit.mesh(new THREE.PlaneGeometry(0.21, 0.2), M.glass, pose(0, ey - 0.06, hz + 0.035, 0.3), 11);
    }
    kit.hud(hudPage(256 - (ey - hy) * (512 / hs), ((ez - hz) * 512) / hs), hs, basis(V(0, hy, hz), V(1, 0, 0), V(0, 1, 0)));

    // ─── Side consoles: throttle on the left, side stick on the right ───────
    const cz0 = pz + 0.14, cz1 = ez + 0.22, cw = 0.15;
    for (const sx of [-1, 1]) {
      const x = sx * (hw - cw / 2 - 0.01);
      put(box(cw, conY - floorY, cz1 - cz0), M.panel, tr(x, (conY + floorY) / 2 - 0.0005, (cz0 + cz1) / 2));
      put(box(0.01, 0.02, cz1 - cz0), M.trim, tr(x - (sx * cw) / 2, conY - 0.005, (cz0 + cz1) / 2));
      if (sx < 0) kit.consoleFaces(['lights', 'radio', 'engine'], x, conY + 0.0005, cw - 0.02, cz0 + 0.27, cz1);
      else {
        kit.consoleFaces(['xpdr'], x, conY + 0.0005, cw - 0.02, cz0, cz0 + 0.2);
        kit.consoleFaces(['autopilot', 'breakers'], x, conY + 0.0005, cw - 0.02, cz0 + 0.4, cz1);
      }
    }
    // Throttle: quadrant slot with the afterburner detent, lever and a HOTAS grip.
    const tx = -(hw - cw / 2 - 0.01), tz = cz0 + 0.14;
    put(box(0.05, 0.012, 0.22), M.knob, tr(tx, conY + 0.006, tz));
    put(box(0.055, 0.016, 0.012), M.yellow, tr(tx, conY + 0.012, tz - 0.08));
    this.throttle.position.set(tx, conY + 0.01, tz + 0.05);
    kit.group.add(this.throttle);
    put(box(0.022, 0.15, 0.028), M.knob, tr(0, 0.075, 0), this.throttle);
    put(box(0.06, 0.075, 0.11), M.rubber, tr(0.008, 0.17, -0.012, 0.15), this.throttle);
    put(box(0.02, 0.012, 0.02), M.key, tr(0.03, 0.21, -0.04), this.throttle);
    put(cylY(0.007, 0.007, 0.012, 8), M.red, tr(-0.015, 0.212, -0.03), this.throttle);
    put(box(0.008, 0.02, 0.03), M.knob, tr(0.04, 0.17, -0.03), this.throttle);
    put(box(0.014, 0.01, 0.014), M.metal, tr(-0.01, 0.21, 0.01), this.throttle);
    // Side stick: base, boot, grip with hat switches, trigger and weapon release; an armrest behind it.
    const stx = hw - cw / 2 - 0.01, stz = pz + 0.42;
    put(box(0.1, 0.02, 0.13), M.knob, tr(stx, conY + 0.01, stz));
    put(cylY(0.03, 0.042, 0.035, 14), M.rubber, tr(stx, conY + 0.035, stz));
    this.stick.position.set(stx, conY + 0.035, stz);
    kit.group.add(this.stick);
    put(cylY(0.014, 0.016, 0.05, 10), M.knob, tr(0, 0.03, 0), this.stick);
    put(box(0.042, 0.11, 0.05), M.rubber, tr(0, 0.105, 0.008, -0.18), this.stick);
    put(box(0.05, 0.03, 0.06), M.knob, tr(0, 0.17, -0.005, -0.18), this.stick);
    put(box(0.012, 0.03, 0.016), M.metal, tr(0, 0.12, -0.03, 0.45), this.stick);
    put(cylY(0.008, 0.008, 0.008, 8), M.red, tr(-0.014, 0.188, -0.012), this.stick);
    put(cylY(0.006, 0.006, 0.01, 8), M.key, tr(0.012, 0.19, -0.02), this.stick);
    put(cylY(0.006, 0.006, 0.01, 8), M.key, tr(0.012, 0.188, 0.008), this.stick);
    put(box(0.035, 0.02, 0.09), M.cushion, tr(stx, conY + 0.012, stz + 0.16));

    // ─── Rudder pedals ───────────────────────────────────────────────────────
    for (const sx of [-1, 1]) {
      const p = new THREE.Group();
      const z0 = pz - 0.18;
      p.position.set(sx * 0.13, floorY + 0.13, z0);
      p.userData = { z0, side: sx };
      kit.group.add(p);
      this.pedals.push(p);
      put(box(0.09, 0.17, 0.02), M.knob, tr(0, 0, 0, -0.5), p);
      put(box(0.075, 0.012, 0.022), M.metal, tr(0, -0.05, 0.03, -0.5), p);
      put(box(0.02, 0.02, 0.18), M.metal, tr(0, -0.07, -0.09), p);
    }

    // ─── Ejection seat ───────────────────────────────────────────────────────
    const sz = ez + 0.02, backZ = ez + 0.27;
    put(box(0.48, seatY - 0.06 - floorY, 0.42), M.seat, tr(0, (seatY - 0.06 + floorY) / 2, sz));
    put(box(0.47, 0.09, 0.46), M.seat, tr(0, seatY - 0.04, sz - 0.02));
    put(box(0.42, 0.05, 0.42), M.cushion, tr(0, seatY + 0.02, sz - 0.03));
    put(box(0.47, 0.9, 0.08), M.seat, tr(0, seatY + 0.44, backZ, 0.2));
    put(box(0.41, 0.72, 0.045), M.cushion, tr(0, seatY + 0.42, backZ - 0.055, 0.2));
    put(box(0.33, 0.27, 0.17), M.seat, tr(0, ey + 0.08, ez + 0.4, 0.2));
    put(box(0.28, 0.2, 0.02), M.cushion, tr(0, ey + 0.06, ez + 0.315, 0.2));
    for (const sx of [-1, 1]) {
      // Catapult rails, side guards with warning stripes, harness.
      strut(V(sx * 0.2, seatY - 0.05, ez + 0.34), V(sx * 0.19, ey + 0.26, ez + 0.47), 0.016, M.metal);
      put(box(0.03, 0.32, 0.36), M.seat, tr(sx * 0.25, seatY + 0.13, sz + 0.02, 0.1));
      for (let i = 0; i < 4; i++) put(box(0.032, 0.03, 0.06), i % 2 ? M.yellow : M.knob, tr(sx * 0.252, seatY + 0.26, sz - 0.12 + i * 0.06));
      put(box(0.05, 0.62, 0.012), M.strap, tr(sx * 0.1, seatY + 0.44, backZ - 0.08, 0.2));
      put(box(0.05, 0.012, 0.3), M.strap, tr(sx * 0.16, seatY + 0.05, sz - 0.04));
    }
    put(new THREE.CylinderGeometry(0.035, 0.035, 0.012, 16), M.metal, tr(0, seatY + 0.06, sz - 0.12));
    // The ejection handle: a yellow and black loop at the front of the seat pan.
    for (let i = 0; i < 7; i++) put(box(0.022, 0.02, 0.022), i % 2 ? M.yellow : M.knob, tr(-0.066 + i * 0.022, seatY + 0.035, sz - 0.27));
    for (const sx of [-1, 1]) put(box(0.02, 0.02, 0.05), M.yellow, tr(sx * 0.077, seatY + 0.035, sz - 0.245));

    // ─── Canopy frame: arches with grab handles; mirrors on a forward bow ───
    for (const f of cp.framed ? [-0.32, 0.45] : [0.55]) {
      const zz = cz + (f * cp.len) / 2, k = Math.sqrt(Math.max(0, 1 - f * f)) * 0.97;
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 14; i++) {
        const a = (i / 14) * Math.PI;
        pts.push(V(Math.cos(a) * cp.w * k, sillY - 0.04 + Math.sin(a) * cp.h * k, zz));
      }
      for (let i = 0; i < 14; i++) strut(pts[i], pts[i + 1], 0.024, M.frame, kit.group, 8);
      const top = sillY - 0.04 + cp.h * k;
      strut(V(-0.1, top - 0.05, zz), V(0.1, top - 0.05, zz), 0.008, M.metal, kit.group, 6);
      if (zz < ez - 0.3) {
        for (const a of [-0.42, 0, 0.42]) {
          const x = Math.sin(a) * cp.w * k * 0.9, y = top - 0.045 - Math.abs(a) * 0.04;
          put(box(0.13, 0.05, 0.012), M.frame, pose(x, y, zz + 0.02, -0.25, -a * 0.6));
          put(box(0.12, 0.042, 0.004), M.mirror, pose(x, y, zz + 0.027, -0.25, -a * 0.6));
        }
      }
    }
    this.pilot = new PilotBody(put, { suit: M.suit, glove: M.glove, boot: M.boot, paper: M.cream, board: M.bezel }, kit.group, {
      x: 0, seat: seatY + 0.02, floor: floorY, pedal: pz - 0.18, back: ez + 0.25,
      right: { on: this.stick, at: tr(0.002, 0.1, 0.008, -0.18) },
      left: { on: this.throttle, at: tr(0.008, 0.172, -0.012, -0.25) },
    });
    this.glass = kit.keep(new CanopyGlass(eye.clone(), sillY + 0.02, 1.1));
    kit.group.add(this.glass.mesh);
    kit.finish();
  }

  /** Move the controls with the pilot's inputs and refresh the displays. */
  update(f: CockpitFrame): void {
    const v = f.veh ?? {}, k = Math.min(1, f.dt * 12);
    this.sp += (clamp(f.stickPitch * 0.12, -0.16, 0.16) - this.sp) * k;
    this.sr += (clamp(f.stickRoll * 0.06, -0.16, 0.16) - this.sr) * k;
    this.stick.rotation.set(this.sp, 0, this.sr);
    this.thr += ((v.throttle ?? 0) - this.thr) * Math.min(1, f.dt * 8);
    this.throttle.rotation.x = 0.34 - this.thr * 0.64 - (v.afterburner ? 0.08 : 0);
    this.yaw += (clamp(v.yaw ?? 0, -1, 1) - this.yaw) * k;
    for (const p of this.pedals) p.position.z = p.userData.z0 - p.userData.side * this.yaw * 0.05;
    this.gearA += ((v.gearDown ? -0.45 : 0.45) - this.gearA) * Math.min(1, f.dt * 10);
    this.gear.rotation.x = this.gearA;
    this.pilot.update();
    this.glass.update(f.dt, f.sun, f.rain, f.tel.airspeed, f.daylight);
    this.kit.update(f);
  }

  dispose(): void {
    this.kit.dispose();
  }
}

// ─── Ground vehicles ────────────────────────────────────────────────────────

/** Where the crew sit in a ground vehicle, in turret axes (origin on the turret ring, −Z toward the gun). */
export interface CrewGeo {
  cls: GroundClass;
  /** Eye point of the interior view. */
  eye: THREE.Vector3;
  /** Plan outline [x, z] of the compartment, its roof and floor heights, and the turret ring radius. */
  outline: [number, number][];
  th: number;
  floorY: number;
  ringR: number;
  /** The gun's trunnion height. */
  gunY: number;
  /** In hull axes and fixed to the hull (a truck's cab), rather than turning with the turret. */
  hull?: boolean;
  /** The armour's paint: the turret roof seen through the vision blocks. */
  skin?: THREE.Material;
}

/** A wall between two plan points, as boxes round an optional window ([u0, u1] fractions along it, [y0, y1] heights). */
function wallPieces(kit: Kit, a: [number, number], b: [number, number], y0: number, y1: number, mat: THREE.Material, win?: [number, number, number, number], t = 0.03): void {
  const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
  const ry = Math.atan2(-dz, dx);
  const at = (u: number, y: number) => tr(a[0] + (dx * u) / len, y, a[1] + (dz * u) / len, 0, ry, 0);
  if (!win) {
    kit.put(box(len, y1 - y0, t), mat, at(len / 2, (y0 + y1) / 2));
    return;
  }
  const u0 = win[0] * len, u1 = win[1] * len, w0 = win[2], w1 = win[3];
  kit.put(box(len, w0 - y0, t), mat, at(len / 2, (y0 + w0) / 2));
  kit.put(box(len, y1 - w1, t), mat, at(len / 2, (w1 + y1) / 2));
  kit.put(box(u0, w1 - w0, t), mat, at(u0 / 2, (w0 + w1) / 2));
  kit.put(box(len - u1, w1 - w0, t), mat, at((u1 + len) / 2, (w0 + w1) / 2));
  // Frame round the glass, and the glass.
  const M = kit.M;
  kit.put(box(u1 - u0 + 0.04, 0.03, 0.05), M.frame, at((u0 + u1) / 2, w0));
  kit.put(box(u1 - u0 + 0.04, 0.03, 0.05), M.frame, at((u0 + u1) / 2, w1));
  kit.put(box(0.03, w1 - w0, 0.05), M.frame, at(u0, (w0 + w1) / 2));
  kit.put(box(0.03, w1 - w0, 0.05), M.frame, at(u1, (w0 + w1) / 2));
  kit.mesh(new THREE.PlaneGeometry(u1 - u0, w1 - w0), M.glass, at((u0 + u1) / 2, (w0 + w1) / 2), 11);
}

/** A flat plan shape (x, z points) at height y, facing up or down, with round holes [x, z, r] and rectangles [x0, z0, x1, z1]. */
function planShape(pts: [number, number][], y: number, up: boolean, holes: [number, number, number][] = [], rects: [number, number, number, number][] = []): THREE.BufferGeometry {
  // Shape coordinates (x, s): s = z for a face looking down, s = −z for one looking up.
  const s = up ? -1 : 1;
  const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, z * s)));
  for (const [x, z, r] of holes) {
    const p = new THREE.Path();
    p.absarc(x, z * s, r, 0, Math.PI * 2, false);
    shape.holes.push(p);
  }
  for (const [x0, z0, x1, z1] of rects) {
    const p = new THREE.Path();
    p.moveTo(x0, z0 * s);
    p.lineTo(x1, z0 * s);
    p.lineTo(x1, z1 * s);
    p.lineTo(x0, z1 * s);
    p.closePath();
    shape.holes.push(p);
  }
  const g = new THREE.ShapeGeometry(shape, 24);
  g.rotateX(up ? -Math.PI / 2 : Math.PI / 2);
  g.translate(0, y, 0);
  return g;
}

/**
 * The crew station a ground vehicle's interior camera sits in, in turret axes.
 * It turns with the turret, and the gun's breech elevates with the gun.
 */
export class CrewStation {
  readonly group: THREE.Group;
  private kit: Kit;
  private breech = new THREE.Group();
  private handles: THREE.Object3D[] = [];
  private lastYaw = 0;
  private slew = 0;

  constructor(private c: CrewGeo, private ring: { y: number; z: number }) {
    const cls = c.cls;
    const white = cls === 'mbt' || cls === 'ifv' || cls === 'lav';
    const kit = (this.kit = new Kit(1, {
      panel: 0x3a3f3a, trim: white ? 0x7c7a70 : 0x4a5246, wall: white ? 0xb4b0a2 : 0x56604f, frame: 0x2a2d2a,
      floor: 0x2b2d2b, seat: 0x2f3329, cushion: 0x262a22, strap: 0x5e5a44,
    }, cls === 'light' ? 0 : c.hull ? 0.12 : white ? 0.34 : 0.16, {
      floor: c.floorY, sill: c.eye.y - 0.1, panel: V(c.eye.x, c.eye.y - 0.5, c.eye.z - 0.45), half: 0.35, eye: c.eye.clone(),
    }));
    this.group = kit.group;
    this.breech.position.set(0, c.gunY, 0);
    kit.group.add(this.breech);
    if (white) this.turretInterior();
    else if (cls === 'light') this.ringMount();
    else this.fireControlCab();
    kit.finish();
  }

  /** Seat with back and harness, facing forward, its pan top at y; on a post `pedestal` tall. */
  private seat(x: number, y: number, z: number, pedestal: number): void {
    const M = this.kit.M, put = this.kit.put.bind(this.kit);
    put(box(0.42, 0.07, 0.4), M.seat, tr(x, y - 0.035, z));
    put(box(0.38, 0.04, 0.36), M.cushion, tr(x, y + 0.02, z));
    put(box(0.42, 0.52, 0.06), M.seat, tr(x, y + 0.3, z + 0.21, 0.12));
    put(box(0.36, 0.44, 0.035), M.cushion, tr(x, y + 0.3, z + 0.175, 0.12));
    for (const sx of [-1, 1]) put(box(0.045, 0.42, 0.01), M.strap, tr(x + sx * 0.09, y + 0.3, z + 0.155, 0.12));
    if (pedestal > 0) put(cylY(0.05, 0.07, pedestal, 12), M.steel, tr(x, y - 0.07 - pedestal / 2, z + 0.02));
  }

  /** Twin hand grips on a yoke, with thumb switches and triggers (the gunner's and the operator's handles). */
  private grip(x: number, y: number, z: number): void {
    const M = this.kit.M, put = this.kit.put.bind(this.kit);
    const g = new THREE.Group();
    g.position.set(x, y, z);
    this.kit.group.add(g);
    this.handles.push(g);
    put(box(0.12, 0.06, 0.09), M.panel, tr(0, 0, 0), g);
    for (const sx of [-1, 1]) {
      put(box(0.04, 0.13, 0.045), M.rubber, tr(sx * 0.075, 0.06, -0.01, -0.25, 0, sx * 0.15), g);
      put(cylY(0.008, 0.008, 0.012, 8), sx < 0 ? M.red : M.key, tr(sx * 0.078, 0.13, -0.025), g);
      put(box(0.012, 0.03, 0.014), M.metal, tr(sx * 0.075, 0.06, -0.045, 0.5), g);
    }
  }

  /** Tank and IFV: the commander's cupola with vision blocks, over the fighting compartment. */
  private turretInterior(): void {
    const { c } = this, kit = this.kit, M = kit.M, put = kit.put.bind(kit), strut = kit.strut.bind(kit);
    const E = c.eye, mbt = c.cls === 'mbt';
    // The vision blocks sit level with the eye, a slot of glass each in a thick steel ring.
    const rc = 0.42, bandLo = E.y - 0.075, bandHi = E.y + 0.075, roofY = c.th - 0.06;
    const ins = c.outline.map(([x, z]): [number, number] => [x * 0.93, z * 0.93]);
    const front = ins.reduce((m, p) => Math.min(m, p[1]), 0), back = ins.reduce((m, p) => Math.max(m, p[1]), 0);
    const I = new THREE.Matrix4();

    // Turret walls and roof (with the cupola opening), the ring and the basket below it.
    for (let i = 0; i < ins.length; i++) wallPieces(kit, ins[i], ins[(i + 1) % ins.length], 0, roofY, M.wall);
    put(planShape(ins, roofY, false, [[E.x, E.z, rc + 0.035]]), M.wall, I);
    // Outside, the turret roof in its paint: what the blocks look down on (the hull's own is hidden in here).
    if (c.skin) {
      put(planShape(c.outline, c.th, true, [[E.x, E.z, rc + 0.07]]), c.skin, I);
      put(new THREE.CylinderGeometry(rc + 0.07, rc + 0.07, bandLo - c.th + 0.02, 32, 1, true), c.skin, tr(E.x, (bandLo + c.th) / 2, E.z));
    }
    put(planShape(ins, 0, true, [[0, 0, c.ringR]]), M.floor, I);
    put(new THREE.CylinderGeometry(c.ringR, c.ringR, -c.floorY, 32, 1, true), M.wallIn, tr(0, c.floorY / 2, 0));
    put(new THREE.CircleGeometry(c.ringR, 32).rotateX(-Math.PI / 2), M.floor, tr(0, c.floorY + 0.01, 0));
    put(new THREE.TorusGeometry(c.ringR + 0.02, 0.035, 6, 48).rotateX(Math.PI / 2), M.steel, tr(0, -0.02, 0));
    // Floor plate tread and a grab rail round the basket.
    for (let i = -3; i <= 3; i++) put(box(c.ringR * 1.6, 0.006, 0.02), M.steel, tr(0, c.floorY + 0.018, i * 0.16, 0, 0.6));
    strut(V(-c.ringR * 0.7, c.floorY + 0.55, c.ringR * 0.7), V(c.ringR * 0.7, c.floorY + 0.55, c.ringR * 0.7), 0.018, M.metal);
    // Roof stiffeners and cable runs.
    for (const x of mbt ? [-0.9, -0.2, 1.05] : [-0.55, 0.45]) put(box(0.05, 0.05, (back - front) * 0.75), M.trim, tr(x, roofY - 0.025, (front + back) / 2));
    for (const sx of [-1, 1]) strut(V(sx * 0.3, roofY - 0.06, front * 0.8), V(sx * 0.3, roofY - 0.06, back * 0.6), 0.012, M.knob, kit.group, 6);

    // ─── Cupola: lower collar, ledge with azimuth ring and traverse crank, vision blocks, hatch ───
    put(new THREE.CylinderGeometry(rc + 0.035, rc + 0.035, bandLo - roofY + 0.02, 32, 1, true), M.wallIn, tr(E.x, (bandLo + roofY) / 2, E.z));
    put(new THREE.RingGeometry(rc - 0.04, rc + 0.04, 40).rotateX(-Math.PI / 2), M.trim, tr(E.x, bandLo, E.z));
    put(new THREE.TorusGeometry(rc - 0.04, 0.014, 6, 40).rotateX(Math.PI / 2), M.steel, tr(E.x, bandLo + 0.005, E.z));
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      put(box(0.006, 0.004, i % 3 ? 0.02 : 0.04), M.cream, tr(E.x + Math.sin(a) * (rc - 0.01), bandLo + 0.004, E.z - Math.cos(a) * (rc - 0.01), 0, -a, 0));
    }
    const crankA = 2.1, cs = Math.sin(crankA), cc = Math.cos(crankA);
    put(box(0.04, 0.05, 0.12), M.steel, tr(E.x + cs * rc, bandLo - 0.05, E.z - cc * rc, 0, -crankA));
    strut(V(E.x + cs * rc, bandLo - 0.03, E.z - cc * rc), V(E.x + cs * (rc - 0.12), bandLo - 0.07, E.z - cc * (rc - 0.12)), 0.01, M.metal);
    put(cylY(0.016, 0.016, 0.08, 10), M.red, tr(E.x + cs * (rc - 0.13), bandLo - 0.03, E.z - cc * (rc - 0.13)));
    // Six blocks, as the periscopes outside; steel between them.
    const N = 6, chord = 2 * rc * Math.tan(Math.PI / N), bh = bandHi - bandLo, bw = chord * 0.5;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2, b = a + Math.PI / N;
      const m = basis(V(E.x + Math.sin(a) * rc, (bandLo + bandHi) / 2, E.z - Math.cos(a) * rc), V(Math.cos(a), 0, Math.sin(a)), V(0, 1, 0));
      // Thick tinted glass lets the view through but not the sun's patch onto the far wall.
      kit.mesh(new THREE.PlaneGeometry(bw, bh), M.glass, m, 11).castShadow = true;
      put(box(bw + 0.03, 0.028, 0.08), M.frame, m.clone().multiply(tr(0, bh / 2 + 0.01, -0.02)));
      put(box(bw + 0.03, 0.028, 0.08), M.frame, m.clone().multiply(tr(0, -bh / 2 - 0.01, -0.02)));
      put(box(0.018, 0.012, 0.01), M.lens, m.clone().multiply(tr(-bw / 2 + 0.03, -bh / 2 - 0.006, 0.023)));
      // The steel between this block and the next: flat, facing in.
      const mb = basis(V(E.x + Math.sin(b) * (rc + 0.01), (bandLo + bandHi) / 2, E.z - Math.cos(b) * (rc + 0.01)), V(Math.cos(b), 0, Math.sin(b)), V(0, 1, 0));
      put(new THREE.PlaneGeometry(chord - bw + 0.03, bh + 0.08), M.wall, mb);
      // On that steel: bolts at its corners, and by turns a grab handle, a switch box with its conduit, a data plate.
      const gap = chord - bw, face = (x: number, y: number, z = 0, rz = 0) => mb.clone().multiply(tr(x, y, z, 0, 0, rz));
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        put(cylZ(0.0065, 0.0065, 0.007, 6), M.steel, face(sx * (gap / 2 - 0.022), sy * (bh / 2 - 0.002), 0.003));
        put(cylZ(0.0095, 0.0095, 0.002, 12), M.metal, face(sx * (gap / 2 - 0.022), sy * (bh / 2 - 0.002), 0.001));
      }
      if (i % 3 === 0) {
        put(cylX(0.007, 0.007, gap * 0.5, 10), M.knob, face(0, 0.02, 0.034));
        for (const sx of [-1, 1]) put(cylZ(0.006, 0.006, 0.034, 8), M.knob, face(sx * gap * 0.25, 0.02, 0.017));
        kit.face('placard', 0.07, 0.03, face(0, -0.045, 0.002));
      } else if (i % 3 === 1) {
        put(box(0.078, 0.056, 0.026), M.panel, face(0.01, 0.008, 0.013));
        put(cylZ(0.011, 0.012, 0.012, 14), M.knob, face(-0.008, 0.012, 0.031));
        put(box(0.004, 0.018, 0.012), M.metal, face(0.024, 0.014, 0.03, 0.3));
        kit.lamp(0.007, 0.007, face(0.036, -0.008, 0.027), 0xffa600, (f) => f.engine === 'running', 0.004);
        put(cylY(0.005, 0.005, bh * 0.5, 8), M.rubber, face(0.01, -0.052, 0.008));
      } else {
        kit.face('vic', 0.09, 0.045, face(0, 0.012, 0.003));
        put(cylX(0.005, 0.005, gap * 0.9, 8), M.rubber, face(0, -0.045, 0.007));
        for (const sx of [-1, 0, 1]) put(box(0.01, 0.018, 0.012), M.metal, face(sx * gap * 0.34, -0.045, 0.006));
      }
      // The block's steel sides, square and thin.
      for (const sx of [-1, 1]) put(new THREE.BoxGeometry(0.014, bh + 0.03, 0.06), M.frame, m.clone().multiply(tr(sx * (bw / 2 + 0.007), 0, 0.03)));
    }
    put(new THREE.CylinderGeometry(rc + 0.04, rc + 0.04, 0.08, 32, 1, true), M.wallIn, tr(E.x, bandHi + 0.05, E.z));
    put(cylY(rc + 0.05, rc + 0.05, 0.03, 32), M.wall, tr(E.x, bandHi + 0.105, E.z));
    put(new THREE.TorusGeometry(rc - 0.08, 0.03, 8, 32).rotateX(Math.PI / 2), M.cushion, tr(E.x, bandHi + 0.08, E.z));
    strut(V(E.x - rc * 0.6, bandHi + 0.06, E.z + 0.06), V(E.x + rc * 0.6, bandHi + 0.06, E.z + 0.06), 0.014, M.metal);
    put(box(0.05, 0.03, 0.1), M.red, tr(E.x + rc * 0.5, bandHi + 0.075, E.z - 0.15));
    kit.glow(box(0.1, 0.012, 0.05), 0xbfd4ff, tr(E.x - rc * 0.45, bandHi + 0.085, E.z + 0.12), 1.4);

    // ─── The gun: breech, recoil guard, coaxial machine gun (they elevate with the gun) ───
    const B = this.breech;
    if (mbt) {
      put(box(0.52, 0.46, 0.8), M.steel, tr(0, 0, 0.62), B);
      put(box(0.44, 0.4, 0.06), M.knob, tr(0, 0, 1.04), B);
      put(box(0.06, 0.24, 0.05), M.metal, tr(0.14, -0.06, 1.08, 0, 0, 0.3), B);
      for (const sx of [-1, 1]) put(cylZ(0.065, 0.065, 0.9, 14), M.metal, tr(sx * 0.17, 0.3, 0.35), B);
      put(cylZ(0.24, 0.26, 0.4, 20), M.steel, tr(0, 0, 0.1), B);
      // Deflector guard: a rail cage behind the breech.
      for (const sx of [-1, 1]) {
        strut(V(sx * 0.36, -0.22, 0.7), V(sx * 0.36, -0.22, 1.6), 0.018, M.yellow, B);
        strut(V(sx * 0.36, 0.22, 0.7), V(sx * 0.36, 0.22, 1.6), 0.018, M.yellow, B);
        strut(V(sx * 0.36, -0.22, 1.6), V(sx * 0.36, 0.22, 1.6), 0.018, M.yellow, B);
      }
      strut(V(-0.36, 0.22, 1.6), V(0.36, 0.22, 1.6), 0.018, M.yellow, B);
      put(box(0.66, 0.02, 0.86), M.cushion, tr(0, -0.26, 1.15), B);
      put(box(0.14, 0.14, 0.62), M.knob, tr(0.42, 0.02, 0.35), B);
      put(box(0.2, 0.18, 0.26), M.olive, tr(0.42, -0.14, 0.62), B);
    } else {
      // 25 mm chain gun: receiver, dual feeder, ammunition chutes to the ready boxes.
      put(box(0.3, 0.26, 0.9), M.steel, tr(0, 0, 0.45), B);
      put(box(0.44, 0.24, 0.3), M.knob, tr(0, 0.01, 0.05), B);
      put(box(0.22, 0.16, 0.2), M.olive, tr(0, 0.18, 0.7), B);
      for (const sx of [-1, 1]) {
        strut(V(sx * 0.22, -0.05, 0.05), V(sx * 0.42, -0.45, -0.05), 0.05, M.knob, B, 8);
        put(box(0.32, 0.36, 0.5), M.olive, tr(sx * 0.48, -0.65, -0.1));
        put(box(0.33, 0.02, 0.51), M.steel, tr(sx * 0.48, -0.46, -0.1));
      }
      put(box(0.12, 0.12, 0.5), M.knob, tr(0.3, 0.02, 0.4), B);
    }

    // ─── Commander's station: seat, displays, control handle, radios ─────────
    this.seat(E.x, E.y - 0.86, E.z + 0.1, E.y - 0.86 - c.floorY - 0.07);
    kit.screen(crewStatus, 0.17, 0.13, pose(E.x - 0.08, E.y - 0.5, E.z - 0.4, 0.75), { keys: true, bezel: 0.02 });
    kit.screen(mbt ? mapPage : sightPage, 0.13, 0.13, pose(E.x + 0.28, E.y - 0.56, E.z - 0.18, 0.7, -0.75), { keys: true, bezel: 0.018 });
    put(box(0.3, 0.05, 0.22), M.panel, pose(E.x - 0.08, E.y - 0.6, E.z - 0.33, 0.75));
    put(box(0.05, E.y - 0.6 - c.floorY, 0.05), M.steel, tr(E.x - 0.08, (E.y - 0.62 + c.floorY) / 2, E.z - 0.42));
    put(cylY(0.03, 0.04, E.y - 0.78 - c.floorY, 10), M.steel, tr(E.x + 0.2, (E.y - 0.78 + c.floorY) / 2, E.z - 0.22));
    this.grip(E.x + 0.2, E.y - 0.76, E.z - 0.22);
    kit.face('turret', 0.18, 0.09, pose(E.x - 0.3, E.y - 0.42, E.z - 0.1, 0.5, 0.8));
    const side = E.x > 0 ? 1 : -1, rx = E.x + side * 0.36, rz = E.z + 0.45;
    put(box(0.3, 0.42, 0.26), M.olive, tr(rx, 0.32, rz));
    kit.face('sincgars', 0.26, 0.13, pose(rx, 0.42, rz - 0.132));
    kit.face('vic', 0.26, 0.13, pose(rx, 0.24, rz - 0.132));
    kit.lamp(0.012, 0.012, pose(rx + 0.11, 0.53, rz - 0.135), 0x40ff60, (f) => f.engine === 'running');
    put(cylY(0.06, 0.06, 0.4, 14), M.red, tr(rx - side * 0.1, 0.25, rz + 0.25));
    put(cylY(0.025, 0.03, 0.06, 10), M.knob, tr(rx - side * 0.1, 0.48, rz + 0.25));

    // ─── Gunner's station ahead and below: sight eyepiece, display, handles ──
    const gx = mbt ? E.x - 0.05 : -E.x, gz = E.z - (mbt ? 0.95 : 0.8), gs = mbt ? 1 : -1;
    this.seat(gx, -0.42, gz + 0.35, -0.42 - c.floorY - 0.07);
    put(box(0.26, 0.2, 0.4), M.steel, tr(gx, 0.33, gz - 0.25));
    for (const sx of [-1, 1]) put(cylZ(0.045, 0.05, 0.08, 14), M.rubber, tr(gx + sx * 0.05, 0.33, gz - 0.02));
    put(box(0.24, 0.05, 0.06), M.cushion, tr(gx, 0.42, gz - 0.02));
    kit.screen(sightPage, 0.15, 0.12, pose(gx + gs * 0.26, 0.18, gz - 0.05, 0.25, -gs * 0.5), { keys: true, bezel: 0.018 });
    this.grip(gx, -0.05, gz + 0.05);
    kit.face('fireSup', 0.22, 0.11, pose(gx - gs * 0.28, 0.0, gz + 0.05, 0.6, gs * 0.5));

    // ─── Ammunition: the ready rack behind its blast door (tank), stowage boxes (IFV) ───
    if (mbt) {
      const bz = back * 0.62;
      put(box(2.0, roofY - 0.02, 0.05), M.steel, tr(-0.15, roofY / 2, bz));
      put(box(0.9, roofY - 0.12, 0.03), M.wall, tr(0.35, roofY / 2, bz - 0.04));
      put(box(0.05, 0.05, 0.05), M.metal, tr(0.0, roofY / 2, bz - 0.06));
      for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) {
        const x = -1.05 + i * 0.16, y = 0.14 + j * 0.2;
        put(cylZ(0.06, 0.06, 0.02, 16), M.brass, tr(x, y, bz - 0.03));
        put(cylZ(0.014, 0.014, 0.024, 8), M.metal, tr(x, y, bz - 0.032));
      }
      put(box(0.2, 0.04, 0.12), M.red, tr(-0.15, roofY - 0.1, bz - 0.06));
    } else {
      for (let i = 0; i < 3; i++) put(box(0.36, 0.22, 0.3), M.olive, tr(0.4 - i * 0.4, -0.2, 0.85));
    }
    kit.glow(box(0.12, 0.012, 0.06), 0xd8e4ff, tr(-0.4, roofY - 0.012, -0.2), 1.2);
    kit.glow(box(0.12, 0.012, 0.06), 0xff4030, tr(0.2, roofY - 0.012, 0.5), 0.9);
  }

  /** The air-defence trucks: an operator's cabin with windows, a radar console and the fire controls. */
  private fireControlCab(): void {
    const { c } = this, kit = this.kit, M = kit.M, put = kit.put.bind(kit), strut = kit.strut.bind(kit);
    const E = c.eye, sam = c.cls === 'sam', rocket = !!c.hull, artillery = c.cls === 'mlrs';
    const ox = c.outline.reduce((m, p) => m + p[0], 0) / c.outline.length, oz = c.outline.reduce((m, p) => m + p[1], 0) / c.outline.length;
    const ins = c.outline.map(([x, z]): [number, number] => [ox + (x - ox) * 0.95, oz + (z - oz) * 0.95]);
    const yF = c.floorY, yR = c.th;
    const zf = ins.reduce((m, p) => Math.min(m, p[1]), 0);
    const xs = ins.reduce((m, p) => Math.max(m, p[0]), 0);
    const I = new THREE.Matrix4();

    // Walls with windows forward and along the sides; a roof with a skylight for looking up at aircraft.
    const wy0 = E.y - (sam ? 0.3 : 0.32), wy1 = yR - 0.04;
    const xc = (ins.reduce((m, p) => Math.min(m, p[0]), 0) + ins.reduce((m, p) => Math.max(m, p[0]), 0)) / 2;
    for (let i = 0; i < ins.length; i++) {
      const a = ins[i], b = ins[(i + 1) % ins.length];
      const isFront = Math.abs(a[1] - zf) < 0.01 && Math.abs(b[1] - zf) < 0.01;
      const fore = (a[1] + b[1]) / 2 < E.z - 0.2;
      const isSide = Math.abs(a[0] - b[0]) < 0.01;
      let win: [number, number, number, number] | undefined;
      if (isFront) win = [0.08, 0.92, wy0, wy1];
      else if (fore) win = [0.12, 0.88, wy0, wy1];
      else if (isSide) {
        const zlo = Math.min(a[1], b[1]) + 0.08, zhi = Math.min(Math.max(a[1], b[1]) - 0.08, E.z + 0.3);
        if (zhi > zlo + 0.2) {
          const ua = (zlo - a[1]) / (b[1] - a[1]), ub = (zhi - a[1]) / (b[1] - a[1]);
          win = [Math.min(ua, ub), Math.max(ua, ub), wy0 + 0.03, wy1 - 0.02];
        }
      }
      wallPieces(kit, a, b, yF, yR, M.wall, win);
    }
    // A skylight for the air-defence crews, who look up at aircraft; the rocket truck's cab has a plain roof.
    const sk: [number, number, number, number] = [xc - xs * 0.76, zf + 0.09, xc + xs * 0.76, E.z + 0.45];
    put(planShape(ins, yR, false, [], rocket ? [] : [sk]), M.wall, I);
    put(planShape(ins, yF, true), M.floor, I);
    if (!rocket) {
      kit.mesh(new THREE.PlaneGeometry(sk[2] - sk[0], sk[3] - sk[1]).rotateX(Math.PI / 2), M.glass, tr((sk[0] + sk[2]) / 2, yR, (sk[1] + sk[3]) / 2), 11);
      for (const x of [sk[0], sk[2]]) strut(V(x, yR - 0.02, sk[1]), V(x, yR - 0.02, sk[3]), 0.02, M.frame);
      for (const z of [sk[1], sk[3]]) strut(V(sk[0], yR - 0.02, z), V(sk[2], yR - 0.02, z), 0.02, M.frame);
    } else {
      // Headliner ribs, a grab handle and a dome light.
      for (let k = 0; k < 3; k++) put(box(xs * 1.8, 0.03, 0.04), M.trim, tr(xc, yR - 0.02, zf + 0.4 + k * 0.45));
      strut(V(xc + xs * 0.8, yR - 0.08, E.z - 0.2), V(xc + xs * 0.8, yR - 0.08, E.z + 0.2), 0.012, M.metal);
    }
    // Sun visor folded up over the front window, and the window wiper.
    put(box(0.5, 0.012, 0.16), M.knob, tr(-0.25, wy1 - 0.03, zf + 0.12, 0.3));
    strut(V(0.1, wy0 + 0.02, zf + 0.02), V(-0.35, wy0 + 0.1, zf + 0.02), 0.007, M.rubber, kit.group, 6);

    // ─── Console under the windows: radar scope, status, arming panel ─────────
    const dz0 = zf + 0.04, dz1 = E.z - 0.42, dy0 = wy0 - 0.04, dy1 = E.y - 0.48;
    const dLen = Math.hypot(dz1 - dz0, dy1 - dy0), dA = Math.atan2(dy0 - dy1, dz1 - dz0);
    put(box(xs * 1.9, 0.04, dLen), M.panel, tr(0, (dy0 + dy1) / 2 - 0.02, (dz0 + dz1) / 2, dA));
    put(box(xs * 1.9, 0.12, 0.04), M.panel, tr(0, dy1 - 0.08, dz1 + 0.02));
    put(box(xs * 1.9, dy0 - yF, 0.04), M.panel, tr(0, (dy0 + yF) / 2, dz0));
    const deskY = (z: number) => dy0 + ((dy1 - dy0) * (z - dz0)) / (dz1 - dz0);
    const deskAt = (x: number, u: number) => pose(x, deskY(dz0 + (dz1 - dz0) * u) + 0.002, dz0 + (dz1 - dz0) * u, Math.PI / 2 - dA);
    // The scope and its two side displays stand on the desk, below the window line.
    const sz = dz0 + (dz1 - dz0) * 0.45;
    const sw = sam ? 0.19 : 0.2, sh = sw;
    const sy = deskY(sz) + sh / 2 + 0.03;
    // The rocket truck's centre display is its fire-mission map; the air-defence trucks' is the radar.
    const sx0 = rocket ? E.x : 0;
    kit.screen(rocket ? mapPage : radarPage(sam ? 8 : 4, sam), sw, sh, pose(sx0, sy, sz, 0.5), { keys: true, bezel: 0.022 });
    put(box(sw + 0.08, 0.02, 0.12), M.knob, pose(sx0, sy + sh / 2 + 0.03, sz - 0.02, -0.1));
    const side = sam ? 0.13 : 0.14;
    for (const sx of [-1, 1]) {
      const x = sx0 + sx * (sw / 2 + side / 2 + 0.07);
      if (rocket && sx < 0) continue;
      kit.screen(sx > 0 && (sam || artillery) ? cellsPage : crewStatus, side, side, pose(x, deskY(sz) + side / 2 + 0.03, sz + 0.02, 0.5, -sx * 0.35), { keys: true, bezel: 0.018 });
    }
    kit.face('engine', 0.2, 0.18, deskAt(-0.26, 0.85));
    kit.face('keys', 0.18, 0.09, deskAt(0.26, 0.86));
    kit.face('gannun', 0.32, 0.04, deskAt(0, 0.92));
    kit.lamp(0.03, 0.02, deskAt(0.1, 0.78).multiply(tr(0, 0, 0.006)), 0xff2a14, (f) => !!f.veh.lock);
    kit.lamp(0.03, 0.02, deskAt(-0.1, 0.78).multiply(tr(0, 0, 0.006)), 0xffa600, (f) => (f.veh.locking ?? 0) > 0 && !f.veh.lock);
    kit.lamp(0.03, 0.02, deskAt(0, 0.78).multiply(tr(0, 0, 0.006)), 0x40ff60, (f) => f.engine === 'running');

    // ─── Operator: seat, hand controller with triggers, foot rest ─────────────
    this.seat(E.x, E.y - 0.66, E.z + 0.12, E.y - 0.66 - yF - 0.07);
    put(box(0.12, E.y - 0.7 - yF, 0.14), M.steel, tr(E.x + 0.3, (E.y - 0.7 + yF) / 2, E.z - 0.12));
    this.grip(E.x + 0.3, E.y - 0.66, E.z - 0.14);
    put(box(0.36, 0.03, 0.2), M.steel, tr(E.x, yF + 0.12, dz1 - 0.12, -0.4));
    if (rocket) {
      // The driver beside: seat, steering wheel on its column, the instrument binnacle, pedals.
      const dx = 2 * xc - E.x;
      this.seat(dx, E.y - 0.66, E.z + 0.12, E.y - 0.66 - yF - 0.07);
      strut(V(dx, dy0 - 0.05, dz0 + 0.25), V(dx, E.y - 0.36, E.z - 0.42), 0.03, M.knob);
      put(new THREE.TorusGeometry(0.2, 0.018, 8, 28), M.rubber, pose(dx, E.y - 0.33, E.z - 0.43, 0.9));
      put(box(0.04, 0.38, 0.02), M.knob, pose(dx, E.y - 0.33, E.z - 0.425, 0.9));
      kit.dial('asi', 0.04, pose(dx - 0.08, dy0 + 0.06, dz0 + 0.14, 0.55));
      kit.dial('nr', 0.04, pose(dx + 0.08, dy0 + 0.06, dz0 + 0.14, 0.55));
      kit.dial('fuel', 0.03, pose(dx + 0.2, dy0 + 0.05, dz0 + 0.15, 0.55));
      for (const o of [-0.1, 0.06, 0.16]) put(box(0.07, 0.11, 0.02), M.knob, pose(dx + o, yF + 0.12, dz1 - 0.05, 0.9));
      put(box(0.06, 0.3, 0.06), M.knob, tr(xc, yF + 0.15, E.z - 0.05));
      put(cylY(0.03, 0.03, 0.06, 10), M.rubber, tr(xc, yF + 0.33, E.z - 0.05));
    }

    // ─── Walls: ammunition feed (gun truck) or equipment racks (SAM, rocket truck) ─────────
    for (const sx of [-1, 1]) {
      const x = sx * (xs - 0.18);
      if (!sam && !rocket) {
        put(box(0.3, 0.5, 0.7), M.olive, tr(x, yF + 0.26, E.z + 0.5));
        put(box(0.31, 0.02, 0.71), M.steel, tr(x, yF + 0.52, E.z + 0.5));
        strut(V(x, yF + 0.53, E.z + 0.25), V(sx * (xs - 0.03), E.y - 0.12, E.z - 0.05), 0.05, M.knob, kit.group, 8);
        for (let k = 0; k < 6; k++) put(box(0.08, 0.02, 0.03), M.brass, tr(x, yF + 0.54, E.z + 0.25 + k * 0.08));
      } else {
        const rh = yR - yF - 0.35, rz = E.z + (rocket ? 0.6 : 0.25);
        put(box(0.24, rh, 0.4), M.panel, tr(x, yF + rh / 2 + 0.02, rz));
        kit.face('breakers', 0.36, 0.36, pose(x - sx * 0.121, yF + rh * 0.62, rz, 0, -sx * Math.PI / 2));
        for (let k = 0; k < 5; k++) {
          kit.lamp(0.012, 0.012, pose(x - sx * 0.122, yF + 0.2, rz - 0.12 + k * 0.06, 0, -sx * Math.PI / 2), k % 2 ? 0x40ff60 : 0xffa600,
            (f) => f.engine === 'running' && (Math.floor(f.tel.time * (1 + k * 0.7)) + k) % 3 !== 0);
        }
      }
    }
    put(cylY(0.06, 0.06, 0.38, 14), M.red, tr(-xs + 0.12, yF + 0.22, E.z + 0.55));
    kit.glow(box(0.14, 0.012, 0.06), 0xd8e4ff, tr(0, yR - 0.012, E.z + 0.6), 1.2);
    // The search radar's mast, seen through the skylight (the turret outside is not drawn from in here).
    if (!rocket) put(sam ? cylY(0.06, 0.08, 0.8, 12) : cylY(0.08, 0.1, 0.8, 12), M.steel, tr(0, 1.4, sam ? 0.6 : 0.75));
  }

  /** The Humvee: a gunner standing in the roof ring behind the shield and the .50 cal. */
  private ringMount(): void {
    const kit = this.kit, M = kit.M, put = kit.put.bind(kit), strut = kit.strut.bind(kit);
    const B = this.breech;
    // Shield, inside face: braces, bolts, the window's frame.
    for (const sx of [-1, 1]) {
      strut(V(sx * 0.42, 0.05, -0.1), V(sx * 0.42, 0.5, -0.44), 0.02, M.steel);
      strut(V(sx * 0.42, 0.05, -0.1), V(sx * 0.45, 0.1, -0.44), 0.02, M.steel);
      for (let k = 0; k < 4; k++) put(cylZ(0.014, 0.014, 0.02, 6), M.steel, tr(sx * (0.2 + k * 0.08), 0.2, -0.445));
    }
    for (const y of [0.505, 0.735]) put(box(0.38, 0.03, 0.04), M.frame, tr(0, y, -0.44));
    for (const sx of [-1, 1]) put(box(0.03, 0.26, 0.04), M.frame, tr(sx * 0.175, 0.62, -0.44));
    put(box(0.36, 0.035, 0.05), M.rubber, tr(0, 0.49, -0.42));
    // Ring: rollers, traverse lock handle, the hatch lid stowed open behind.
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2;
      put(cylY(0.03, 0.03, 0.05, 10), M.steel, tr(Math.sin(a) * 0.5, -0.02, -Math.cos(a) * 0.5));
    }
    strut(V(0.42, 0.06, 0.28), V(0.55, 0.22, 0.4), 0.014, M.metal);
    put(cylY(0.022, 0.022, 0.07, 10), M.rubber, tr(0.56, 0.25, 0.41));
    put(box(0.7, 0.04, 0.7), M.olive, tr(0, 0.05, 0.95, -0.35));
    // .50 cal: spade grips and butterfly trigger, charging handle, rear sight, feed cover, the belt.
    for (const sx of [-1, 1]) {
      put(cylY(0.016, 0.016, 0.11, 10), M.rubber, tr(sx * 0.055, 0.0, 0.47, -0.25), B);
      put(box(0.03, 0.02, 0.06), M.steel, tr(sx * 0.055, 0.06, 0.43), B);
    }
    put(box(0.07, 0.02, 0.015), M.metal, tr(0, 0.01, 0.455, 0.3), B);
    put(box(0.13, 0.04, 0.04), M.steel, tr(0, -0.05, 0.43), B);
    put(box(0.02, 0.03, 0.12), M.steel, tr(0.085, 0.01, 0.2), B);
    put(cylX(0.016, 0.016, 0.06, 8), M.knob, tr(0.12, 0.01, 0.26), B);
    put(box(0.04, 0.05, 0.008), M.steel, tr(0, 0.105, 0.32), B);
    put(box(0.004, 0.02, 0.006), M.cream, tr(0, 0.14, 0.32), B);
    put(box(0.13, 0.01, 0.5), M.steel, tr(0, 0.08, 0.08), B);
    for (let k = 0; k < 5; k++) put(box(0.135, 0.006, 0.01), M.knob, tr(0, 0.087, -0.12 + k * 0.1), B);
    put(box(0.16, 0.012, 0.3), M.steel, tr(-0.16, 0.055, 0.15), B);
    for (let k = 0; k < 6; k++) {
      const u = k / 5;
      put(box(0.03, 0.02, 0.05), M.brass, tr(-0.16 + u * 0.09, 0.06 + Math.sin(u * Math.PI) * 0.03, 0.12 - u * 0.04, 0, 0, -0.4 + u * 0.8), B);
    }
    // The gunner's tablet on a bracket at the left of the shield: the map. A radio on the right.
    strut(V(-0.42, 0.15, -0.3), V(-0.38, 0.42, -0.2), 0.012, M.steel);
    kit.screen(mapPage, 0.16, 0.12, pose(-0.36, 0.48, -0.16, 0.35, 0.55), { bezel: 0.016 });
    kit.face('sincgars', 0.16, 0.08, pose(0.38, 0.32, -0.2, 0.3, -0.55));
  }

  /** Turn with the turret, elevate the breech, move the handles as the turret slews, refresh the displays. */
  update(f: CockpitFrame): void {
    const v = f.veh ?? {}, yaw = this.c.hull ? 0 : v.turretYaw ?? 0;
    if (!this.c.hull) {
      this.group.position.set(0, this.ring.y, this.ring.z);
      this.group.rotation.y = -yaw;
    }
    this.breech.rotation.x = v.gunPitch ?? 0;
    const rate = f.dt > 0 ? Math.atan2(Math.sin(yaw - this.lastYaw), Math.cos(yaw - this.lastYaw)) / f.dt : 0;
    this.lastYaw = yaw;
    this.slew += (clamp(rate * 0.25, -0.3, 0.3) - this.slew) * Math.min(1, f.dt * 8);
    for (const h of this.handles) h.rotation.y = -this.slew;
    this.kit.update(f);
  }

  dispose(): void {
    this.kit.dispose();
  }
}

// ─── Gunship flight deck ─────────────────────────────────────────────────────

/** The battery: each gun's rounds as a bar, the selected one boxed; whether it bears, the flight time and range. */
const gunsPage: Draw = (g, f) => {
  const v = f.veh, guns = v.guns ?? [], sel = v.gunSel ?? 0;
  frame(g, 'FCS  BATTERY');
  guns.forEach((q, i) => {
    const y = 52 + i * 34, on = i === sel;
    if (on) {
      g.strokeStyle = CYAN;
      g.lineWidth = 2;
      g.strokeRect(8, y - 15, 240, 30);
    }
    bar(g, 14, y, 228, q.short, q.max > 0 ? q.rounds / q.max : 0, String(q.rounds), q.rounds === 0 ? RED : q.rounds < q.max * 0.2 ? AMBER : GREEN, 46, 56);
  });
  g.font = `bold 15px ${FONT}`;
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  const bears = !!v.bears;
  g.fillStyle = bears ? GREEN : AMBER;
  g.fillText(bears ? 'IN ARC' : 'NO ARC', 14, 206);
  g.fillStyle = WHITE;
  g.textAlign = 'right';
  g.fillText(`TOF ${(v.tof ?? 0).toFixed(1)}s`, 242, 206);
  g.textAlign = 'left';
  g.fillText(`SLR ${((v.range ?? 0) / 1000).toFixed(2)} km`, 14, 232);
  g.textAlign = 'right';
  g.fillStyle = CYAN;
  g.fillText((guns[sel]?.short ?? '').toUpperCase(), 242, 232);
};

/** The orbit from above: the circle round the locked point, the aircraft on it, the status. */
const orbitPage: Draw = (g, f) => {
  const v = f.veh, t = f.tel;
  frame(g, v.orbit === 'orbit' ? 'ORBIT  PYLON' : v.orbit === 'inbound' ? 'ORBIT  JOIN' : 'ORBIT  OFF', v.orbit && v.orbit !== 'off' ? GREEN : DIM);
  const cx = 128, cy = 136, R = v.orbitR ?? 1500;
  // Scale so the circle fills most of the page, and a far-off aircraft is pinned to the edge.
  const k = 78 / R;
  g.strokeStyle = DIM;
  g.lineWidth = 1.5;
  g.setLineDash([6, 6]);
  g.beginPath();
  g.arc(cx, cy, 78, 0, Math.PI * 2);
  g.stroke();
  g.setLineDash([]);
  if (!v.orbit || v.orbit === 'off') {
    g.fillStyle = WHITE;
    g.font = `bold 14px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('LOCK AN AREA', cx, cy - 8);
    g.fillStyle = DIM;
    g.fillText('TO FLY THE ORBIT', cx, cy + 12);
    return;
  }
  g.strokeStyle = GREEN;
  g.lineWidth = 2.5;
  g.beginPath();
  g.arc(cx, cy, 78, 0, Math.PI * 2);
  g.stroke();
  // The locked point: a cross in a box.
  g.strokeStyle = AMBER;
  g.strokeRect(cx - 6, cy - 6, 12, 12);
  g.beginPath();
  g.moveTo(cx - 12, cy); g.lineTo(cx + 12, cy); g.moveTo(cx, cy - 12); g.lineTo(cx, cy + 12);
  g.stroke();
  // The aircraft (north up), clamped inside the page.
  let ax = (v.orbitDx ?? 0) * k, az = (v.orbitDz ?? 0) * k;
  const r = Math.hypot(ax, az);
  if (r > 104) { ax *= 104 / r; az *= 104 / r; }
  g.save();
  g.translate(cx + ax, cy + az);
  g.rotate(t.heading);
  g.fillStyle = WHITE;
  g.beginPath();
  g.moveTo(0, -10); g.lineTo(7, 8); g.lineTo(0, 4); g.lineTo(-7, 8); g.closePath();
  g.fill();
  // The guns' line out of the left side.
  g.strokeStyle = CYAN;
  g.lineWidth = 1.5;
  g.setLineDash([4, 4]);
  g.beginPath();
  g.moveTo(-6, 0); g.lineTo(-40, 0);
  g.stroke();
  g.setLineDash([]);
  g.restore();
  g.font = `bold 13px ${FONT}`;
  g.fillStyle = WHITE;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillText(`R ${(R / 1000).toFixed(1)}`, 12, 236);
  g.textAlign = 'right';
  g.fillText(`SLR ${((v.range ?? 0) / 1000).toFixed(1)}`, 244, 236);
};

/** Countermeasures: flares and chaff left, the warning system's state and its salvos. */
const defPage: Draw = (g, f) => {
  const v = f.veh;
  frame(g, 'DEF  AAR-47');
  bar(g, 14, 58, 228, 'FLR', (v.flares ?? 0) / Math.max(1, v.flaresMax ?? 1), String(v.flares ?? 0), (v.flares ?? 0) < 60 ? AMBER : GREEN, 46, 56);
  bar(g, 14, 88, 228, 'CHF', (v.chaff ?? 0) / Math.max(1, v.chaffMax ?? 1), String(v.chaff ?? 0), (v.chaff ?? 0) < 30 ? AMBER : GREEN, 46, 56);
  g.font = `bold 15px ${FONT}`;
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.fillStyle = GREEN;
  g.fillText('MWS  AUTO', 14, 124);
  g.textAlign = 'right';
  g.fillStyle = WHITE;
  g.fillText(`SALVO ${v.autoSalvos ?? 0}`, 242, 124);
  const blink = Math.floor(f.tel.time * 4) % 2 === 0;
  g.textAlign = 'center';
  g.font = `bold 30px ${FONT}`;
  if (v.threat) {
    g.fillStyle = blink ? RED : AMBER;
    g.fillText('MISSILE', 128, 184);
    g.font = `bold 14px ${FONT}`;
    g.fillText('FLARES  FLARES', 128, 220);
  } else {
    g.fillStyle = DIM;
    g.fillText('CLEAR', 128, 184);
  }
};

/** Four engines: torque, turbine temperature and propeller speed for each. */
const turbopropPage: Draw = (g, f) => {
  const t = f.tel, v = f.veh;
  frame(g, 'ENG  T56');
  const run = f.engine === 'running';
  const pw = run ? v.power ?? 0 : 0, rpm = run ? v.props ?? 0 : 0;
  const rows: [string, (i: number) => number, (x: number) => string][] = [
    ['TQ', (i) => pw * (0.97 + 0.03 * Math.sin(i * 1.7 + t.time * 0.4)), (x) => `${Math.round(x * 100)}`],
    ['TIT', (i) => (run ? 0.45 + pw * 0.48 + 0.01 * i : 0), (x) => `${Math.round(x * 1080)}`],
    ['RPM', () => rpm, (x) => `${Math.round(x * 100)}`],
  ];
  g.font = `bold 13px ${FONT}`;
  g.textBaseline = 'middle';
  rows.forEach(([label, val, text], r) => {
    const y0 = 50 + r * 64;
    g.fillStyle = WHITE;
    g.textAlign = 'left';
    g.fillText(label, 10, y0 + 22);
    for (let i = 0; i < 4; i++) {
      const x = 56 + i * 50, x1 = val(i);
      g.strokeStyle = '#4a5a60';
      g.lineWidth = 1.5;
      g.strokeRect(x, y0, 40, 44);
      g.fillStyle = label === 'TIT' && x1 > 0.93 ? AMBER : GREEN;
      g.fillRect(x + 2, y0 + 42 - 40 * clamp(x1, 0, 1), 36, 40 * clamp(x1, 0, 1));
      g.fillStyle = WHITE;
      g.textAlign = 'center';
      g.fillText(text(x1), x + 20, y0 + 54);
    }
  });
  g.textAlign = 'left';
  g.fillStyle = t.fuelFraction < 0.15 ? AMBER : GREEN;
  g.fillText(`FUEL ${Math.round(t.fuel)} kg`, 12, 244);
};

/** The fire-control officer's repeater of the sensor: its field, the crosshair, the gun and range. */
const sensorRepeat: Draw = (g, f) => {
  const v = f.veh, t = f.tel;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#121414';
  g.fillRect(0, 0, 256, 256);
  // A ground scene in white-hot: soft blobs that drift as the aircraft circles.
  const a = t.heading;
  for (let i = 0; i < 14; i++) {
    const r = 40 + ((i * 53) % 90), s = a + i * 0.45;
    const x = 128 + Math.cos(s) * r * 0.9, y = 128 + Math.sin(s) * r * 0.55;
    const hot = i % 5 === 0;
    g.fillStyle = hot ? 'rgba(250,250,250,0.9)' : 'rgba(150,155,150,0.35)';
    g.fillRect(x, y, hot ? 7 : 14 + (i % 3) * 6, hot ? 5 : 8);
  }
  g.strokeStyle = '#f2f2f2';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(20, 128); g.lineTo(110, 128); g.moveTo(146, 128); g.lineTo(236, 128);
  g.moveTo(128, 20); g.lineTo(128, 110); g.moveTo(128, 146); g.lineTo(128, 236);
  g.stroke();
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    g.beginPath();
    g.moveTo(128 + sx * 30, 128 + sy * 18); g.lineTo(128 + sx * 30, 128 + sy * 30); g.lineTo(128 + sx * 18, 128 + sy * 30);
    g.stroke();
  }
  g.fillStyle = '#f2f2f2';
  g.font = `bold 13px ${FONT}`;
  g.textAlign = 'left';
  g.textBaseline = 'top';
  g.fillText('IR  WHT', 10, 10);
  g.textAlign = 'right';
  const q = v.guns?.[v.gunSel ?? 0];
  g.fillText(q ? `${q.short}  ${q.rounds}` : '', 246, 10);
  g.textBaseline = 'bottom';
  g.textAlign = 'left';
  g.fillText(`SLR ${((v.range ?? 0) / 1000).toFixed(2)}`, 10, 246);
  g.textAlign = 'right';
  g.fillText(v.orbit === 'orbit' ? 'TRK  LOCK' : v.orbit === 'inbound' ? 'TRK  JOIN' : 'TRK  SLAVE', 246, 246);
};

/**
 * The pilot's side-firing sight at the left window: the gun pipper on the sight line (body
 * angles from the eye), the orbit cue, the gun selected, rounds and slant range. The pilot
 * flies the pylon turn to keep the pipper on the target.
 */
function sidePage(elC: number, ppr: number): Draw {
  return (g, f) => {
    const v = f.veh, S = 512, cx = 256, cy = 256;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, S, S);
    g.strokeStyle = g.fillStyle = GREEN;
    g.shadowColor = 'rgba(80,255,140,0.8)';
    g.shadowBlur = 6;
    g.lineWidth = 3;
    g.lineCap = 'round';
    // Fixed reference: the sight's boresight cross and a depression scale down the left.
    g.beginPath();
    g.moveTo(cx - 40, cy); g.lineTo(cx - 14, cy); g.moveTo(cx + 14, cy); g.lineTo(cx + 40, cy);
    g.moveTo(cx, cy - 40); g.lineTo(cx, cy - 14); g.moveTo(cx, cy + 14); g.lineTo(cx, cy + 40);
    g.stroke();
    g.font = `bold 18px ${FONT}`;
    g.textBaseline = 'middle';
    g.textAlign = 'right';
    for (let d = -40; d <= 10; d += 10) {
      const y = cy - (d / D - elC) * ppr;
      if (y < 40 || y > S - 40) continue;
      g.beginPath();
      g.moveTo(52, y); g.lineTo(72, y);
      g.stroke();
      g.fillText(String(-d), 46, y);
    }
    // The pipper: where the sight line meets the ground, as the pilot sees it.
    const az = v.sightAz ?? 0, el = v.sightEl ?? 0;
    if (v.range && v.range > 0) {
      const px = cx + Math.tan(az) * ppr, py = cy - Math.tan(el - elC) * ppr;
      const inside = px > 30 && px < S - 30 && py > 30 && py < S - 30;
      if (inside) {
        g.lineWidth = 3.5;
        g.beginPath();
        g.arc(px, py, 22, 0, Math.PI * 2);
        g.stroke();
        g.beginPath();
        g.arc(px, py, 3, 0, Math.PI * 2);
        g.fill();
        // Range bar round the pipper: the arc unwinds as the slant range shortens to 1 km.
        const frac = clamp((v.range - 1000) / 4000, 0, 1);
        g.lineWidth = 5;
        g.beginPath();
        g.arc(px, py, 30, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
        g.stroke();
      } else {
        // Off the glass: an arrow at the edge toward it.
        const a = Math.atan2(py - cy, px - cx);
        const ex = cx + Math.cos(a) * 200, ey = cy + Math.sin(a) * 200;
        g.save();
        g.translate(ex, ey);
        g.rotate(a);
        g.beginPath();
        g.moveTo(16, 0); g.lineTo(-10, -12); g.lineTo(-10, 12); g.closePath();
        g.fill();
        g.restore();
      }
    }
    // Text: gun and rounds, orbit status, slant range; warnings.
    const q = v.guns?.[v.gunSel ?? 0];
    g.font = `bold 22px ${FONT}`;
    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillText(q ? `${q.short} mm  ${q.rounds}` : '', 90, 30);
    g.textAlign = 'right';
    g.fillText(v.orbit === 'orbit' ? 'ORBIT' : v.orbit === 'inbound' ? 'JOIN' : 'MAN', S - 30, 30);
    g.textBaseline = 'bottom';
    g.textAlign = 'left';
    g.fillText(`SLR ${((v.range ?? 0) / 1000).toFixed(2)}`, 90, S - 30);
    g.textAlign = 'right';
    const blink = Math.floor(f.tel.time * 3) % 2 === 0;
    if (v.threat && blink) g.fillText('MISSILE', S - 30, S - 30);
    else g.fillText(v.bears ? 'IN ARC' : 'NO ARC', S - 30, S - 30);
    g.shadowBlur = 0;
  };
}

/**
 * The AC-130's flight deck, in body axes. Pilot left and co-pilot right under six windscreen
 * panes, the eyebrow windows over them, side windows (the pilot's reaching low for the side
 * sight) and the chin windows by the rudder pedals. A wide glareshield over a panel of six
 * displays and the standby dials; yokes that move with the controls; a centre pedestal with the
 * four power levers, condition levers and trim wheels; an overhead of engine, fuel and electrical
 * panels with the four fire handles. Behind: the flight engineer's seat, the fire-control
 * officer's station on the left with the sensor repeater and the orbit, and the crew rest on
 * the right, closed by the bulkhead to the gun deck.
 */
export class GunshipDeck {
  readonly group: THREE.Group;
  private kit: Kit;
  private yokes: { col: THREE.Group; wheel: THREE.Group }[] = [];
  private levers: THREE.Group[] = [];
  private pedals: THREE.Group[] = [];
  private sp = 0;
  private sr = 0;
  private thr = 0;
  private yaw = 0;

  constructor(eye: THREE.Vector3) {
    const kit = (this.kit = new Kit(4, { panel: 0x3a3f44, trim: 0x4b5157, wall: 0x6d7276, frame: 0x34383c, floor: 0x26292b, seat: 0x3e4134, cushion: 0x31342b, strap: 0x6c674b }, 0.1, { floor: -0.45, sill: 0.5, panel: V(0, 0.2, -11.0), half: 1.4, eye: eye.clone() }));
    this.group = kit.group;
    const M = kit.M, put = kit.put.bind(kit), strut = kit.strut.bind(kit);
    const floor = -0.45, roof = 1.4, W = 1.82, zAft = -7.2, zFoot = -11.6;
    const wsB = V(0, 0.5, -11.7), wsT = V(0, 1.25, -11.2), brT = V(0, roof, -10.75);

    // ─── Shell: floor, roof, side walls with their windows, the aft bulkhead and its doorway ──
    put(box(W * 2, 0.04, zAft - zFoot), M.floor, tr(0, floor - 0.02, (zAft + zFoot) / 2));
    for (let z = -11.2; z < zAft; z += 0.5) put(box(W * 2 - 0.1, 0.006, 0.03), M.steel, tr(0, floor + 0.003, z));
    put(box(W * 2, 0.04, zAft - brT.z), M.wall, tr(0, roof + 0.02, (zAft + brT.z) / 2));
    for (const sx of [-1, 1]) {
      const x = sx * W;
      wallPieces(kit, [x, -11.15], [x, -9.62], floor, roof, M.wall, [0.03, 0.95, sx < 0 ? 0.1 : 0.42, 1.1]);
      wallPieces(kit, [x, -9.62], [x, zAft], floor, roof, M.wall, [0.07, 0.43, 0.42, 1.1]);
      // Ribs and stringers on the walls and ceiling.
      for (const z of [-9.62, -8.4, -7.6]) {
        put(box(0.06, roof - floor, 0.05), M.trim, tr(x - sx * 0.04, (roof + floor) / 2, z));
        put(box(W * 2, 0.05, 0.05), M.trim, tr(0, roof - 0.03, z));
      }
      put(box(0.04, 0.04, zAft + 11.15), M.trim, tr(x - sx * 0.04, 1.25, (zAft - 11.15) / 2));
      // Sun visor over each pilot's windscreen.
      put(box(0.5, 0.012, 0.22), M.shield, tr(sx * 0.62, 1.2, -11.0, 0.35));
    }
    // Bulkhead either side of the doorway and over it; the gun deck dark beyond.
    const dw = 0.36, dh = floor + 1.62;
    for (const sx of [-1, 1]) put(box(W - dw, roof - floor, 0.05), M.wall, tr(sx * (W + dw) / 2, (roof + floor) / 2, zAft));
    put(box(dw * 2, roof - dh, 0.05), M.wall, tr(0, (roof + dh) / 2, zAft));
    put(box(1.4, roof - floor, 0.02), M.shield, tr(0, (roof + floor) / 2, zAft + 0.9));
    for (const sx of [-1, 1]) put(box(0.02, roof - floor, 0.9), M.shield, tr(sx * 0.7, (roof + floor) / 2, zAft + 0.45));
    put(box(0.8, 0.05, 0.06), M.frame, tr(0, floor + 1.64, zAft - 0.05));
    for (const sx of [-1, 1]) put(box(0.05, 1.64, 0.06), M.frame, tr(sx * 0.38, floor + 0.82, zAft - 0.05));

    // ─── Windscreen: six panes, posts, the eyebrow windows, the chin windows ─
    const slope = wsT.clone().sub(wsB), sl = slope.length(), up = slope.clone().normalize();
    const edges = [-W, -1.15, -0.55, 0, 0.55, 1.15, W];
    for (let i = 0; i < 6; i++) {
      const x0 = edges[i], x1 = edges[i + 1], c = V((x0 + x1) / 2, (wsB.y + wsT.y) / 2, (wsB.z + wsT.z) / 2);
      kit.mesh(new THREE.PlaneGeometry(x1 - x0, sl), M.glass, basis(c, V(1, 0, 0), up), 11);
    }
    for (const x of edges) strut(V(x, wsB.y, wsB.z), V(x, wsT.y, wsT.z), x === 0 ? 0.035 : 0.025, M.frame);
    strut(V(-W, wsT.y, wsT.z), V(W, wsT.y, wsT.z), 0.03, M.frame);
    // Eyebrow band, its four little windows.
    const bs = brT.clone().sub(wsT), bl = bs.length(), bu = bs.clone().normalize();
    const bc = (x: number) => V(x, (wsT.y + brT.y) / 2, (wsT.z + brT.z) / 2);
    for (const [x0, x1] of [[-W, -1.35], [-0.8, -0.9], [-0.3, 0.3], [0.8, 0.9], [1.35, W]] as const) {
      const a = Math.min(x0, x1), b = Math.max(x0, x1);
      put(box(b - a, bl, 0.03), M.wall, basis(bc((a + b) / 2), V(1, 0, 0), bu));
    }
    for (const sx of [-1, 1]) {
      for (const [a, b] of [[0.3, 0.8], [0.9, 1.35]]) {
        const xm = sx * (a + b) / 2;
        kit.mesh(new THREE.PlaneGeometry(b - a, bl * 0.7), M.glass, basis(bc(xm), V(1, 0, 0), bu), 11);
        put(box(b - a, bl * 0.15, 0.03), M.wall, basis(bc(xm).addScaledVector(bu, bl * 0.42), V(1, 0, 0), bu));
        put(box(b - a, bl * 0.15, 0.03), M.wall, basis(bc(xm).addScaledVector(bu, -bl * 0.42), V(1, 0, 0), bu));
      }
    }
    // The nose under the glareshield, its chin windows by the pedals.
    wallPieces(kit, [-W, zFoot], [0, zFoot], floor, wsB.y, M.wall, [0.368, 0.808, -0.35, 0.1]);
    wallPieces(kit, [0, zFoot], [W, zFoot], floor, wsB.y, M.wall, [0.192, 0.632, -0.35, 0.1]);
    for (const sx of [-1, 1]) put(box(0.03, wsB.y - floor, 0.45), M.wall, tr(sx * W, (wsB.y + floor) / 2, -11.37));

    const deck = kit.airplane('ac130');
    for (const side of [-1, 1]) {
      deck.coaming(side * 0.62, 0.501, -11.23, 0.71, 0.255);
      deck.labels([0.95, 0.85, 0.32, 0.22].map(x => side * x), 0.44, -11.0534, 0.07);
    }
    deck.strip(-0.62, 0.441, -11.04, 0.247);
    // ─── Glareshield and the main panel ─────────────────────────────────────
    put(box(W * 2 - 0.06, 0.06, 0.62), M.shield, tr(0, 0.47, -11.4));
    put(cylX(0.022, 0.022, W * 2 - 0.1, 10), M.shield, tr(0, 0.45, -11.08));
    const tilt = 0.12, PH = 0.66, PW = 3.2;
    const PM = basis(V(0, 0.43, -11.08), V(1, 0, 0), V(0, Math.cos(tilt), -Math.sin(tilt)));
    const on = (x: number, y: number, z = 0) => PM.clone().multiply(tr(x, y, z));
    put(box(PW, PH, 0.05), M.panel, on(0, -PH / 2, -0.025));
    for (const side of [-1, 1]) {
      deck.switches(on(side * 1.045, -0.19), 0.141, 0.258);
      deck.plate('type', 0.125, 0.073, on(side * 1.045, -0.37, 0.002));
      deck.plate('vent', 0.115, 0.095, on(side * 0.216, -0.132, 0.002));
    }
    // Displays: pilot's PFD and orbit, the engines in the middle, the map and the co-pilot's PFD; guns and defence below.
    kit.screen(drawPFD, 0.24, 0.24, on(-0.82, -0.19), { keys: true });
    kit.screen(orbitPage, 0.24, 0.24, on(-0.44, -0.19), { keys: true });
    kit.screen(turbopropPage, 0.24, 0.24, on(0, -0.19), { keys: true });
    kit.screen(mapPage, 0.24, 0.24, on(0.44, -0.19), { keys: true });
    kit.screen(drawPFD, 0.24, 0.24, on(0.82, -0.19), { keys: true });
    kit.screen(gunsPage, 0.2, 0.2, on(-0.68, -0.5), { keys: true });
    kit.screen(defPage, 0.2, 0.2, on(0.68, -0.5), { keys: true });
    kit.screen(textPage((f) => [['UHF 243.00', 'VHF 121.50'], [`IFF ${f.veh.orbit === 'orbit' ? 'M4 ON' : 'M3 4000'}`, `HDG ${String(Math.round(mod(f.tel.heading * D, 360))).padStart(3, '0')}`]], 2.2, AMBER), 0.22, 0.1, on(0, -0.44), { bezel: 0.014 });
    kit.face('annun', 0.5, 0.05, on(0, -0.035, 0.002));
    kit.face('autopilot', 0.22, 0.11, on(0, -0.58, 0.002));
    for (const sx of [-1, 1]) {
      kit.dial('asi', 0.042, on(sx * 1.2, -0.12));
      kit.dial('att', 0.05, on(sx * 1.2, -0.27));
      kit.dial('alt', 0.042, on(sx * 1.2, -0.42));
      kit.dial(sx < 0 ? 'vsi' : 'hdg', 0.038, on(sx * 1.42, -0.2));
      kit.dial(sx < 0 ? 'turn' : 'fuel', 0.038, on(sx * 1.42, -0.37));
      kit.dial('tq', 0.036, on(sx * 0.3, -0.5));
    }
    // Panel screws, and the master caution and warning lamps on the glareshield lip for each pilot.
    for (let i = 0; i <= 12; i++) for (const y of [-0.012, -PH + 0.012]) put(cylZ(0.005, 0.005, 0.004, 8), M.metal, on(-PW / 2 + 0.03 + (i * (PW - 0.06)) / 12, y, 0.002));
    for (const sx of [-1, 1]) {
      kit.lamp(0.07, 0.03, tr(sx * 0.95, 0.44, -11.06), 0xffa600, (f) => !!f.tel.warnings || f.tel.fuelFraction < 0.15);
      kit.lamp(0.07, 0.03, tr(sx * 0.85, 0.44, -11.06), 0xff2a14, (f) => (f.engine === 'failed' || f.tel.health < 0.35 || !!f.veh.threat) && Math.floor(f.tel.time * 2.5) % 2 === 0);
      kit.lamp(0.05, 0.03, tr(sx * 0.32, 0.44, -11.06), 0x40ff70, (f) => f.veh.orbit === 'orbit');
      kit.lamp(0.05, 0.03, tr(sx * 0.22, 0.44, -11.06), 0x40d8ff, (f) => !!f.veh.bears);
    }
    // Gear handle on the co-pilot's side of the panel, its three greens and the red in-transit light.
    put(box(0.08, 0.12, 0.02), M.knob, on(1.05, -0.56, 0.01));
    put(cylX(0.03, 0.03, 0.03, 16), M.cream, on(1.05, -0.53, 0.06));
    put(box(0.014, 0.014, 0.05), M.metal, on(1.05, -0.56, 0.035));
    const down = (f: InteriorFeed) => (f.veh.gearPos ?? 0) > 0.98;
    for (let i = 0; i < 3; i++) kit.lamp(0.016, 0.016, on(1.13, -0.51 - i * 0.025, 0.008), 0x40ff60, down);
    kit.lamp(0.02, 0.016, on(1.13, -0.6, 0.008), 0xff2a14, (f) => { const p = f.veh.gearPos ?? 0; return p > 0.02 && p < 0.98; });

    // ─── The pilot's side-firing sight at the left window ───────────────────
    const elC = -15 / D, dist = 0.75;
    const hc = V(eye.x - Math.cos(elC) * dist, eye.y + Math.sin(elC) * dist, eye.z);
    const n = V(Math.cos(elC), -Math.sin(elC), 0);
    const right = V(0, 0, -1), hup = n.clone().cross(right);
    const hs = 0.34;
    put(box(0.16, 0.06, 0.2), M.shield, basis(hc.clone().addScaledVector(hup, -hs / 2 - 0.05).addScaledVector(n, -0.04), right, hup));
    for (const s of [-1, 1]) strut(hc.clone().addScaledVector(hup, -hs / 2 - 0.03).addScaledVector(right, s * 0.07), hc.clone().addScaledVector(hup, -hs / 2 + 0.06).addScaledVector(right, s * 0.07).addScaledVector(n, 0.02), 0.005, M.metal, kit.group, 6);
    strut(hc.clone().addScaledVector(hup, -hs / 2 - 0.06).addScaledVector(n, -0.06), V(-W + 0.03, hc.y - hs / 2 - 0.14, hc.z), 0.012, M.frame);
    kit.mesh(new THREE.PlaneGeometry(0.22, 0.2), M.glass, basis(hc.clone().addScaledVector(hup, -0.04), right, hup), 11);
    kit.hud(sidePage(elC, (dist * 512) / hs), hs, basis(hc, right, hup));

    // ─── Centre pedestal: power levers, condition levers, trim wheels, radios ─
    const pz0 = -11.05, pz1 = -9.7, pTop = 0.22, pAft = 0.05;
    put(box(0.56, pTop - floor, 0.6), M.panel, tr(0, (pTop + floor) / 2, pz0 + 0.3));
    put(box(0.56, pAft - floor, pz1 - pz0 - 0.6), M.panel, tr(0, (pAft + floor) / 2, (pz0 + 0.6 + pz1) / 2));
    put(box(0.5, 0.02, 0.5), M.knob, tr(0, pTop + 0.01, pz0 + 0.3));
    for (let i = 0; i < 4; i++) {
      // Power levers: each in its slot, a big grey knob; the throttle moves them all.
      const x = -0.15 + i * 0.1;
      put(box(0.03, 0.012, 0.36), M.shield, tr(x, pTop + 0.022, pz0 + 0.3));
      const lev = new THREE.Group();
      lev.position.set(x, pTop + 0.02, pz0 + 0.33);
      kit.group.add(lev);
      this.levers.push(lev);
      put(box(0.018, 0.2, 0.024), M.metal, tr(0, 0.1, 0), lev);
      put(box(0.06, 0.05, 0.05), M.key, tr(0, 0.21, -0.01), lev);
      // Condition levers behind, red knobs; fire handles in a row on the pedestal's front.
      put(box(0.016, 0.1, 0.016), M.metal, tr(x + 0.03, pTop + 0.06, pz0 + 0.55, 0.3));
      put(box(0.035, 0.03, 0.03), M.red, tr(x + 0.03, pTop + 0.11, pz0 + 0.535));
    }
    for (const sx of [-1, 1]) {
      // Pitch trim wheels down each side of the pedestal.
      put(cylX(0.11, 0.11, 0.03, 24), M.knob, tr(sx * 0.3, pTop - 0.06, pz0 + 0.35));
      for (let k = 0; k < 12; k++) put(box(0.034, 0.01, 0.014), M.key, tr(sx * 0.3, pTop - 0.06 + Math.cos(k * 0.52) * 0.11, pz0 + 0.35 + Math.sin(k * 0.52) * 0.11));
    }
    // Flap lever and its quadrant, right of the power levers.
    put(box(0.025, 0.012, 0.22), M.shield, tr(0.22, pTop + 0.022, pz0 + 0.3));
    put(box(0.014, 0.1, 0.014), M.metal, tr(0.22, pTop + 0.07, pz0 + 0.38));
    put(box(0.05, 0.022, 0.04), M.cream, tr(0.22, pTop + 0.12, pz0 + 0.38));
    kit.consoleFaces(['radio', 'xpdr', 'autopilot', 'radio'], 0, pAft + 0.0005, 0.42, pz0 + 0.62, pz1);

    // ─── Overhead: engine, fuel and electrical panels; the fire handles ─────
    const OH = (x: number, z: number, y = roof - 0.04) => basis(V(x, y, z), V(1, 0, 0), V(0, 0, 1));
    put(box(1.5, 0.08, 1.6), M.panel, tr(0, roof - 0.04, -10.15));
    const ohFaces: [FaceKind, number, number][] = [['engine', -0.48, -10.75], ['engine', 0.0, -10.75], ['breakers', 0.48, -10.75], ['lights', -0.48, -10.3], ['placard', 0, -10.3], ['radio', 0.48, -10.3], ['breakers', -0.48, -9.75], ['xpdr', 0.0, -9.75], ['breakers', 0.48, -9.75]];
    for (const [k, x, z] of ohFaces) {
      const [, , pw, ph] = FACES[k];
      const w = 0.42, h = (w * ph) / pw;
      kit.face(k, w, Math.min(h, 0.42), OH(x, z, roof - 0.081));
    }
    for (let i = 0; i < 4; i++) {
      // Engine fire T-handles, lit when an engine is out.
      const x = -0.3 + i * 0.2;
      put(box(0.1, 0.03, 0.035), M.red, tr(x, roof - 0.11, -11.0));
      put(box(0.015, 0.03, 0.015), M.metal, tr(x, roof - 0.09, -11.0));
      kit.lamp(0.06, 0.012, tr(x, roof - 0.13, -11.0), 0xff2a14, (f) => f.engine === 'failed' || f.tel.health < 0.25);
    }
    // Standby compass on the windscreen centre post.
    put(box(0.08, 0.06, 0.07), M.knob, tr(0, 1.17, -11.2));
    put(cylX(0.025, 0.025, 0.04, 14), M.cream, tr(0, 1.17, -11.16));

    // ─── Yokes and rudder pedals ────────────────────────────────────────────
    for (const sx of [-1, 1]) {
      const x = sx * 0.62;
      const col = new THREE.Group();
      col.position.set(x, floor + 0.05, -11.0);
      kit.group.add(col);
      put(box(0.09, 0.1, 0.12), M.knob, tr(0, 0, 0), col);
      put(box(0.06, 0.56, 0.06), M.knob, tr(0, 0.3, 0.02, -0.12), col);
      const wheel = new THREE.Group();
      wheel.position.set(0, 0.6, 0.08);
      col.add(wheel);
      put(cylZ(0.035, 0.035, 0.05, 12), M.knob, tr(0, 0, 0), wheel);
      // The ram's-horn wheel: a bar with grips rising at each end, buttons under the thumbs.
      put(box(0.34, 0.035, 0.035), M.knob, tr(0, -0.02, 0.02), wheel);
      for (const s of [-1, 1]) {
        put(box(0.045, 0.14, 0.045), M.rubber, tr(s * 0.17, 0.04, 0.02, 0, 0, -s * 0.2), wheel);
        put(cylY(0.008, 0.008, 0.01, 8), M.red, tr(s * 0.16, 0.115, 0.02), wheel);
        put(box(0.014, 0.01, 0.014), M.key, tr(s * 0.13, 0.0, 0.045), wheel);
      }
      put(box(0.08, 0.05, 0.012), M.cream, tr(0, 0.025, 0.045), wheel);
      this.yokes.push({ col, wheel });
      for (const s of [-1, 1]) {
        const p = new THREE.Group();
        const z0 = -11.42;
        p.position.set(x + s * 0.16, floor + 0.14, z0);
        p.userData = { z0, side: s };
        kit.group.add(p);
        this.pedals.push(p);
        put(box(0.1, 0.19, 0.022), M.knob, tr(0, 0, 0, -0.5), p);
        put(box(0.02, 0.02, 0.2), M.metal, tr(0, -0.08, 0.1), p);
      }
    }

    // ─── Pilot and co-pilot seats ───────────────────────────────────────────
    const seat = (x: number, z: number, yaw: number, sy: number) => {
      const S = (lx: number, ly: number, lz: number, rx = 0) => {
        const c = Math.cos(yaw), s = Math.sin(yaw);
        return tr(x + lx * c + lz * s, ly, z - lx * s + lz * c, rx, yaw, 0);
      };
      put(box(0.32, sy - floor - 0.05, 0.32), M.steel, S(0, (sy + floor) / 2 - 0.03, 0));
      put(box(0.52, 0.09, 0.5), M.seat, S(0, sy, 0));
      put(box(0.47, 0.06, 0.46), M.cushion, S(0, sy + 0.07, -0.01));
      put(box(0.52, 0.78, 0.09), M.seat, S(0, sy + 0.44, 0.27, 0.12));
      put(box(0.46, 0.66, 0.05), M.cushion, S(0, sy + 0.44, 0.215, 0.12));
      put(box(0.3, 0.2, 0.1), M.seat, S(0, sy + 0.92, 0.33, 0.12));
      for (const s of [-1, 1]) {
        put(box(0.06, 0.05, 0.36), M.seat, S(s * 0.29, sy + 0.25, 0.02));
        put(box(0.04, 0.2, 0.04), M.steel, S(s * 0.29, sy + 0.13, 0.17));
        put(box(0.05, 0.6, 0.012), M.strap, S(s * 0.1, sy + 0.45, 0.17, 0.12));
        put(box(0.05, 0.012, 0.3), M.strap, S(s * 0.14, sy + 0.11, -0.05));
      }
      put(cylY(0.04, 0.04, 0.012, 16), M.metal, S(0, sy + 0.12, -0.12));
      // Seat rails on the floor.
      for (const s of [-1, 1]) put(box(0.03, 0.03, 0.7), M.steel, S(s * 0.14, floor + 0.015, 0));
    };
    seat(-0.62, -10.12, 0, -0.03);
    seat(0.62, -10.12, 0, -0.03);
    // Flight engineer's seat, raised, behind and between them.
    seat(0.05, -9.25, 0, 0.1);

    // ─── Fire-control officer's station on the left, aft ───────────────────
    const fx = -W + 0.32, fz = -8.6;
    put(box(0.6, 0.04, 1.2), M.panel, tr(fx, 0.25, fz));
    put(box(0.5, 0.7, 0.05), M.panel, tr(fx, -0.1, fz + 0.58));
    put(box(0.5, 0.7, 0.05), M.panel, tr(fx, -0.1, fz - 0.58));
    // On the left wall, facing into the deck and tilted back by `t`.
    const wallM = (x: number, y: number, z: number, t = 0) => basis(V(x, y, z), V(0, 0, -1), V(Math.sin(t), Math.cos(t), 0));
    kit.screen(sensorRepeat, 0.32, 0.32, wallM(-W + 0.06, 0.66, fz - 0.22, 0.1), { keys: true });
    kit.screen(orbitPage, 0.26, 0.26, wallM(-W + 0.06, 0.62, fz + 0.32, 0.1), { keys: true });
    kit.screen(gunsPage, 0.2, 0.2, wallM(-W + 0.06, 1.04, fz + 0.32, 0.1));
    kit.consoleFaces(['keys', 'sincgars'], fx + 0.05, 0.272, 0.3, fz - 0.55, fz + 0.55);
    // A track-ball and a hand controller on the desk, the officer's stool.
    put(cylY(0.03, 0.035, 0.02, 14), M.knob, tr(fx + 0.15, 0.28, fz + 0.2));
    put(new THREE.SphereGeometry(0.025, 12, 8), M.key, tr(fx + 0.15, 0.3, fz + 0.2));
    put(box(0.07, 0.04, 0.1), M.knob, tr(fx + 0.12, 0.29, fz - 0.3));
    put(box(0.04, 0.1, 0.04), M.rubber, tr(fx + 0.12, 0.35, fz - 0.31, -0.15));
    seat(-0.75, fz, Math.PI / 2, -0.05);

    // ─── Crew rest, oxygen and the safety kit on the right, aft ─────────────
    put(box(0.6, 0.3, 1.4), M.seat, tr(W - 0.32, floor + 0.15, -8.2));
    put(box(0.56, 0.1, 1.36), M.cushion, tr(W - 0.32, floor + 0.35, -8.2));
    // Oxygen bottles strapped to the wall over the bunk.
    for (let i = 0; i < 3; i++) {
      put(cylY(0.09, 0.09, 0.62, 14), M.olive, tr(W - 0.15, 0.75, -7.6 - i * 0.22));
      put(box(0.2, 0.03, 0.2), M.strap, tr(W - 0.15, 0.85, -7.6 - i * 0.22));
    }
    put(cylY(0.07, 0.07, 0.45, 14), M.red, tr(W - 0.12, 0.1, -9.3));
    put(box(0.08, 0.06, 0.06), M.knob, tr(W - 0.12, 0.36, -9.3));
    // Headsets and oxygen masks on hooks by each seat; checklists on the side walls.
    for (const sx of [-1, 1]) {
      put(new THREE.TorusGeometry(0.075, 0.012, 6, 18, Math.PI), M.knob, tr(sx * (W - 0.05), 1.0, -9.8, 0, Math.PI / 2, 0));
      for (const s of [-1, 1]) put(cylX(0.035, 0.035, 0.03, 12), M.knob, tr(sx * (W - 0.05), 0.92, -9.8 + s * 0.075));
      put(box(0.02, 0.09, 0.07), M.olive, tr(sx * (W - 0.03), 0.8, -9.7));
      put(box(0.01, 0.22, 0.16), M.cream, tr(sx * (W - 0.03), 0.3, -10.75));
      // Grab handles along the ceiling.
      strut(V(sx * 0.9, roof - 0.08, -9.2), V(sx * 0.9, roof - 0.08, -8.6), 0.012, M.metal);
    }
    // Dome lights and a red night light.
    kit.glow(cylY(0.07, 0.07, 0.01, 16), 0xfff2d8, tr(0, roof - 0.005, -8.6), 1.2);
    kit.glow(cylY(0.05, 0.05, 0.01, 12), 0xff3020, tr(-0.9, roof - 0.005, -9.8), 0.9);
    kit.glow(cylY(0.05, 0.05, 0.01, 12), 0xff3020, tr(0.9, roof - 0.005, -9.8), 0.9);

    kit.finish();
  }

  /** Move the yokes, pedals and power levers with the controls, and refresh the displays. */
  update(f: CockpitFrame): void {
    const v = f.veh ?? {}, k = Math.min(1, f.dt * 10);
    this.sp += (clamp(f.stickPitch * 0.5, -0.2, 0.2) - this.sp) * k;
    this.sr += (clamp(f.stickRoll * 0.9, -0.9, 0.9) - this.sr) * k;
    for (const y of this.yokes) {
      y.col.rotation.x = -this.sp;
      y.wheel.rotation.z = this.sr;
    }
    this.thr += ((v.throttle ?? 0) - this.thr) * Math.min(1, f.dt * 6);
    for (const l of this.levers) l.rotation.x = 0.5 - this.thr * 1.0;
    this.yaw += (clamp(v.yaw ?? 0, -1, 1) - this.yaw) * k;
    for (const p of this.pedals) p.position.z = p.userData.z0 - p.userData.side * this.yaw * 0.06;
    this.kit.update(f);
  }

  dispose(): void {
    this.kit.dispose();
  }
}

/** The builder and pages, for interiors kept in their own modules (the B-52's flight deck). */
export { Kit as InteriorKit, tr, pose, basis, box, cylX, cylY, cylZ, V, frame, bar, textPage, mapPage, jetSystems, rwrPage, GREEN, AMBER, CYAN, WHITE, RED, DIM, FONT };
