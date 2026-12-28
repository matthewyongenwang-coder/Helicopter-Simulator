import type { GroundShade } from './groundShade';
import { mapSurface } from './surface';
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

const WALLS = [0xb7ab96, 0xc4c1b5, 0x98887b, 0x879194, 0x885445, 0xac8e73, 0xbab59c].map((c) => new THREE.Color(c));
const ROOFS = [0x814938, 0x484747, 0x594b42, 0x48515b, 0x624038].map((c) => new THREE.Color(c));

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
  private mRibbon: THREE.MeshLambertMaterial | THREE.MeshStandardMaterial;
  private mPad: THREE.MeshLambertMaterial | THREE.MeshStandardMaterial;
  private mProp = nukeProof(new THREE.MeshLambertMaterial({ vertexColors: true }), Warp.Topple);
  /** Shadows of what a nuclear burst has flattened lie as flat as it does. */
  private dBuilding = nukeDepth(Warp.Building);
  private dHouse = new THREE.MeshDepthMaterial();
  private dProp = nukeDepth(Warp.Topple);
  private mRotor: THREE.MeshLambertMaterial;
  private mTree: THREE.MeshLambertMaterial;
  private mFarTree: THREE.MeshLambertMaterial;
  private mWire = nukeProof(new THREE.LineBasicMaterial({ color: 0x1c1e20, transparent: true, opacity: 0.85 }), Warp.Wire);
  private mGlow: THREE.ShaderMaterial;
  private padTex = helipadTexture();

  constructor(private engine: Engine, private pool: WorkerPool, private callbacks: PropCallbacks, private shade: GroundShade) {
    const night = this.night, time = engine.timeUniform;
    const q = engine.quality;

    // Buildings: one box per building, facades drawn by the shader. Physically based,
    // so curtain-wall glass reflects the sky and catches the sun.
    this.mBuilding = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
    this.mBuilding.onBeforeCompile = (sh) => {
      sh.uniforms.uNight = night;
      sh.uniforms.uEmission = engine.hdrGain;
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
        .replace('#include <common>', `#include <common>\nuniform float uNight, uEmission;\nvarying vec3 vLocal;\nvarying vec3 vSize;\nvarying vec3 vFaceN;\nvarying vec2 vStyle;\n${OPEN_GLSL}${HASH_GLSL}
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
              // Recessed flat roof, seams in the membrane and a raised coping.
              vec2 e = vSize.xz * 0.5 - abs(vLocal.xz);
              float edge = min(e.x, e.y), px = max(0.01, max(fwidth(vLocal.x), fwidth(vLocal.z)));
              float rim = 1.0 - smoothstep(0.38 - px, 0.38 + px, edge);
              vec2 roll = vLocal.xz / vec2(2.4, 5.5);
              float membrane = hash12(floor(roll) + vStyle.y);
              float seam = min(fract(roll.x), fract(roll.y));
              col = mix(vec3(0.245, 0.25, 0.255), vec3(0.53, 0.505, 0.46), hb);
              col *= (0.94 + 0.11 * membrane) * mix(0.83, 1.0, smoothstep(0.0, 0.04, seam));
              col *= mix(0.45, 1.0, smoothstep(0.4, 1.8, edge));
              col = mix(col, wall * 1.1, rim);
              // Set the mechanical grilles into one side, leaving the centre for pads.
              vec2 size = vSize.xz;
              vec2 roof = vLocal.xz * vec2(hb < 0.5 ? -1.0 : 1.0, hb2 < 0.5 ? -1.0 : 1.0);
              if (size.y > size.x) { size = size.yx; roof = roof.yx; }
              vec2 local = roof + size * 0.5 - vec2(2.0 + hb * 2.0, 2.0);
              float count = clamp(floor((size.x - 6.0) / 2.6), 1.0, 2.0 + floor(hb2 * 3.0));
              vec2 span = vec2(count * 2.6, 2.2);
              vec2 dist = abs(local - span * 0.5) - span * 0.5;
              float box = max(dist.x, dist.y);
              if (hb2 > 0.13 && size.y > 9.0 && box < 1.5) {
                vec2 cell = vec2(mod(local.x, 2.6) - 1.3, local.y - 1.1);
                float radius = length(cell);
                float grille = 1.0 - smoothstep(0.72 - px, 0.72 + px, radius);
                float hub = 1.0 - smoothstep(0.12, 0.24, radius);
                float fin = (0.5 + 0.5 * cos(cell.y * 46.0)) * (1.0 - smoothstep(0.03, 0.12, px));
                vec3 unit = mix(vec3(0.66, 0.67, 0.65), vec3(0.14 + 0.18 * fin + 0.29 * hub), grille);
                unit *= 0.64 + 0.36 * smoothstep(0.01, 0.14, 1.3 - abs(cell.x));
                col *= 0.46 + 0.54 * smoothstep(0.0, 1.35, box);
                col = mix(col, unit, 1.0 - smoothstep(-px, px, box));
              }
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
              // Glazing reflects the sky via the PBR environment. Vary transmission
              // with view angle and a broken skyline to suggest the block opposite.
              vec3 eye = normalize(vViewPosition);
              vec3 refl = (vec4(reflect(-eye, normalize(vNormal)), 0.0) * viewMatrix).xyz;
              float lateral = abs(vFaceN.x) > 0.5 ? refl.z : refl.x;
              float az = lateral * 4.0 + uv.x * 0.032;
              float skyline = hash12(vec2(floor(az), vStyle.y)) * 0.51 - 0.15;
              float sky = smoothstep(skyline - 0.035, skyline + 0.035, refl.y + y * 0.004);
              float resolved = 1.0 - smoothstep(0.06, 0.32, max(w.x, w.y));
              vec3 tint = hb < 0.3 ? vec3(0.31, 0.412, 0.48) : hb < 0.55 ? vec3(0.268, 0.397, 0.408)
                : hb < 0.78 ? vec3(0.44, 0.37, 0.31) : vec3(0.45, 0.49, 0.52);
              tint *= mix(0.66, 1.18, sky) * (1.0 + (ph - 0.5) * 0.35 * resolved);
              vec3 pane = mix(vec3(0.115, 0.15, 0.17), vec3(0.29, 0.36, 0.39), sky * 0.7 + ph * 0.3);
              vec3 glass = mix(pane, tint, glassy * (1.0 - ground * 0.5));
              float blind = step(0.74, ph) * smoothstep(0.14 + fract(ph * 13.0) * 0.5, 0.77, f.y) * resolved;
              glass = mix(glass, vec3(0.51, 0.485, 0.44), blind * 0.76);
              vec3 solid = mix(wall, mix(vec3(0.12, 0.15, 0.18), vec3(0.30, 0.34, 0.36), hb2), glassy);
              solid *= 0.87 + 0.14 * hash12(vec2(floor(uv.x * 1.2), vStyle.y));
              solid = mix(solid, wall * 0.66, cap);
              // Recess the bays between vertical piers and the bands at the slab edges.
              float slab = bBand(f.y, 0.825, 0.91, w.y);
              float shadow = bBand(f.y, 0.69, 0.825, w.y);
              float bay = abs(fract(g.x / 3.0 + 0.5) - 0.5) * 3.0;
              float pier = 1.0 - smoothstep(0.085 - w.x, 0.12 + w.x, bay);
              float structure = mix(0.25 + 0.7 * tower, 1.0, glassy) * (1.0 - ground) * resolved;
              vec3 trim = mix(vec3(0.22, 0.235, 0.24), vec3(0.75, 0.74, 0.7), smoothstep(0.24, 0.63, hb2));
              float frameMask = max(slab * (0.52 + 0.47 * hb), pier * (0.4 + 0.55 * hb2)) * structure;
              // Brick courses read only within a few metres of the wall.
              if (abs(style - 2.0) < 0.5 && w.y < 0.025) {
                vec2 brick = uv / vec2(0.38, 0.135);
                brick.x += 0.5 * mod(floor(brick.y), 2.0);
                vec2 mortar = smoothstep(vec2(0.0), vec2(0.09, 0.16), fract(brick));
                solid *= 0.88 + 0.22 * hash12(floor(brick));
                solid = mix(solid, vec3(0.55, 0.5, 0.45), 0.65 * (1.0 - mortar.x * mortar.y) * (1.0 - smoothstep(0.006, 0.025, w.y)));
              }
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
              col *= 1.0 - structure * (0.34 * shadow + 0.25 * bBand(bay, 0.12, 0.23, w.x));
              col = mix(col, trim, frameMask);
              amt *= (1.0 - frameMask) * (1.0 - blind * 0.57);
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
              bMetal = mix(glassy * 0.28, mix(0.38, 0.75, glassy), amt);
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
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += bLamp * bLit * uEmission + diffuseColor.rgb * vec3(1.0, 0.66, 0.36) * bStreet * uNight * 0.3;');
    };

    nukeProof(this.mBuilding, Warp.Building);

    // Houses: walls and roof coloured per instance.
    this.mHouse = new THREE.MeshLambertMaterial({ color: 0xffffff });
    // Render the same chimney in the surface and shadow passes.
    const houseVertex = (source: string) => source
      .replace('#include <common>', `#include <common>
        attribute vec3 aWall, aRoof;
        attribute float part;
        bool turnFlue() { return part > 2.5 && fract(aWall.g * 17.1 + aRoof.b * 31.0) > 0.64; }`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        if (turnFlue()) objectNormal.xz *= -1.0;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        if (turnFlue()) transformed.xz *= -1.0;
        if (part > 2.5 && fract(aWall.g * 17.1 + aRoof.b * 31.0) < 0.28) transformed *= 0.0;`);
    this.dHouse.onBeforeCompile = (sh) => { sh.vertexShader = houseVertex(sh.vertexShader); };
    nukeProof(this.dHouse, Warp.Building);
    this.mHouse.onBeforeCompile = (sh) => {
      sh.uniforms.uNight = night;
      sh.uniforms.uEmission = engine.hdrGain;
      sh.vertexShader = houseVertex(sh.vertexShader)
        .replace('#include <common>', `#include <common>
          attribute float aOpen;
          varying float vOpen, vPart;
          varying vec3 vHouse, vLocal, vSize, vFaceN;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vHouse = mix(aWall, aRoof, min(1.0, part));
          vPart = part;
          vOpen = aOpen;
          vSize = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
          vLocal = position * vSize;
          vFaceN = normal;`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform float uNight, uEmission;\nvarying vec3 vHouse;\nvarying float vPart;\nvarying vec3 vLocal;\nvarying vec3 vSize;\nvarying vec3 vFaceN;\n${OPEN_GLSL}${HASH_GLSL}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          float hLit = 0.0;
          diffuseColor.rgb = vHouse;
          if (vPart < 0.5) {
            bool front = abs(vFaceN.z) > 0.5;
            float u = front ? vLocal.x : vLocal.z, y = vLocal.y - 0.4, H = vSize.y - 0.4;
            float half_ = (front ? vSize.x : vSize.z) * 0.5;
            float px = max(fwidth(u), fwidth(y));
            float near = 1.0 - smoothstep(0.42, 1.25, px);
            float eaves = H + (front ? 0.0 : 0.62 * vSize.y * (1.0 - abs(u) / half_));
            diffuseColor.rgb *= mix(0.36, 1.0, smoothstep(0.0, 1.35, eaves - y));
            // Shadow lines below clapboard, stone footings and corner trim.
            float siding = fract(y * 4.2);
            diffuseColor.rgb *= 1.0 + (siding - 0.5) * 0.42 * (1.0 - smoothstep(0.04, 0.17, px));
            diffuseColor.rgb *= 1.0 - 0.39 * (1.0 - smoothstep(0.04, 0.32, y));
            diffuseColor.rgb *= 1.0 - 0.3 * (1.0 - smoothstep(0.06, 0.17, half_ - abs(u)));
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
            diffuseColor.rgb *= mix(0.58, 1.0, smoothstep(-0.1, 0.9, y));
          } else if (vPart < 1.5) {
            // Offset tile courses and weathering down the slope, prefiltered from the air.
            vec2 tile = vec2(vLocal.x * 2.6, length(vec2(vLocal.z, vSize.y * 1.62 - vLocal.y)) * 2.9);
            vec2 fw = fwidth(tile);
            tile.x += 0.5 * mod(floor(tile.y), 2.0);
            float row = fract(tile.y);
            float seam = smoothstep(0.02, 0.12, fract(tile.x));
            float grain = hash12(floor(tile));
            float shingle = (0.82 + 0.4 * grain) * (0.75 + 0.47 * row) * (0.73 + 0.27 * seam);
            float streak = hash12(vec2(floor(tile.x * 0.28), floor(tile.y * 0.14)));
            diffuseColor.rgb *= mix(shingle, 0.96, smoothstep(0.25, 1.15, max(fw.x, fw.y))) * (0.86 + 0.28 * streak);
            diffuseColor.rgb *= 1.0 + 0.42 * (1.0 - smoothstep(0.05, 0.18, abs(vLocal.z)));
          } else if (vPart < 2.5) {
            diffuseColor.rgb = vec3(0.045, 0.039, 0.034);
          } else {
            diffuseColor.rgb = vLocal.y > vSize.y * 1.56 ? vec3(0.055) : vec3(0.205, 0.098, 0.06);
          }`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.74, 0.42) * (0.03 * uNight * (1.0 - vPart) + 0.68 * hLit * uEmission);');
    };

    nukeProof(this.mHouse, Warp.Building);

    // Roads and streets: asphalt with painted lines.
    const Paving = q.postfx ? THREE.MeshStandardMaterial : THREE.MeshLambertMaterial;
    this.mRibbon = new Paving({ color: 0xffffff, side: THREE.DoubleSide });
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
          float wheelTrack = 0.0;
          {
            float across = vRoad.x, along = vRoad.y, kind = vRoad.z;
            float width = kind < 0.5 ? 9.0 : kind < 1.5 ? 8.4 : 17.0;
            // Weathered asphalt, patched here and there, and polished darker along the wheel tracks.
            vec3 col = kind < 0.5 ? vec3(0.05, 0.05, 0.048) : kind < 1.5 ? vec3(0.056, 0.056, 0.054) : vec3(0.045, 0.045, 0.044);
            col *= 0.84 + 0.3 * hash12(vec2(floor(along / 9.0), kind + floor(across * 2.0)));
            float lane = kind < 1.5 ? abs(fract(across * 2.0) - 0.5) : abs(fract(across * 4.0) - 0.5);
            wheelTrack = 1.0 - smoothstep(0.025, 0.13, abs(lane - 0.25));
            col *= 1.0 - 0.14 * wheelTrack;
            float lw = 0.16 / width;
            float dash = step(0.5, fract(along / 12.0));
            float c = abs(across - 0.5);
            float white = 0.0, yellow = 0.0;
            if (kind < 0.5) {
              white = step(c, lw) * dash * 0.82;
              float curb = smoothstep(0.365, 0.4, c);
              float joints = smoothstep(0.0, 0.06, fract(along / 2.4));
              col *= 1.0 - 0.6 * (1.0 - smoothstep(0.0, 0.035, abs(c - 0.365)));
              col = mix(col, vec3(0.22, 0.21, 0.198) * (0.76 + 0.24 * joints), curb);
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
        )
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
          roughnessFactor = 0.96 - 0.13 * wheelTrack;`);
    };

    mapSurface(engine, this.mRibbon);
    nukeProof(this.mRibbon, Warp.Flat);

    this.mPad = new Paving({ map: this.padTex });
    mapSurface(engine, this.mPad);
    nukeProof(this.mPad, Warp.Flat);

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
            // Use instance-local coordinates so a world rebase never moves the leaves.
            vLeafP = position + vec3(instanceMatrix[3].x * 0.37, 0.0, instanceMatrix[3].z * 0.29);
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
            float pockets = smoothstep(0.18, 0.7, lA.a * 0.7 + lB.g * 0.3);
            diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.34, 0.44, 0.62), vec3(1.12, 1.08, 0.91), pockets), vLeaf);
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
    this.shade.update(x, z, this.engine.origin, this.drawGroundShade);
  }

  private drawGroundShade = () => {
    const shade = this.shade;
    for (const rec of this.structures.values()) {
      if (!rec.buildings || !shade.intersects(rec.x0, rec.z0, PROPS.structureCell)) continue;
      for (const [key, pieces] of rec.buildings) {
        if (!this.fallen.get(rec.key)?.has(key)) shade.building(rec.x0, rec.z0, pieces[0].m);
      }
    }
    for (const rec of this.forests.values()) {
      if (!rec.trees || !shade.intersects(rec.x0, rec.z0, PROPS.forestCell)) continue;
      for (const t of rec.trees.values()) {
        if (!t.mesh.userData.down?.has(t.i)) shade.tree(rec.x0 + t.x, rec.z0 + t.z, t.s);
      }
    }
  };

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
    if (this.shade.intersects(rec.x0, rec.z0, PROPS.structureCell)) this.shade.dirty = true;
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
      mesh.customDepthMaterial = this.dHouse;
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
      // Rural strips and city streets have opposite winding. Use the actual
      // grade and winding so DoubleSide always lights the top of the road.
      geo.computeVertexNormals();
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
    if (this.shade.intersects(rec.x0, rec.z0, PROPS.forestCell)) this.shade.dirty = true;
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
    this.shade.dirty = true;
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
          const v = 0.66 + 0.46 * Math.abs(Math.sin(r * 7.1)), dry = type === 0 && Math.sin(r * 31) > 0.985 ? 1 : 0;
          const cool = Math.sin(r * 5);
          _c.setRGB(v * (0.97 - 0.17 * cool + 0.74 * dry), v * (0.92 - 0.08 * dry), v * (1.05 + 0.16 * cool - 0.65 * dry));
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
    this.shade.dirty = true;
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
    this.dHouse.dispose();
    this.engine.scene.remove(this.group);
  }
}
