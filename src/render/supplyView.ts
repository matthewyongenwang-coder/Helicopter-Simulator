import { mapSurface } from './surface';
import * as THREE from 'three';
import { GARAGE, SUPPLY } from '../data/weapons';
import type { Resupply } from '../game/resupply';
import { localToWorld } from '../world/compounds';
import type { SupplySite, SupplyStyle } from '../world/supply';
import type { Engine } from './engine';
import { merge, paint } from './ordnance';

/**
 * What a supply point looks like. Every one is marked in green, with a mast whose
 * green beacon blinks so it can be picked out from a distance:
 *
 *   field    (helicopters) a painted apron in a field, crates, fuel bladders, a tent
 *   runway   (jets) a green box painted over a runway end, a bowser and munitions beside it
 *   garage   (ground) a motor pool: a concrete apron with marked bays before a four-door shed
 *   fuel     (ground) a fuel point: a smaller apron, tanks on cradles and a pump island
 *
 * Helipads ('heliport') are drawn with the other structures and get nothing extra.
 */

const C = {
  crate: 0x5c5a36,
  crateLight: 0x7a7046,
  ammo: 0x40492e,
  bladder: 0x1f2320,
  tent: 0x6b6f4c,
  metal: 0x5c6064,
  pallet: 0x8a6a45,
  sock: 0xff7a1a,
  wall: 0x7d7f74,
  wallDark: 0x5f6258,
  roof: 0x4a4d4f,
  door: 0x8e9590,
  doorFrame: 0x2f3234,
  stripe: 0xf2c230,
  tank: 0x8c9488,
  cradle: 0x3a3d3f,
  bowser: 0x55603f,
  cab: 0x4a5436,
  tyre: 0x1c1d1e,
  bomb: 0x6b6e5a,
  drum: 0x3f5a3a,
};

type At = (lx: number, lz: number) => { x: number; y: number; z: number };

const box = (w: number, h: number, d: number, x: number, y: number, z: number, col: number, ry = 0) =>
  paint(new THREE.BoxGeometry(w, h, d).rotateY(ry).translate(x, y + h / 2, z), col);

/** A cylinder lying along the site's z axis (rotated by `ry`), centred at (x, y, z). */
const lying = (r: number, len: number, x: number, y: number, z: number, col: number, ry: number, seg = 14) =>
  paint(new THREE.CylinderGeometry(r, r, len, seg).rotateX(Math.PI / 2).rotateY(ry).translate(x, y, z), col);

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

function texture(c: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Concrete with a little mottling and expansion joints, over the whole canvas. */
export function concrete(g: CanvasRenderingContext2D, w: number, h: number, base: string, joints = true): void {
  g.fillStyle = base;
  g.fillRect(0, 0, w, h);
  for (let k = 0; k < 900; k++) {
    const x = (k * 97.13) % w, y = (k * 53.71 + (k % 7) * 31) % h;
    g.fillStyle = k % 3 ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.05)';
    g.fillRect(x, y, 3 + (k % 5), 2 + (k % 4));
  }
  if (!joints) return;
  g.strokeStyle = 'rgba(0,0,0,0.16)';
  g.lineWidth = 2;
  for (let x = 0; x <= w; x += w / 8) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, h);
    g.stroke();
  }
  for (let y = 0; y <= h; y += h / 4) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    g.stroke();
  }
}

