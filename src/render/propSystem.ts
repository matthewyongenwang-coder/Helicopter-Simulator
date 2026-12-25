import * as THREE from 'three';
import { PROPS } from '../data/world';
import { TREE_STRIDE, type ForestCell } from '../world/forest';
import { FACADE, HOUSE } from '../world/interiors';
import { BOAT_STRIDE, BOX_STRIDE, HOUSE_STRIDE, PAD_STRIDE, POLE_STRIDE, SLAB_STRIDE, type StructureCell } from '../world/structures';
import type { JobHandle, WorkerPool } from '../world/workerPool';
import type { Engine } from './engine';
import { NOISE_GLSL, noiseUniforms } from './noise';
import { NUKE_GLSL, nukeDepth, nukeProof, nukeUniforms, Warp } from './nukeWarp';
import {
  boatGeometry, boxGeometry, broadleafGeometry, coniferGeometry, helipadTexture, houseGeometry, lampPoleGeometry,
  pylonGeometry, slabGeometry, turbineRotorGeometry, turbineTowerGeometry,
} from './propGeometry';
import { TREE_LOD, TreeLod, type BlockSlot } from './treeLod';

interface Part {
  obj: THREE.Object3D;
  /** Hidden beyond this distance from the cell centre, m. */
  maxDist: number;
  /** Only shown at night (street-light glow). */
  night?: boolean;
}

/** One drawn piece of a building: its instance, and the matrix it was built with. */
interface Tracked {
  mesh: THREE.InstancedMesh;
  i: number;
  m: THREE.Matrix4;
}

const _pivot = new THREE.Matrix4(), _turn = new THREE.Matrix4(), _axis = new THREE.Vector3();

interface CellRec {
  key: string;
  cx: number;
  cz: number;
  x0: number;
  z0: number;
  group: THREE.Group | null;
  parts: Part[];
  job: JobHandle | null;
  ready: boolean;
  disposables: { dispose(): void }[];
  /** Building instances by where they stand (`x|z` in decimetres), to take down fallen ones. */
  buildings?: Map<string, Tracked[]>;
  /** Forest cells: each tree's instance by its key, and the stumps of those felled. */
  trees?: Map<string, TreeInstance>;
  /** The same trees as the detailed renderer holds them. */
  blocks?: object[];
  stumps?: THREE.InstancedMesh;
}

interface TreeInstance {
  mesh: THREE.InstancedMesh;
  i: number;
  /** Cell-relative base, yaw, scale (across, up) and type. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  s: number;
  sy: number;
  type: number;
  species: number;
  slot: BlockSlot | null;
}

/** A felled tree on its way down, then lying a while before it sinks away. */
interface Falling {
  /** Species (see TreeLod). */
  type: number;
  slot: number;
  /** World base, yaw, scale, the way it falls, and its age. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  s: number;
  sy: number;
  dx: number;
  dz: number;
  age: number;
}

/** Falling trees drawn at once (per type); the oldest makes way. */
const MAX_FALLING = 48;
/** Seconds to fall, to lie, and to sink away. */
const FALL_T = 1.9;
const LIE_T = 9;
const SINK_T = 4;

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const spot = (x: number, z: number) => `${Math.round(x * 10)}|${Math.round(z * 10)}`;

export interface PropCallbacks {
  onStructures(key: string, cell: StructureCell): void;
  onRemove(key: string): void;
  /** A forest cell streamed in (its trees as drawn) or out. */
  onForest?(cell: ForestCell): void;
  onForestRemove?(cx: number, cz: number): void;
  /** Is this tree (by key) already felled? It is drawn as a stump. */
  isFelled?(key: string): boolean;
}

/** Whether a building's windows and doors stand open (and for how many storeys): see world/interiors.ts, whose sizes these are. */
const OPEN_GLSL = /* glsl */ `varying float vOpen;
bool bWithin(vec2 p, vec2 lo, vec2 hi) { return all(greaterThan(p, lo)) && all(lessThan(p, hi)); }
`;
const num = (x: number) => x.toFixed(4);
const HASH_GLSL = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}`;

const WALLS = [0xd9d2c3, 0xf0ede6, 0xcbb89a, 0xb9c4cc, 0x9c5a48, 0xc9a877, 0xe6dba6].map((c) => new THREE.Color(c));
const ROOFS = [0x8a4a36, 0x3c3f44, 0x5b4636, 0x46586a, 0x6e3028].map((c) => new THREE.Color(c));

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0), _c = new THREE.Color();

function compose(x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number): THREE.Matrix4 {
  _q.setFromAxisAngle(_up, yaw);
  return _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
}

/**
 * Streams everything that stands on the terrain: buildings, roads, bridges,
 * helipads, pylons, turbines and boats in 1 km structure cells, and individual
 * trees in 256 m forest cells close to the camera. All of it is instanced.
 */
export class PropSystem {
  readonly group = new THREE.Group();
  private structures = new Map<string, CellRec>();
  private forests = new Map<string, CellRec>();
  private lastX = Infinity;
  private lastZ = Infinity;
  private cam = new THREE.Vector3();
  private frame = 0;
  readonly night = { value: 0 };
  private fogDensity = { value: 0.0001 };
  stats = { structureCells: 0, forestCells: 0, buildings: 0, trees: 0, lights: 0 };
  /** Fallen buildings (cell key → spots): not drawn, now or when their cell streams back in. */
  private fallen = new Map<string, Set<string>>();
  /** Buildings that have lost their top, by cell and spot: the height left. */
  private cuts = new Map<string, Map<string, number>>();
  /** Trees on their way down, and the instanced meshes that draw them. */
  private falling: Falling[] = [];
  private fallMeshes: THREE.InstancedMesh[] = [];
  private fallFree: number[][] = [[], [], [], []];
  private lastFallAt = 0;
  private gStump = new THREE.CylinderGeometry(0.24, 0.36, 0.75, 7).translate(0, 0.3, 0);
  private mStump = nukeProof(new THREE.MeshLambertMaterial({ color: 0x5a4632 }), Warp.Topple);

  // Shared geometry and materials.
  private gBox = boxGeometry();
  private gHouse = houseGeometry();
  private gSlab = slabGeometry();
  private gPad = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  private gPole = lampPoleGeometry();
  private gPylon = pylonGeometry();
  private gTower = turbineTowerGeometry();
  private gRotor = turbineRotorGeometry();
  private gBoat = boatGeometry();
  /** Simple crowns, for the woods beyond the detailed trees and for their shadows. */
  private gTree = [broadleafGeometry(true), coniferGeometry(true)];
  private gFarTree = [broadleafGeometry(false), coniferGeometry(false)];
  /** Where the levels of detail are measured from (scene coordinates). */
  readonly eye = { value: new THREE.Vector3() };
  private near: TreeLod;
  private mTreeDepth: THREE.MeshDepthMaterial;
  private mBuilding: THREE.MeshStandardMaterial;
  private mHouse: THREE.MeshLambertMaterial;
  private mSlab = nukeProof(new THREE.MeshLambertMaterial({ color: 0x8d8f92 }), Warp.Flat);
  private mRibbon: THREE.MeshLambertMaterial;
  private mPad: THREE.MeshLambertMaterial;
  private mProp = nukeProof(new THREE.MeshLambertMaterial({ vertexColors: true }), Warp.Topple);
  /** Shadows of what a nuclear burst has flattened lie as flat as it does. */
  private dBuilding = nukeDepth(Warp.Building);
  private dProp = nukeDepth(Warp.Topple);
  private mRotor: THREE.MeshLambertMaterial;
  private mTree: THREE.MeshLambertMaterial;
  private mFarTree: THREE.MeshLambertMaterial;
  private mWire = nukeProof(new THREE.LineBasicMaterial({ color: 0x1c1e20, transparent: true, opacity: 0.85 }), Warp.Wire);
  private mGlow: THREE.ShaderMaterial;
  private padTex = helipadTexture();

  constructor(private engine: Engine, private pool: WorkerPool, private callbacks: PropCallbacks) {
    const night = this.night, time = engine.timeUniform;
    const q = engine.quality;

    // Buildings: one box per building, facades drawn by the shader. Physically based,
    // so curtain-wall glass reflects the sky and catches the sun.
    this.mBuilding = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
    this.mBuilding.onBeforeCompile = (sh) => {
      sh.uniforms.uNight = night;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 aStyle;\nattribute float aOpen;\nvarying float vOpen;\nvarying vec3 vLocal;\nvarying vec3 vSize;\nvarying vec3 vFaceN;\nvarying vec2 vStyle;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vSize = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
          vLocal = position * vSize;
          vFaceN = normal;
          vStyle = aStyle;
          vOpen = aOpen;`,
        );
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform float uNight;\nvarying vec3 vLocal;\nvarying vec3 vSize;\nvarying vec3 vFaceN;\nvarying vec2 vStyle;\n${OPEN_GLSL}${HASH_GLSL}
// An anti-aliased 0..1 window between lo and hi along x, softened by w.
float bBand(float x, float lo, float hi, float w) { return smoothstep(lo - w, lo + w, x) - smoothstep(hi - w, hi + w, x); }`)
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float bLit = 0.0, bRough = 0.9, bMetal = 0.0, bStreet = 0.0;
          vec3 bLamp = vec3(1.0, 0.76, 0.44);
          {
            float style = mod(vStyle.x, 8.0);
            float tower = step(7.5, mod(vStyle.x, 16.0));
            float crown = step(15.5, vStyle.x);
            // About half the downtown towers are glass curtain wall, the rest stone and precast.
            float glassy = tower * ((abs(style - 1.0) < 0.5 || abs(style - 3.0) < 0.5 || style > 4.5) ? 1.0 : 0.0);
            float hb = hash12(vec2(style * 3.7 + 0.31, vStyle.y * 0.173 + 1.3));
            float hb2 = hash12(vec2(vStyle.y * 0.291 + 7.1, style + 2.9));
            vec3 wall = style < 0.5 ? vec3(0.6, 0.57, 0.52) : style < 1.5 ? vec3(0.7, 0.68, 0.64) : style < 2.5 ? vec3(0.46, 0.3, 0.24)
              : style < 3.5 ? vec3(0.44, 0.46, 0.48) : style < 4.5 ? vec3(0.72, 0.65, 0.52) : style < 5.5 ? vec3(0.38, 0.4, 0.42) : vec3(0.62, 0.62, 0.6);
            wall *= 0.86 + 0.26 * hb2;

            float top = step(0.5, vFaceN.y);
            vec2 uv = abs(vFaceN.x) > 0.5 ? vec2(vLocal.z, vLocal.y) : vec2(vLocal.x, vLocal.y);
            float y = vLocal.y - 0.6;
            vec3 col;
            float amt = 0.0, ph = 0.0;
            vec2 id = vec2(0.0);

            if (top > 0.5) {
              // Roof: gravel or membrane, with a parapet round the edge.
              vec2 e = vSize.xz * 0.5 - abs(vLocal.xz);
              float rim = 1.0 - smoothstep(0.45, 0.6, min(e.x, e.y));
              float grit = hash12(floor(vLocal.xz * 1.5) + vStyle.y);
              col = mix(vec3(0.3, 0.3, 0.31), vec3(0.46, 0.45, 0.43), hb) * (0.92 + 0.12 * grit);
              col = mix(col, wall * 0.9, rim);
            } else {
              // Facades. Curtain wall: narrow panes, slim mullions, a spandrel band per floor.
              // Masonry: punched windows whose spacing and size vary building to building.
              float fh = mix(3.6, 3.9, glassy);
              float pitch = mix(2.5 + 1.6 * hb2, 1.55, glassy);
              float ww = mix(0.2 + 0.14 * hb, 0.47, glassy);
              vec2 g = vec2(uv.x / pitch, y / fh);
              vec2 f = fract(g);
              vec2 w = fwidth(g) * 0.75;
              vec2 lo = mix(vec2(0.5 - ww, 0.3), vec2(0.03, 0.02), glassy);
              vec2 hi = mix(vec2(0.5 + ww, 0.84), vec2(0.97, 0.77), glassy);
              float win = bBand(f.x, lo.x, hi.x, w.x) * bBand(f.y, lo.y, hi.y, w.y);
              float cover = (hi.x - lo.x) * (hi.y - lo.y);
              // Once a window is about a pixel across, use its average instead of aliasing.
              amt = mix(win, cover, smoothstep(0.12, 0.4, max(w.x, w.y)));
              id = floor(g) + vFaceN.xz * 31.0;

              // The ground floor: shopfronts on masonry, a tall lobby on glass towers.
              float gfH = mix(4.4, 6.0, tower);
              float ground = (1.0 - smoothstep(gfH - 0.1, gfH + 0.1, y)) * (1.0 - crown);
              float sx = fract(uv.x / 4.2);
              float sw = fwidth(uv.x / 4.2) * 0.75;
              float shop = bBand(sx, 0.07, 0.93, sw) * bBand(y, 0.7, gfH - 0.5, fwidth(y));
              amt = mix(amt, mix(shop, 0.6, smoothstep(0.12, 0.4, sw)), ground);
              id = mix(id, vec2(floor(uv.x / 4.2), -7.0) + vFaceN.xz * 31.0, ground);

              // The way in: a doorway in the shop front just right of the middle.
              float bHalf = (abs(vFaceN.x) > 0.5 ? vSize.z : vSize.x) * 0.5;
              float way = (1.0 - crown) * step(${num(FACADE.doorHalf)}, bHalf);
              float shut = way * step(${num(FACADE.doorLo)}, uv.x) * step(uv.x, ${num(FACADE.doorHi)}) * step(y, ${num(FACADE.doorTop)});
              if (vOpen > 0.5) {
                if (shut > 0.5) discard;
                float k = floor(uv.x / ${num(FACADE.shop)});
                vec2 a = vec2((k + ${num(FACADE.shopLo)}) * ${num(FACADE.shop)}, ${num(FACADE.sill)});
                vec2 b = vec2((k + ${num(FACADE.shopHi)}) * ${num(FACADE.shop)}, tower > 0.5 ? ${num(FACADE.lobbyTop)} : ${num(FACADE.shopTop)});
                if (a.x > -bHalf + 0.3 && b.x < bHalf - 0.3) {
                  if (bWithin(vec2(uv.x, y), a + 0.05, b - 0.05)) discard;
                  // The sill is walled up to where people can crouch behind it, and the frame is left.
                  if (y < b.y) amt = 0.0;
                }
                float c = (g.x - f.x + 0.5) * pitch, r = ww * pitch;
                if (y > ${num(FACADE.floor)} && y < vOpen * ${num(FACADE.floor)} && c - r > -bHalf + 0.3 && c + r < bHalf - 0.3 && abs(uv.x - c) < r - 0.05 && f.y > ${num(FACADE.winLo)} + 0.014 && f.y < ${num(FACADE.winHi)} - 0.014) discard;
              }

              // A parapet coping along the top, where there are no windows.
              float cap = smoothstep(vSize.y - 1.5, vSize.y - 1.3, vLocal.y) * (1.0 - glassy * 0.6);
              amt *= 1.0 - cap;

              ph = hash12(id + vStyle.y * 0.37);
              // Curtain-wall tints: blue, sea green, bronze, silver.
              vec3 tint = hb < 0.3 ? vec3(0.45, 0.48, 0.51) : hb < 0.55 ? vec3(0.46, 0.495, 0.48) : hb < 0.78 ? vec3(0.5, 0.46, 0.41) : vec3(0.52, 0.53, 0.54);
              tint *= 0.86 + 0.24 * ph;
              // Masonry panes are dark; a few have blinds drawn.
              vec3 pane = mix(vec3(0.17, 0.19, 0.2), vec3(0.3, 0.32, 0.34), ph);
              pane = mix(pane, vec3(0.55, 0.52, 0.46), step(0.86, ph) * (1.0 - ground));
              vec3 glass = mix(pane, tint, glassy * (1.0 - ground * 0.5));

              // Glass towers' opaque parts are spandrel glass and metal, not stone.
              vec3 solid = mix(wall, mix(tint, vec3(0.5), 0.35) * 0.82, glassy);
              solid = mix(solid, solid * 0.78, cap);
              // Weathering: faint vertical streaks, and grime toward the street.
              solid *= 0.93 + 0.07 * hash12(vec2(floor(uv.x * 1.2), vStyle.y)) * (1.0 - glassy);
              // Close up, masonry windows get what makes them windows: a pale frame with a
              // glazing bar, a sill that catches the light, the shadow of the reveal.
              float fine = (1.0 - glassy) * (1.0 - ground) * (1.0 - cap) * (1.0 - smoothstep(0.02, 0.07, max(w.x, w.y)));
              if (fine > 0.0) {
                vec2 q = (f - lo) / (hi - lo);
                vec2 fw = vec2(0.055 / (pitch * (hi.x - lo.x)), 0.055 / (fh * (hi.y - lo.y)));
                float frame = max(max(step(q.x, fw.x), step(1.0 - fw.x, q.x)), max(step(q.y, fw.y), step(1.0 - fw.y, q.y)));
                frame = max(frame, max(step(abs(q.x - 0.5), fw.x * 0.45), step(abs(q.y - 0.68), fw.y * 0.45)));
                float inside = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
                glass = mix(glass, mix(vec3(0.62, 0.6, 0.56), vec3(0.2, 0.19, 0.18), step(0.5, hb2)), frame * inside * fine);
                glass *= 1.0 - 0.5 * fine * smoothstep(0.86, 1.0, q.y) * inside;
                float sill = step(-0.07, q.x) * step(q.x, 1.07) * step(-0.07, q.y) * step(q.y, 0.0);
                solid = mix(solid, wall * 1.2, sill * fine);
                solid *= 1.0 - 0.28 * fine * step(-0.04, q.x) * step(q.x, 1.04) * step(-0.16, q.y) * step(q.y, -0.07);
                // Courses between the floors.
                solid *= 1.0 - 0.14 * fine * step(f.y, 0.035);
              }
              col = mix(solid, glass, amt);
              // Shut: two leaves of dark metal with a pale frame.
              if (shut > 0.5) {
                vec2 q = vec2((uv.x - ${num(FACADE.doorLo)}) / ${num(FACADE.doorHi - FACADE.doorLo)}, y / ${num(FACADE.doorTop)});
                float rimD = 1.0 - step(0.05, q.x) * step(q.x, 0.95) * step(q.y, 0.96);
                float leaf = step(abs(q.x - 0.5), 0.012) + step(abs(abs(q.x - 0.5) - 0.07), 0.012) * step(0.4, q.y) * step(q.y, 0.55);
                col = mix(mix(vec3(0.2, 0.23, 0.25) * (0.8 + 0.5 * hb), vec3(0.08), min(1.0, leaf)), vec3(0.6, 0.59, 0.56), rimD);
                amt = 0.0;
              }
              col *= mix(0.62, 1.0, smoothstep(0.0, 4.0, y));

              bRough = mix(mix(0.9, 0.3, glassy), mix(0.14, 0.04 + 0.1 * ph, glassy), amt);
              bMetal = mix(glassy * 0.4, mix(0.45, 0.7, glassy), amt);
              bLit = step(1.0 - mix(0.34, 0.6, ground) * uNight, hash12(id * 1.31 + vStyle.y)) * amt * uNight * (0.12 + 0.88 * fract(ph * 7.31) * fract(ph * 7.31));
              // Ceilings glow, desks do not; every tenant picks their own lamps.
              bLit *= mix(1.0, 0.55 + 0.7 * smoothstep(lo.y, hi.y, f.y), 1.0 - ground);
              bLamp = mix(vec3(1.0, 0.7, 0.38), vec3(0.8, 0.92, 1.0), step(0.62, fract(ph * 13.7)));
              bStreet = exp(-max(y, 0.0) / 13.0) * (1.0 - crown);
            }
            diffuseColor.rgb = pow(col, vec3(2.2));
          }`,
        )
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = bRough;')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = bMetal;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += bLamp * bLit * 0.95 + diffuseColor.rgb * vec3(1.0, 0.66, 0.36) * bStreet * uNight * 0.3;');
    };

    nukeProof(this.mBuilding, Warp.Building);

    // Houses: walls and roof coloured per instance.
    this.mHouse = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.mHouse.onBeforeCompile = (sh) => {
      sh.uniforms.uNight = night;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aWall;\nattribute vec3 aRoof;\nattribute float part;\nattribute float aOpen;\nvarying float vOpen;\nvarying vec3 vHouse;\nvarying float vPart;\nvarying vec3 vLocal;\nvarying vec3 vSize;\nvarying vec3 vFaceN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHouse = mix(aWall, aRoof, part);\nvPart = part;\nvOpen = aOpen;\nvSize = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));\nvLocal = position * vSize;\nvFaceN = normal;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform float uNight;\nvarying vec3 vHouse;\nvarying float vPart;\nvarying vec3 vLocal;\nvarying vec3 vSize;\nvarying vec3 vFaceN;\n${OPEN_GLSL}${HASH_GLSL}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          float hLit = 0.0;
          diffuseColor.rgb = vHouse;
          if (vPart < 0.5) {
            bool front = abs(vFaceN.z) > 0.5;
            float u = front ? vLocal.x : vLocal.z, y = vLocal.y - 0.4, H = vSize.y - 0.4;
            float half_ = (front ? vSize.x : vSize.z) * 0.5;
            float px = max(fwidth(u), fwidth(y));
            float near = 1.0 - smoothstep(0.15, 0.5, px);
            float k = floor(abs(u) / ${num(HOUSE.pitch)}), c = (k + 0.5) * ${num(HOUSE.pitch)};
            float l = floor(y / ${num(HOUSE.storey)}), v = y - l * ${num(HOUSE.storey)};
            // One window to every bay on each storey, and a door in the middle of the front and the back.
            if (y > 0.0 && l < (H > ${num(HOUSE.twoFrom)} ? 2.0 : 1.0) && c + ${num(HOUSE.half)} < half_ - ${num(HOUSE.edge)}) {
              vec2 p = vec2(abs(abs(u) - c), abs(v - ${num((HOUSE.sill + HOUSE.top) / 2)})), r = vec2(${num(HOUSE.half)}, ${num((HOUSE.top - HOUSE.sill) / 2)});
              if (p.x < r.x && p.y < r.y) {
                bool rim = p.x > r.x - 0.06 || p.y > r.y - 0.06;
                if (vOpen > l + 0.5 && !rim) discard;
                float id = hash12(vec2(k + l * 7.0 + (u > 0.0 ? 3.0 : 0.0) + vFaceN.x * 11.0 + vFaceN.z * 17.0, vSize.x * 3.1 + vSize.z));
                hLit = (1.0 - float(rim)) * step(1.0 - 0.45 * uNight, id) * uNight;
                diffuseColor.rgb = mix(vHouse * 0.8, rim || p.x < 0.025 ? vec3(0.62, 0.6, 0.55) : vec3(0.035, 0.045, 0.055), near);
              } else if (p.x < r.x + 0.1 && v < ${num(HOUSE.sill)} && v > ${num(HOUSE.sill)} - 0.1) diffuseColor.rgb = mix(vHouse, vec3(0.5, 0.48, 0.44), near);
            }
            if (front && y > 0.0 && abs(u) < ${num(HOUSE.doorHalf)} && y < ${num(HOUSE.doorTop)}) {
              bool rim = abs(u) > ${num(HOUSE.doorHalf)} - 0.07 || y > ${num(HOUSE.doorTop)} - 0.07;
              if (vOpen > 0.5 && !rim) discard;
              diffuseColor.rgb = mix(vHouse * 0.85, rim ? vec3(0.6, 0.58, 0.53) : vec3(0.13, 0.07, 0.035) * (0.8 + 0.4 * step(0.05, abs(fract(u * 3.3) - 0.5))), near);
            }
            // Damp and dirt toward the ground.
            diffuseColor.rgb *= mix(0.72, 1.0, smoothstep(-0.1, 0.9, y));
          }`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.74, 0.42) * (0.03 * uNight * (1.0 - vPart) + 0.5 * hLit);');
    };

    nukeProof(this.mHouse, Warp.Building);

    // Roads and streets: asphalt with painted lines.
    this.mRibbon = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    this.mRibbon.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aRoad;\nvarying vec3 vRoad;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vRoad = aRoad;
          // Lift distant road a little so coarse terrain LODs do not swallow it.
          float rd = length((modelViewMatrix * vec4(position, 1.0)).xyz);
          transformed.y += max(0.0, rd - 250.0) * 0.0016;`,
        );
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vRoad;\n${HASH_GLSL}`)
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          {
            float across = vRoad.x, along = vRoad.y, kind = vRoad.z;
            float width = kind < 0.5 ? 9.0 : kind < 1.5 ? 8.4 : 17.0;
            // Weathered asphalt, patched here and there, and polished darker along the wheel tracks.
            vec3 col = kind < 0.5 ? vec3(0.05, 0.05, 0.048) : kind < 1.5 ? vec3(0.056, 0.056, 0.054) : vec3(0.045, 0.045, 0.044);
            col *= 0.84 + 0.3 * hash12(vec2(floor(along / 9.0), kind + floor(across * 2.0)));
            float lane = kind < 1.5 ? abs(fract(across * 2.0) - 0.5) : abs(fract(across * 4.0) - 0.5);
            col *= 1.0 - 0.12 * smoothstep(0.12, 0.0, abs(lane - 0.25));
            float lw = 0.16 / width;
            float dash = step(0.5, fract(along / 12.0));
            float c = abs(across - 0.5);
            float white = 0.0, yellow = 0.0;
            if (kind < 0.5) {
              white = step(c, lw) * dash * 0.5;
            } else if (kind < 1.5) {
              white = step(c, lw) * dash + step(abs(c - 0.46), lw);
            } else {
              yellow = step(lw, c) * step(c, 3.0 * lw);
              white = step(abs(c - 0.25), lw) * dash + step(abs(c - 0.47), lw);
            }
            float fade = 1.0 - smoothstep(120.0, 520.0, length(vViewPosition));
            col = mix(col, vec3(0.62), clamp(white, 0.0, 1.0) * fade);
            col = mix(col, vec3(0.6, 0.42, 0.04), yellow * fade);
            diffuseColor.rgb = col;
          }`,
        );
    };

    nukeProof(this.mRibbon, Warp.Flat);

    this.mPad = nukeProof(new THREE.MeshLambertMaterial({ map: this.padTex }), Warp.Flat);

    // Turbine rotors spin in the vertex shader.
    this.mRotor = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.mRotor.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = time;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          float ph = uTime * 1.25 + instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.11;
          float cs = cos(ph), sn = sin(ph);
          transformed.xy = mat2(cs, sn, -sn, cs) * transformed.xy;`,
        );
    };

    nukeProof(this.mRotor, Warp.Rotor);

    // Beyond the detailed trees: simple crowns, their skin broken up into clumps by a noise
    // texture. They come in under the detailed ones as those dither out, and shrink away near
    // the edge of the view radius, so nothing pops.
    const sunDir = engine.sunDir, sunCol = engine.sunColor, eye = this.eye;
    const treeMat = (near: number, far: number, inStart: number, inEnd: number, solid: boolean) => {
      const m = new THREE.MeshLambertMaterial({ vertexColors: true });
      m.customProgramCacheKey = () => `crowns ${solid}`;
      m.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, noiseUniforms(), { uFade: { value: new THREE.Vector4(near, far, inStart, inEnd) }, uSunDir: sunDir, uSunCol: sunCol, uEye: eye });
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nuniform vec4 uFade;\nuniform vec3 uEye;\nattribute float leaf;\nvarying float vLeaf;\nvarying vec3 vLeafP;')
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
            vec3 tBase = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
            float tDist = distance(tBase.xz, uEye.xz);
            vLeaf = leaf;
            vLeafP = position + vec3(tBase.x * 0.37, 0.0, tBase.z * 0.29);
            transformed *= (1.0 - smoothstep(uFade.x, uFade.y, tDist)) * ${solid ? 'step(uFade.z, distance(tBase, uEye))' : 'smoothstep(uFade.z, uFade.w, tDist)'};`,
          );
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', `#include <common>\nuniform vec3 uSunDir;\nuniform vec3 uSunCol;\nvarying float vLeaf;\nvarying vec3 vLeafP;\n${NOISE_GLSL}`)
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
            // Leaf clumps: brighter, yellower tips over dark gaps.
            vec4 lA = field4(vLeafP.xz * 1.5 + vLeafP.y * 0.8), lB = field4(vLeafP.zy * 2.6 + vLeafP.x * 0.9);
            float lN = lA.r * 0.55 + lB.r * 0.45;
            diffuseColor.rgb *= mix(1.0, mix(0.4, 1.5, smoothstep(0.22, 0.78, lN)), vLeaf);`,
          )
          .replace(
            '#include <normal_fragment_maps>',
            `#include <normal_fragment_maps>
            normal = normalize(normal + (vec3(lA.g, lB.g, lA.b) - 0.5) * 1.3 * vLeaf);`,
          )
          .replace(
            '#include <opaque_fragment>',
            `{
              // Sunlight through the canopy: strongest looking toward the sun, on the side away from it.
              vec3 lL = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
              vec3 lV = normalize(vViewPosition);
              float lBack = pow(max(dot(-lV, lL), 0.0), 3.0);
              float lThin = 1.0 - max(dot(normal, lL), 0.0) * 0.7;
              outgoingLight += diffuseColor.rgb * uSunCol * (lBack * 0.55 + 0.06) * lThin * vLeaf * smoothstep(-0.02, 0.1, uSunDir.y);
            }
            #include <opaque_fragment>`,
          );
      };
      return nukeProof(m, Warp.Topple);
    };
    const tr = PROPS.treeRadius;
    this.mTree = treeMat(tr * 0.8, tr, TREE_LOD.mid, 0, true);
    this.mFarTree = treeMat(PROPS.farTreeRadius * 0.8, PROPS.farTreeRadius, tr * 0.8, tr, false);
    // In the shadow map the simple crowns stand in for every tree but the closest, a little
    // small so a crown does not lie in its own shadow.
    this.mTreeDepth = new THREE.MeshDepthMaterial();
    this.mTreeDepth.onBeforeCompile = (sh) => {
      sh.uniforms.uEye = eye;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uEye;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          transformed *= vec3(0.86, 0.95, 0.86) * step(${(TREE_LOD.near + TREE_LOD.blend / 2).toFixed(1)}, distance((modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz, uEye));`);
    };
    nukeProof(this.mTreeDepth, Warp.Topple);
    this.near = new TreeLod(engine, this.eye);

    // Street-light glow: additive points, only at night.
    this.mGlow = new THREE.ShaderMaterial({
      uniforms: { uNight: night, uFogDensity: this.fogDensity, uPixels: { value: 720 }, ...nukeUniforms() },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform float uPixels;
        uniform float uFogDensity;
        varying float vFade;
        ${NUKE_GLSL}
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float d = length(mv.xyz);
          gl_PointSize = clamp(3.2 * uPixels / d, 1.6, 46.0);
          float f = uFogDensity * d;
          vFade = exp(-f * f);
          // The power goes out with the shock.
          if (nukeAny()) {
            vec2 at = (modelMatrix * vec4(position, 1.0)).xz;
            if (nukeZ0.z > distance(at, nukeZ0.xy) || nukeZ1.z > distance(at, nukeZ1.xy) || nukeZ2.z > distance(at, nukeZ2.xy)) vFade = 0.0;
          }
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uNight;
        varying float vFade;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          float a = exp(-r * r * 4.5) * (1.0 - smoothstep(0.8, 1.0, r));
          gl_FragColor = vec4(vec3(1.0, 0.72, 0.38) * a * uNight * vFade * 1.6, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });

    this.group.matrixAutoUpdate = false;
    engine.scene.add(this.group);
    engine.onRebase(() => this.reposition());
  }

  get settled(): boolean {
    for (const r of this.structures.values()) if (!r.ready) return false;
    for (const r of this.forests.values()) if (!r.ready) return false;
    return true;
  }

  /** Stream cells in and out around the camera and refresh distance-based visibility. */
  update(x: number, y: number, z: number, nightAmount: number, fogDensity: number): void {
    this.cam.set(x, y, z);
    this.night.value = nightAmount;
    this.fogDensity.value = fogDensity;
    this.mGlow.uniforms.uPixels.value = this.engine.renderer.domElement.height;
    this.frame++;
    if (Math.hypot(x - this.lastX, z - this.lastZ) > 80) {
      this.lastX = x;
      this.lastZ = z;
      const q = this.engine.quality;
      this.stream(this.structures, PROPS.structureCell, q.buildingRadius, 'structures');
      this.stream(this.forests, PROPS.forestCell, PROPS.treeRadius, 'forest');
    }
    if (this.frame % 8 === 0) this.refreshVisibility();
    this.updateFalling();
    this.near.update();
  }

  private stream(map: Map<string, CellRec>, size: number, radius: number, type: 'structures' | 'forest'): void {
    const cam = this.cam;
    const i0 = Math.floor((cam.x - radius) / size), i1 = Math.floor((cam.x + radius) / size);
    const j0 = Math.floor((cam.z - radius) / size), j1 = Math.floor((cam.z + radius) / size);
    const dist = (cx: number, cz: number) => Math.hypot((cx + 0.5) * size - cam.x, (cz + 0.5) * size - cam.z);
    for (let cz = j0; cz <= j1; cz++) {
      for (let cx = i0; cx <= i1; cx++) {
        if (dist(cx, cz) > radius + size * 0.5) continue;
        const key = cx + ',' + cz;
        if (map.has(key)) continue;
        const rec: CellRec = { key, cx, cz, x0: cx * size, z0: cz * size, group: null, parts: [], job: null, ready: false, disposables: [] };
        map.set(key, rec);
        const prio = () => Math.hypot((cx + 0.5) * size - this.cam.x, (cz + 0.5) * size - this.cam.z) * (type === 'forest' ? 1.2 : 0.35);
        rec.job = this.pool.submit(
          { type, cx, cz },
          prio,
          (res) => {
            rec.job = null;
            rec.ready = true;
            if (res.type === 'structures') this.buildStructures(rec, res.cell);
            else if (res.type === 'forest') this.buildForest(rec, res.cell);
          },
        );
      }
    }
    for (const [key, rec] of map) {
      if (dist(rec.cx, rec.cz) > radius + size * 1.6) {
        this.disposeCell(rec, type === 'structures');
        map.delete(key);
      }
    }
    this.stats.structureCells = this.structures.size;
    this.stats.forestCells = this.forests.size;
  }

  private newGroup(rec: CellRec): THREE.Group {
    const g = new THREE.Group();
    g.matrixAutoUpdate = false;
    rec.group = g;
    this.place(rec);
    this.group.add(g);
    return g;
  }

  private place(rec: CellRec): void {
    if (!rec.group) return;
    rec.group.position.set(rec.x0 - this.engine.origin.x, 0, rec.z0 - this.engine.origin.z);
    rec.group.updateMatrix();
    rec.group.matrixWorldNeedsUpdate = true;
  }

  private reposition(): void {
    for (const r of this.structures.values()) this.place(r);
    for (const r of this.forests.values()) this.place(r);
  }

  private addPart(rec: CellRec, obj: THREE.Object3D, maxDist: number, night = false): void {
    obj.matrixAutoUpdate = false;
    rec.group!.add(obj);
    rec.parts.push({ obj, maxDist, night });
  }

  private instanced(rec: CellRec, geo: THREE.BufferGeometry, mat: THREE.Material, count: number, ownGeometry: boolean): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    rec.disposables.push(mesh);
    if (ownGeometry) rec.disposables.push(geo);
    return mesh;
  }

  private buildStructures(rec: CellRec, cell: StructureCell): void {
    this.callbacks.onStructures(rec.key, cell);
    const empty =
      cell.boxes.length + cell.houses.length + cell.slabs.length + cell.ribbonIndex.length + cell.pads.length + cell.pylons.length +
      cell.turbines.length + cell.boats.length + cell.farTrees.length === 0;
    if (empty) return;
    this.newGroup(rec);
    const q = this.engine.quality;

    // How high each building's top stands above its ground, by its spot: a crown or a rooftop pad has
    // to know how far it has to fall when a nuclear blast takes the building from under it.
    const foot = new Map<string, number>(), spot = (x: number, z: number) => `${x.toFixed(1)},${z.toFixed(1)}`;
    for (let i = 0; i < cell.boxes.length; i += BOX_STRIDE) {
      const k = spot(cell.boxes[i], cell.boxes[i + 2]);
      foot.set(k, Math.min(foot.get(k) ?? Infinity, cell.boxes[i + 1]));
    }
    const riseOf = (x: number, y: number, z: number) => Math.max(0, y - (foot.get(spot(x, z)) ?? y));

    let n = cell.boxes.length / BOX_STRIDE;
    if (n > 0) {
      const geo = this.gBox.clone(), rise = new Float32Array(n);
      const style = new Float32Array(n * 2);
      const mesh = this.instanced(rec, geo, this.mBuilding, n, true);
      for (let i = 0; i < n; i++) {
        const o = i * BOX_STRIDE, b = cell.boxes;
        mesh.setMatrixAt(i, compose(b[o], b[o + 1], b[o + 2], b[o + 6], b[o + 3], b[o + 4], b[o + 5]));
        this.trackBuilding(rec, b[o], b[o + 2], mesh, i);
        rise[i] = riseOf(b[o], b[o + 1], b[o + 2]);
        style[i * 2] = b[o + 7];
        style[i * 2 + 1] = b[o + 8];
      }
      geo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(style, 2));
      geo.setAttribute('aRise', new THREE.InstancedBufferAttribute(rise, 1));
      geo.setAttribute('aOpen', new THREE.InstancedBufferAttribute(new Float32Array(n), 1));
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.customDepthMaterial = this.dBuilding;
      this.addPart(rec, mesh, Infinity);
      this.stats.buildings += n;
    }

    n = cell.houses.length / HOUSE_STRIDE;
    if (n > 0) {
      const geo = this.gHouse.clone();
      const wall = new Float32Array(n * 3), roof = new Float32Array(n * 3);
      const mesh = this.instanced(rec, geo, this.mHouse, n, true);
      for (let i = 0; i < n; i++) {
        const o = i * HOUSE_STRIDE, h = cell.houses;
        mesh.setMatrixAt(i, compose(h[o], h[o + 1], h[o + 2], h[o + 6], h[o + 3], h[o + 4], h[o + 5]));
        this.trackBuilding(rec, h[o], h[o + 2], mesh, i);
        WALLS[h[o + 7] % WALLS.length].toArray(wall, i * 3);
        ROOFS[h[o + 8] % ROOFS.length].toArray(roof, i * 3);
      }
      geo.setAttribute('aOpen', new THREE.InstancedBufferAttribute(new Float32Array(n), 1));
      geo.setAttribute('aWall', new THREE.InstancedBufferAttribute(wall, 3));
      geo.setAttribute('aRoof', new THREE.InstancedBufferAttribute(roof, 3));
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.customDepthMaterial = this.dBuilding;
      this.addPart(rec, mesh, Math.min(q.buildingRadius, 4200));
      this.stats.buildings += n;
    }

    n = cell.slabs.length / SLAB_STRIDE;
    if (n > 0) {
      const mesh = this.instanced(rec, this.gSlab, this.mSlab, n, false);
      for (let i = 0; i < n; i++) {
        const o = i * SLAB_STRIDE, s = cell.slabs;
        mesh.setMatrixAt(i, compose(s[o], s[o + 1], s[o + 2], s[o + 6], s[o + 3], s[o + 4], s[o + 5]));
      }
      mesh.castShadow = true;
      this.addPart(rec, mesh, Infinity);
    }

    if (cell.ribbonIndex.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(cell.ribbonPos, 3));
      geo.setAttribute('aRoad', new THREE.BufferAttribute(cell.ribbonUv, 3));
      geo.setIndex(new THREE.BufferAttribute(cell.ribbonIndex, 1));
      // Roads are close to flat: a constant up normal is enough and saves computing them.
      const nrm = new Float32Array(cell.ribbonPos.length);
      for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
      geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
      const mesh = new THREE.Mesh(geo, this.mRibbon);
      mesh.receiveShadow = true;
      rec.disposables.push(geo);
      this.addPart(rec, mesh, Math.min(q.buildingRadius, 6500));
    }

    n = cell.pads.length / PAD_STRIDE;
    if (n > 0) {
      const geo = this.gPad.clone(), rise = new Float32Array(n);
      const mesh = this.instanced(rec, geo, this.mPad, n, true);
      for (let i = 0; i < n; i++) {
        const o = i * PAD_STRIDE, p = cell.pads;
        rise[i] = riseOf(p[o], p[o + 1], p[o + 2]);
        mesh.setMatrixAt(i, compose(p[o], p[o + 1], p[o + 2], p[o + 3], p[o + 4], 1, p[o + 4]));
        // A rooftop pad falls with its building; ground pads share no building's spot.
        this.trackBuilding(rec, p[o], p[o + 2], mesh, i);
      }
      geo.setAttribute('aRise', new THREE.InstancedBufferAttribute(rise, 1));
      mesh.receiveShadow = true;
      this.addPart(rec, mesh, 5000);
    }

    n = cell.lights.length / 3;
    if (n > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(cell.lights, 3));
      const pts = new THREE.Points(geo, this.mGlow);
      pts.frustumCulled = false;
      rec.disposables.push(geo);
      this.addPart(rec, pts, Math.min(q.buildingRadius, 6000), true);
      const poles = this.instanced(rec, this.gPole, this.mProp, n, false);
      for (let i = 0; i < n; i++) {
        const l = cell.lights;
        poles.setMatrixAt(i, compose(l[i * 3], l[i * 3 + 1] - 8.5, l[i * 3 + 2], (i * 2.399) % 6.283, 8.5, 8.5, 8.5));
      }
      this.addPart(rec, poles, q.detailRadius);
      this.stats.lights += n;
    }

    n = cell.pylons.length / POLE_STRIDE;
    if (n > 0) {
      const mesh = this.instanced(rec, this.gPylon, this.mProp, n, false);
      for (let i = 0; i < n; i++) {
        const o = i * POLE_STRIDE, p = cell.pylons;
        mesh.setMatrixAt(i, compose(p[o], p[o + 1], p[o + 2], p[o + 3], p[o + 4], p[o + 4], p[o + 4]));
      }
      mesh.castShadow = true;
      mesh.customDepthMaterial = this.dProp;
      this.addPart(rec, mesh, 7000);
    }

    if (cell.wires.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(cell.wires, 3));
      const lines = new THREE.LineSegments(geo, this.mWire);
      lines.frustumCulled = false;
      rec.disposables.push(geo);
      this.addPart(rec, lines, 3500);
    }

    n = cell.turbines.length / POLE_STRIDE;
    if (n > 0) {
      const towers = this.instanced(rec, this.gTower, this.mProp, n, false);
      const rotors = this.instanced(rec, this.gRotor, this.mRotor, n, false);
      for (let i = 0; i < n; i++) {
        const o = i * POLE_STRIDE, t = cell.turbines;
        const H = t[o + 4], yaw = t[o + 3];
        towers.setMatrixAt(i, compose(t[o], t[o + 1], t[o + 2], yaw, H, H, H));
        // Hub sits just in front of the nacelle.
        rotors.setMatrixAt(i, compose(t[o] - Math.sin(yaw) * 0.04 * H, t[o + 1] + H, t[o + 2] - Math.cos(yaw) * 0.04 * H, yaw, H, H, H));
      }
      towers.castShadow = true;
      towers.customDepthMaterial = this.dProp;
      rotors.frustumCulled = false;
      this.addPart(rec, towers, Infinity);
      this.addPart(rec, rotors, Infinity);
    }

    n = cell.boats.length / BOAT_STRIDE;
    if (n > 0) {
      const mesh = this.instanced(rec, this.gBoat, this.mProp, n, false);
      for (let i = 0; i < n; i++) {
        const o = i * BOAT_STRIDE, b = cell.boats;
        mesh.setMatrixAt(i, compose(b[o], 0, b[o + 1], b[o + 2], b[o + 3], b[o + 3], b[o + 3]));
      }
      this.addPart(rec, mesh, 6000);
    }

    this.addTrees(rec, cell.farTrees, this.gFarTree, this.mFarTree, PROPS.farTreeRadius + PROPS.structureCell);
    for (const p of rec.parts) p.obj.updateMatrix();
  }

  private buildForest(rec: CellRec, cell: ForestCell): void {
    this.callbacks.onForest?.(cell);
    if (cell.trees.length === 0) return;
    this.newGroup(rec);
    rec.trees = new Map();
    this.addTrees(rec, cell.trees, this.gTree, this.mTree, Infinity, true);
    this.stats.trees += cell.trees.length / TREE_STRIDE;
    // Trees felled before this cell came in: stumps from the start.
    for (const [key, t] of rec.trees) if (this.callbacks.isFelled?.(key)) this.toStump(rec, t);
  }

  /** A tree came down: draw its stump, and (if `fall`) the tree toppling the way (dx, dz). */
  fellTree(key: string, x: number, z: number, dx: number, dz: number, fall: boolean): void {
    const C = PROPS.forestCell;
    const rec = this.forests.get(Math.floor(x / C) + ',' + Math.floor(z / C));
    const t = rec?.trees?.get(key);
    if (!rec || !t || t.mesh.userData.down?.has(t.i)) return;
    this.toStump(rec, t);
    if (fall) this.startFall(rec.x0 + t.x, t.y, rec.z0 + t.z, t, dx, dz);
  }

  private toStump(rec: CellRec, t: TreeInstance): void {
    const down: Set<number> = t.mesh.userData.down ?? (t.mesh.userData.down = new Set<number>());
    if (down.has(t.i)) return;
    down.add(t.i);
    t.mesh.setMatrixAt(t.i, ZERO);
    t.mesh.instanceMatrix.needsUpdate = true;
    if (t.slot) this.near.remove(t.slot);
    if (!rec.stumps) {
      const m = this.instanced(rec, this.gStump, this.mStump, rec.trees!.size, false);
      m.count = 0;
      m.castShadow = true;
      m.customDepthMaterial = this.dProp;
      this.addPart(rec, m, 900);
      m.updateMatrix();
      rec.stumps = m;
    }
    const st = rec.stumps;
    st.setMatrixAt(st.count++, compose(t.x, t.y, t.z, t.yaw * 3.1, t.s * (0.8 + 0.3 * t.type), t.s, t.s * (0.8 + 0.3 * t.type)));
    st.instanceMatrix.needsUpdate = true;
    st.computeBoundingSphere();
  }

  private startFall(x: number, y: number, z: number, t: TreeInstance, dx: number, dz: number): void {
    if (!this.fallMeshes.length) {
      for (let type = 0; type < this.near.geometry.length; type++) {
        const m = new THREE.InstancedMesh(this.near.geometry[type], this.near.fallMaterial, MAX_FALLING);
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        m.frustumCulled = false;
        m.castShadow = true;
        for (let i = 0; i < MAX_FALLING; i++) {
          m.setMatrixAt(i, ZERO);
          m.setColorAt(i, _c.setRGB(1, 1, 1));
          this.fallFree[type].push(i);
        }
        this.engine.scene.add(m);
        this.fallMeshes.push(m);
      }
    }
    let slot = this.fallFree[t.species].pop();
    if (slot === undefined) {
      // All in use: the oldest of this type makes way.
      const k = this.falling.findIndex((f) => f.type === t.species);
      slot = this.falling[k].slot;
      this.falling.splice(k, 1);
    }
    const l = Math.hypot(dx, dz) || 1;
    this.falling.push({ type: t.species, slot, x, y, z, yaw: t.yaw, s: t.s, sy: t.sy, dx: dx / l, dz: dz / l, age: 0 });
  }

  private readonly fq = new THREE.Quaternion();
  private readonly fq2 = new THREE.Quaternion();
  private readonly fAxis = new THREE.Vector3();

  /** Topple, lie, then sink the felled trees. */
  private updateFalling(): void {
    const now = performance.now() / 1000;
    const dt = Math.min(0.1, this.lastFallAt ? now - this.lastFallAt : 0);
    this.lastFallAt = now;
    if (!this.falling.length) return;
    const o = this.engine.origin;
    for (let k = this.falling.length - 1; k >= 0; k--) {
      const f = this.falling[k];
      f.age += dt;
      const mesh = this.fallMeshes[f.type];
      if (f.age > FALL_T + LIE_T + SINK_T) {
        mesh.setMatrixAt(f.slot, ZERO);
        this.fallFree[f.type].push(f.slot);
        this.falling.splice(k, 1);
        continue;
      }
      // Slow to start, quickening as it goes, a small bounce as it lands.
      const u = Math.min(1, f.age / FALL_T);
      let a = (Math.PI / 2 - 0.06) * u * u;
      if (f.age > FALL_T) a -= 0.06 * Math.exp(-(f.age - FALL_T) * 6) * Math.sin((f.age - FALL_T) * 18);
      const sink = f.age > FALL_T + LIE_T ? ((f.age - FALL_T - LIE_T) / SINK_T) * 3 * f.s : 0;
      // Over about the axis across the fall, at the foot of the trunk.
      this.fAxis.set(f.dz, 0, -f.dx);
      this.fq.setFromAxisAngle(this.fAxis, a);
      this.fq2.setFromAxisAngle(_up, f.yaw);
      this.fq.multiply(this.fq2);
      _m.compose(_p.set(f.x - o.x, f.y - sink, f.z - o.z), this.fq, _s.set(f.s, f.sy, f.s));
      mesh.setMatrixAt(f.slot, _m);
    }
    for (const m of this.fallMeshes) m.instanceMatrix.needsUpdate = true;
  }

  private addTrees(rec: CellRec, trees: Float32Array, geos: THREE.BufferGeometry[], mat: THREE.Material, maxDist: number, track = false): void {
    const total = trees.length / TREE_STRIDE;
    if (total === 0) return;
    const place = (add?: (x: number, y: number, z: number, m: THREE.Matrix4, c: THREE.Color, species: number) => BlockSlot) => {
      for (let type = 0; type < 2; type++) {
        let count = 0;
        for (let i = 0; i < total; i++) if (trees[i * TREE_STRIDE + 4] === type) count++;
        if (count === 0) continue;
        const mesh = this.instanced(rec, geos[type], mat, count, false);
        let k = 0;
        for (let i = 0; i < total; i++) {
          const o = i * TREE_STRIDE;
          if (trees[o + 4] !== type) continue;
          const s = trees[o + 3];
          const r = (trees[o] * 12.9898 + trees[o + 2] * 78.233) % 6.283;
          const sy = s * (0.9 + 0.2 * Math.abs(Math.sin(r * 3)));
          const m = compose(trees[o], trees[o + 1], trees[o + 2], r, s, sy, s);
          // Each tree its own green; a few on the turn.
          const v = 0.78 + 0.34 * Math.abs(Math.sin(r * 7.1)), dry = type === 0 && Math.sin(r * 31) > 0.985 ? 1 : 0;
          _c.setRGB(v * (1 + 0.08 * Math.sin(r * 5) + 0.4 * dry), v * (1 + 0.05 * dry), v * (0.92 - 0.3 * dry));
          mesh.setMatrixAt(k, m);
          mesh.setColorAt(k, _c);
          if (add) {
            const species = TreeLod.species(type === 1, trees[o + 5], trees[o + 6]);
            const slot = add(trees[o], trees[o + 1], trees[o + 2], m, _c, species);
            rec.trees!.set(`${trees[o + 5]},${trees[o + 6]}`, { mesh, i: k, x: trees[o], y: trees[o + 1], z: trees[o + 2], yaw: r, s, sy, type, species, slot });
          }
          k++;
        }
        mesh.castShadow = !!add;
        if (add) mesh.customDepthMaterial = this.mTreeDepth;
        this.addPart(rec, mesh, maxDist);
      }
    };
    if (track) rec.blocks = this.near.addCell(rec.x0, rec.z0, total, place);
    else place();
  }

  private refreshVisibility(): void {
    const cam = this.cam, C = PROPS.structureCell;
    const nightOn = this.night.value > 0.03;
    for (const rec of this.structures.values()) {
      if (!rec.group) continue;
      const d = Math.max(0, Math.hypot(rec.x0 + C / 2 - cam.x, rec.z0 + C / 2 - cam.z) - C * 0.71);
      for (const p of rec.parts) p.obj.visible = d < p.maxDist && (!p.night || nightOn);
    }
  }

  /** Remember which instance stands where; if it has already lost its top or fallen, show that at once. */
  private trackBuilding(rec: CellRec, x: number, z: number, mesh: THREE.InstancedMesh, i: number): void {
    const k = spot(x, z);
    const map = rec.buildings ?? (rec.buildings = new Map());
    let list = map.get(k);
    if (!list) map.set(k, (list = []));
    const m = new THREE.Matrix4();
    mesh.getMatrixAt(i, m);
    list.push({ mesh, i, m });
    if (this.fallen.get(rec.key)?.has(k)) mesh.setMatrixAt(i, ZERO);
    else {
      const cut = this.cuts.get(rec.key)?.get(k);
      if (cut !== undefined) this.applyCut(list, cut);
    }
  }

  private standing(cell: string, x: number, z: number): Tracked[] | undefined {
    return this.structures.get(cell)?.buildings?.get(spot(x, z));
  }

  /** Open a building's doors and windows on this many storeys (0 shuts them): its inside is drawn by InteriorView. */
  openBuilding(cell: string, x: number, z: number, storeys: number): void {
    // The body, not the crown on top of it.
    const t = this.standing(cell, x, z)?.reduce((a, b) => (b.m.elements[13] < a.m.elements[13] ? b : a));
    const at = t?.mesh.geometry.getAttribute('aOpen') as THREE.InstancedBufferAttribute | undefined;
    if (!t || !at) return;
    at.setX(t.i, storeys);
    at.needsUpdate = true;
  }

  /** How far into the night it is, for other things that light up. */
  get nightUniform(): { value: number } {
    return this.night;
  }

  /** A building came down: stop drawing it (its rubble is drawn elsewhere). `x`, `z` are cell-relative. */
  hideBuilding(cell: string, x: number, z: number): void {
    let set = this.fallen.get(cell);
    if (!set) this.fallen.set(cell, (set = new Set()));
    set.add(spot(x, z));
    for (const t of this.standing(cell, x, z) ?? []) {
      t.mesh.setMatrixAt(t.i, ZERO);
      t.mesh.instanceMatrix.needsUpdate = true;
      t.mesh.computeBoundingSphere();
    }
  }

  /** The top of a building is gone: what is left stands `height` metres over the ground. */
  cutBuilding(cell: string, x: number, z: number, height: number): void {
    let map = this.cuts.get(cell);
    if (!map) this.cuts.set(cell, (map = new Map()));
    map.set(spot(x, z), height);
    const list = this.standing(cell, x, z);
    if (list) this.applyCut(list, height);
  }

  private applyCut(list: Tracked[], height: number): void {
    const base = Math.min(...list.map((t) => t.m.elements[13]));
    for (const t of list) {
      const e = t.m.elements;
      if (e[13] > base + 1) t.mesh.setMatrixAt(t.i, ZERO);
      else {
        // The body's box starts 0.6 m under the ground.
        const k = (height + 0.6) / Math.hypot(e[4], e[5], e[6]);
        e[4] *= k; e[5] *= k; e[6] *= k;
        t.mesh.setMatrixAt(t.i, t.m);
      }
      t.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Coming down: drawn `drop` metres into the ground and leaning `tilt` radians about the axis (ax, az). */
  sinkBuilding(cell: string, x: number, z: number, drop: number, ax: number, az: number, tilt: number): void {
    const list = this.standing(cell, x, z);
    if (!list?.length) return;
    const e = list[0].m.elements;
    _pivot.makeTranslation(e[12], e[13] - drop, e[14]).multiply(_turn.makeRotationAxis(_axis.set(ax, 0, az), tilt)).multiply(_turn.makeTranslation(-e[12], -e[13], -e[14]));
    for (const t of list) {
      if (this.cuts.get(cell)?.has(spot(x, z)) && t.m.elements[13] > e[13] + 1) continue;
      t.mesh.setMatrixAt(t.i, _turn.multiplyMatrices(_pivot, t.m));
      t.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  private disposeCell(rec: CellRec, structures: boolean): void {
    if (rec.job) rec.job.cancel();
    if (structures) this.callbacks.onRemove(rec.key);
    else if (rec.ready) this.callbacks.onForestRemove?.(rec.cx, rec.cz);
    if (rec.group) this.group.remove(rec.group);
    for (const d of rec.disposables) d.dispose();
    rec.disposables.length = 0;
    rec.parts.length = 0;
    rec.group = null;
    rec.buildings = undefined;
    if (rec.blocks) this.near.removeCell(rec.blocks);
    rec.blocks = undefined;
    rec.trees = undefined;
    rec.stumps = undefined;
  }

  dispose(): void {
    for (const r of this.structures.values()) this.disposeCell(r, true);
    for (const r of this.forests.values()) this.disposeCell(r, false);
    this.structures.clear();
    this.forests.clear();
    this.near.dispose();
    this.engine.scene.remove(this.group);
  }
}