/** Helicopter field: a light pad, a green ring, a white-edged green cross. Transparent outside the disc. */
function fieldTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(256, 256);
  g.clearRect(0, 0, 256, 256);
  g.fillStyle = '#7d7a70';
  g.beginPath();
  g.arc(128, 128, 126, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = '#3fcf62';
  g.lineWidth = 12;
  g.beginPath();
  g.arc(128, 128, 112, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = '#f2f2ee';
  g.fillRect(110, 52, 36, 152);
  g.fillRect(52, 110, 152, 36);
  g.fillStyle = '#3fcf62';
  g.fillRect(116, 58, 24, 140);
  g.fillRect(58, 116, 140, 24);
  return texture(c);
}

/**
 * Motor pool apron, wide along the shed. The bottom of the canvas (v = 1) is the shed
 * side: five bays marked in yellow, a green cross in each bay's mouth, a green border.
 */
function garageTexture(): THREE.CanvasTexture {
  const W = 512, H = Math.round((512 * GARAGE.apronHalfD) / GARAGE.apronHalfW);
  const [c, g] = canvas(W, H);
  concrete(g, W, H, '#8b8a84');
  g.strokeStyle = '#3fcf62';
  g.lineWidth = 9;
  g.strokeRect(8, 8, W - 16, H - 16);
  g.fillStyle = '#f2c230';
  for (let k = 1; k < 5; k++) g.fillRect((k * W) / 5 - 3, H * 0.45, 6, H * 0.55 - 14);
  g.fillStyle = '#3fcf62';
  for (let k = 0; k < 5; k++) {
    const cx = ((k + 0.5) * W) / 5, cy = H * 0.3;
    g.fillRect(cx - 14, cy - 4, 28, 8);
    g.fillRect(cx - 4, cy - 14, 8, 28);
  }
  return texture(c);
}

/** Fuel point apron: concrete, a green ring with a fuel drop in it, hatched kerbs. */
function fuelTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(256, 256);
  concrete(g, 256, 256, '#86857d');
  g.strokeStyle = '#3fcf62';
  g.lineWidth = 10;
  g.beginPath();
  g.arc(128, 128, 100, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = '#3fcf62';
  g.beginPath();
  g.moveTo(128, 70);
  g.bezierCurveTo(150, 110, 168, 130, 168, 150);
  g.arc(128, 150, 40, 0, Math.PI, false);
  g.bezierCurveTo(88, 130, 106, 110, 128, 70);
  g.fill();
  g.fillStyle = '#f2c230';
  for (let k = 0; k < 16; k++) {
    g.fillRect(k * 16, 0, 8, 6);
    g.fillRect(k * 16, 250, 8, 6);
  }
  return texture(c);
}

/** Arming pad over a runway end: a green box with chevrons pointing down the runway. Transparent inside. */
function armTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(128, 512);
  g.clearRect(0, 0, 128, 512);
  g.strokeStyle = '#3fcf62';
  g.lineWidth = 8;
  g.strokeRect(6, 6, 116, 500);
  g.fillStyle = 'rgba(63,207,98,0.9)';
  for (const y of [70, 130, 190]) {
    g.beginPath();
    g.moveTo(20, y + 30);
    g.lineTo(64, y);
    g.lineTo(108, y + 30);
    g.lineTo(108, y + 44);
    g.lineTo(64, y + 14);
    g.lineTo(20, y + 44);
    g.closePath();
    g.fill();
  }
  g.font = '700 44px system-ui, sans-serif';
  g.textAlign = 'center';
  g.fillStyle = '#3fcf62';
  g.fillText('ARM', 64, 380);
  return texture(c);
}

interface SiteView {
  site: SupplySite;
  group: THREE.Group;
  geos: THREE.BufferGeometry[];
}

type Drawn = 'field' | 'runway' | 'garage' | 'fuel';
const DRAWN: SupplyStyle[] = ['field', 'runway', 'garage', 'fuel'];

export class SupplyView {
  private views = new Map<string, SiteView>();
  private mats: Record<Drawn, THREE.MeshStandardMaterial> = {
    field: decal(fieldTexture(), true),
    runway: decal(armTexture(), true),
    garage: decal(garageTexture(), false),
    fuel: decal(fuelTexture(), false),
  };
  private propMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.05 });
  private beaconMat = new THREE.MeshBasicMaterial({ color: 0x30ff60, toneMapped: false, fog: false });
  private beaconGeo = new THREE.SphereGeometry(0.45, 12, 8);
  private time = 0;

  constructor(private engine: Engine, private supply: Resupply, private ground: (x: number, z: number) => number) {
    for (const mat of Object.values(this.mats)) mapSurface(engine, mat);
  }

  update(dt: number, camX: number, camZ: number): void {
    this.time += dt;
    const o = this.engine.origin;
    for (const s of this.supply.all) {
      if (!DRAWN.includes(s.style) || this.views.has(s.id)) continue;
      if (Math.hypot(s.x - camX, s.z - camZ) < SUPPLY.viewRange) this.views.set(s.id, this.build(s));
    }
    for (const [id, v] of this.views) {
      const s = v.site;
      if (Math.hypot(s.x - camX, s.z - camZ) > SUPPLY.viewRange + 1000) {
        this.engine.scene.remove(v.group);
        for (const g of v.geos) g.dispose();
        this.views.delete(id);
        continue;
      }
      v.group.position.set(s.x - o.x, 0, s.z - o.z);
    }
    // A short bright flash every 1.2 s, a dim glow between.
    const on = this.time % 1.2 < 0.18;
    this.beaconMat.color.setRGB(on ? 0.5 : 0.04, on ? 4 : 0.35, on ? 1 : 0.08);
  }

  private build(s: SupplySite): SiteView {
    const group = new THREE.Group();
    const geos: THREE.BufferGeometry[] = [];
    const g: THREE.BufferGeometry[] = [];
    /** A point in the site's frame (−z toward its front), as an offset from its centre, with the ground under it. */
    const at: At = (lx, lz) => {
      const [x, z] = localToWorld(0, 0, s.yaw, lx, lz);
      return { x, z, y: this.ground(s.x + x, s.z + z) - 0.05 };
    };
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, shadow = true) => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = shadow;
      m.receiveShadow = true;
      group.add(m);
      geos.push(geo);
    };
    const mast = (lx: number, lz: number, height = 10) => {
      const p = at(lx, lz);
      g.push(paint(new THREE.CylinderGeometry(0.12, 0.18, height, 6).translate(p.x, p.y + height / 2, p.z), C.metal));
      const beacon = new THREE.Mesh(this.beaconGeo, this.beaconMat);
      beacon.position.set(p.x, p.y + height + 0.3, p.z);
      group.add(beacon);
    };

    if (s.style === 'field') {
      add(this.drape(s, SUPPLY.apron, SUPPLY.apron, 0.06), this.mats.field, false);
      this.fieldProps(s, g, at);
      mast(Math.sin(5.9) * SUPPLY.propRing, Math.cos(5.9) * SUPPLY.propRing);
    } else if (s.style === 'runway') {
      // The runway is straight: one flat quad over it, just above the runway's own markings.
      // Tilted to the runway's grade: forward (−z) rises by `grade` a metre.
      const plane = new THREE.PlaneGeometry(38, 2 * s.r).rotateX(-Math.PI / 2).rotateX(Math.atan(s.grade ?? 0));
      add(plane.rotateY(s.yaw).translate(0, s.y + 0.2, 0), this.mats.runway, false);
      this.runwayProps(s, g, at);
      mast(38, 6, 8);
    } else if (s.style === 'garage') {
      add(this.drape(s, GARAGE.apronHalfW, GARAGE.apronHalfD, 0.08), this.mats.garage, false);
      this.garageBuilding(s, g, at);
      mast(GARAGE.apronHalfW + 4, -GARAGE.apronHalfD + 2, 9);
    } else {
      add(this.drape(s, 20, 20, 0.08), this.mats.fuel, false);
      this.fuelProps(s, g, at);
      mast(-24, -16, 8);
    }
    add(merge(g), this.propMat);
    this.engine.scene.add(group);
    return { site: s, group, geos };
  }

  /** Helicopter field: crate stacks, fuel bladders, a tent and a windsock outside the landing zone. */
  private fieldProps(s: SupplySite, g: THREE.BufferGeometry[], at: At): void {
    const ring = (angle: number, r: number) => at(Math.sin(angle) * r, Math.cos(angle) * r);
    const R = SUPPLY.propRing;
    for (const a of [0.2, 0.55, 2.4, 4.1]) {
      const p = ring(a, R + (a > 2 ? 2 : 0));
      const ry = s.yaw + a;
      g.push(box(3.2, 0.25, 2.4, p.x, p.y, p.z, C.pallet, ry));
      for (const [dx, dz] of [[-0.8, -0.55], [0.8, -0.55], [-0.8, 0.55], [0.8, 0.55]]) {
        const [ox, oz] = localToWorld(p.x, p.z, ry, dx, dz);
        g.push(box(1.45, 0.9, 1.0, ox, p.y + 0.25, oz, dx + dz > 0 ? C.crate : C.ammo, ry));
      }
      g.push(box(1.5, 0.8, 1.9, p.x, p.y + 1.15, p.z, C.crateLight, ry));
    }
    for (const a of [1.2, 1.55]) {
      const p = ring(a, R + 3);
      g.push(paint(new THREE.SphereGeometry(1, 16, 8).scale(3.4, 0.75, 2.2).rotateY(s.yaw + a).translate(p.x, p.y + 0.55, p.z), C.bladder));
    }
    {
      const p = ring(3.2, R + 4);
      // A ridge tent: a three-sided prism lying on one face.
      const tent = new THREE.CylinderGeometry(2.4, 2.4, 6, 3, 1).rotateZ(Math.PI / 2).rotateX(Math.PI / 6);
      g.push(paint(tent.rotateY(s.yaw + 3.2).translate(p.x, p.y + 1.2, p.z), C.tent));
    }
    {
      const p = ring(5.2, R + 1);
      g.push(paint(new THREE.CylinderGeometry(0.09, 0.12, 7, 6).translate(p.x, p.y + 3.5, p.z), C.metal));
      g.push(paint(new THREE.CylinderGeometry(0.35, 0.15, 2.2, 8, 1, true).rotateZ(Math.PI / 2).translate(p.x + 1.1, p.y + 6.6, p.z), C.sock));
    }
  }

  /** Beside the arming pad, off the runway's edge: a fuel bowser and trailers and pallets of munitions. */
  private runwayProps(s: SupplySite, g: THREE.BufferGeometry[], at: At): void {
    const ry = s.yaw;
    {
      const p = at(32, -18);
      const [cx, cz] = localToWorld(p.x, p.z, ry, 0, -3.6);
      g.push(box(2.5, 2.4, 2.2, cx, p.y + 0.6, cz, C.cab, ry));
      g.push(box(2.5, 0.5, 9.5, p.x, p.y + 0.5, p.z, C.cradle, ry));
      const [tx, tz] = localToWorld(p.x, p.z, ry, 0, 1.4);
      g.push(lying(1.2, 6.4, tx, p.y + 2.1, tz, C.bowser, ry));
      for (const dz of [-3.4, 0.6, 2.8]) {
        for (const dx of [-1.25, 1.25]) {
          const [wx, wz] = localToWorld(p.x, p.z, ry, dx, dz);
          g.push(paint(new THREE.CylinderGeometry(0.55, 0.55, 0.4, 12).rotateZ(Math.PI / 2).rotateY(ry).translate(wx, p.y + 0.55, wz), C.tyre));
        }
      }
    }
    for (const [lx, lz] of [[30, 6], [30, 14], [34, 22]] as const) {
      const p = at(lx, lz);
      g.push(box(2.6, 0.5, 4.2, p.x, p.y + 0.3, p.z, C.cradle, ry));
      for (const dx of [-0.6, 0.6]) {
        const [bx, bz] = localToWorld(p.x, p.z, ry, dx, 0);
        g.push(lying(0.26, 3.2, bx, p.y + 1.08, bz, C.bomb, ry, 10));
      }
    }
    for (const [lx, lz] of [[40, -6], [42, 4]] as const) {
      const p = at(lx, lz);
      g.push(box(3.2, 0.25, 2.4, p.x, p.y, p.z, C.pallet, ry));
      g.push(box(3.0, 1.1, 2.2, p.x, p.y + 0.25, p.z, C.ammo, ry));
      g.push(box(1.5, 0.8, 1.9, p.x, p.y + 1.35, p.z, C.crateLight, ry));
    }
  }

  /** The motor pool's shed behind the apron: four roll-up doors facing it, a roof, drums and crates. */
  private garageBuilding(s: SupplySite, g: THREE.BufferGeometry[], at: At): void {
    const W = GARAGE.apronHalfW, D = GARAGE.apronHalfD, B = GARAGE.buildingDepth, H = GARAGE.buildingHeight, ry = s.yaw;
    // On the lowest ground under it (the collider stands on the apron's level; see structures.ts).
    let base = Infinity;
    for (const lx of [-W, 0, W]) for (const lz of [D, D + B]) base = Math.min(base, at(lx, lz).y);
    base = Math.min(base, s.y);
    const [cx, cz] = localToWorld(0, 0, ry, 0, D + B / 2);
    g.push(box(2 * W, H + 0.6, B, cx, base - 0.6, cz, C.wall, ry));
    g.push(box(2 * W + 0.8, 0.5, B + 0.8, cx, base + H, cz, C.roof, ry));
    g.push(box(2 * W + 0.2, 0.6, B + 0.2, cx, base + H - 0.6, cz, C.wallDark, ry));
    for (let k = 0; k < 4; k++) {
      const lx = -W + (2 * W * (k + 0.5)) / 4;
      const [fx, fz] = localToWorld(0, 0, ry, lx, D - 0.12);
      g.push(box(10.4, 6.2, 0.3, fx, base, fz, C.doorFrame, ry));
      const [dx, dz] = localToWorld(0, 0, ry, lx, D - 0.3);
      g.push(box(9.4, 5.6, 0.2, dx, base, dz, C.door, ry));
      const [rx, rz] = localToWorld(0, 0, ry, lx, D - 0.42);
      for (let r = 0; r < 6; r++) g.push(box(9.4, 0.08, 0.06, rx, base + 0.7 + r * 0.85, rz, C.wallDark, ry));
      const [kx, kz] = localToWorld(0, 0, ry, lx, D - 1.2);
      g.push(box(9.6, 0.18, 0.5, kx, base, kz, C.stripe, ry));
    }
    for (let k = 0; k < 6; k++) {
      const p = at(W + 2 + (k % 3) * 0.9, D + 2 + Math.floor(k / 3) * 0.9);
      g.push(paint(new THREE.CylinderGeometry(0.4, 0.4, 1.2, 12).translate(p.x, p.y + 0.6, p.z), C.drum));
    }
    for (const lz of [D + 7, D + 10]) {
      const p = at(W + 3, lz);
      g.push(box(3.2, 0.25, 2.4, p.x, p.y, p.z, C.pallet, ry + 0.1));
      g.push(box(2.8, 1.2, 2.0, p.x, p.y + 0.25, p.z, lz > D + 8 ? C.crate : C.ammo, ry + 0.1));
    }
  }

  /** Fuel point: two tanks on cradles behind the apron, a pump island under a canopy, crates. */
  private fuelProps(s: SupplySite, g: THREE.BufferGeometry[], at: At): void {
    const ry = s.yaw;
    for (const lx of [-8, 8]) {
      const p = at(lx, 27);
      for (const dz of [-3, 3]) {
        const [cx, cz] = localToWorld(p.x, p.z, ry, 0, dz);
        g.push(box(3.4, 1.2, 0.6, cx, p.y, cz, C.cradle, ry));
      }
      g.push(lying(1.7, 10, p.x, p.y + 2.6, p.z, C.tank, ry, 18));
    }
    const pi = at(-26, 0);
    g.push(box(2, 0.3, 8, pi.x, pi.y, pi.z, C.stripe, ry));
    for (const dz of [-2, 2]) {
      const [px, pz] = localToWorld(pi.x, pi.z, ry, 0, dz);
      g.push(box(0.9, 1.6, 0.7, px, pi.y + 0.3, pz, C.door, ry));
    }
    for (const [dx, dz] of [[-2.5, -5], [2.5, -5], [-2.5, 5], [2.5, 5]]) {
      const [px, pz] = localToWorld(pi.x, pi.z, ry, dx, dz);
      g.push(box(0.25, 5, 0.25, px, pi.y, pz, C.metal, ry));
    }
    g.push(box(7, 0.4, 12, pi.x, pi.y + 5, pi.z, C.roof, ry));
    for (const [lx, lz] of [[24, -4], [24, 4]] as const) {
      const p = at(lx, lz);
      g.push(box(3.2, 0.25, 2.4, p.x, p.y, p.z, C.pallet, ry));
      g.push(box(2.8, 1.1, 2.0, p.x, p.y + 0.25, p.z, C.crate, ry));
    }
  }

  /** A grid over the ground, 2w by 2d in the site's frame, following the ground, textured edge to edge. */
  private drape(s: SupplySite, w: number, d: number, lift: number): THREE.BufferGeometry {
    const nx = Math.max(6, Math.round(w / 2)), nz = Math.max(6, Math.round(d / 2));
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    for (let j = 0; j <= nz; j++) {
      for (let i = 0; i <= nx; i++) {
        const lx = -w + (2 * w * i) / nx, lz = -d + (2 * d * j) / nz;
        const [x, z] = localToWorld(0, 0, s.yaw, lx, lz);
        pos.push(x, this.ground(s.x + x, s.z + z) + lift, z);
        // The canvas's top row is the front (−z); its bottom the back.
        uv.push(i / nx, 1 - j / nz);
      }
    }
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, e = c + 1;
        idx.push(a, c, b, b, c, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }
}

function decal(map: THREE.Texture, transparent: boolean): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    map, transparent, alphaTest: transparent ? 0.5 : 0, roughness: 0.95,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
}
