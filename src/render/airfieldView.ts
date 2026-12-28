import { mapSurface } from './surface';
import * as THREE from 'three';
import { AIRFIELD } from '../data/weapons';
import { runwayNumber, type Airfield } from '../world/bases';
import type { World } from '../world/world';
import type { Engine } from './engine';
import { concrete } from './supplyView';

/**
 * Runways: asphalt with edge lines and a dashed centre line, piano-key thresholds and
 * the runway numbers at each end, edge lights (green across the first threshold, red
 * across the far end), and at an air base a concrete apron in front of the hangars.
 * The ground under a runway is graded to a straight line (World.sample), so each piece
 * is a flat quad, pitched to the runway's slope.
 */

/** Metres of runway per repeat of the body texture (one centre-line dash and gap). */
const PIECE = 60;

function bodyTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#2f3133';
  g.fillRect(0, 0, 128, 512);
  for (let k = 0; k < 1400; k++) {
    g.fillStyle = k % 2 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.08)';
    g.fillRect((k * 37.3) % 128, (k * 91.7) % 512, 2, 2);
  }
  // Rubber down the middle, the edge lines, one centre-line dash.
  g.fillStyle = 'rgba(0,0,0,0.18)';
  g.fillRect(40, 0, 48, 512);
  g.fillStyle = '#e9e9e4';
  g.fillRect(4, 0, 4, 512);
  g.fillRect(120, 0, 4, 512);
  g.fillRect(62, 0, 4, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** A threshold, the runway's width by 90 m: piano keys along its edge (the canvas bottom), the number beyond them. */
function endTexture(num: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, 256, 512);
  g.fillStyle = '#ecece6';
  for (let k = 0; k < 8; k++) g.fillRect(18 + k * 28 + (k >= 4 ? 4 : 0), 340, 16, 164);
  g.font = '700 150px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(num, 128, 210);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function apronTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  concrete(g, 512, 512, '#8f8e88');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

interface FieldView {
  a: Airfield;
  group: THREE.Group;
  dispose: () => void;
}

export class AirfieldView {
  private views = new Map<string, FieldView>();
  private bodyMat = new THREE.MeshStandardMaterial({ map: bodyTexture(), roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  private apronMat = new THREE.MeshStandardMaterial({ map: apronTexture(), roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  private lightMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  private refresh = 0;
  private near: Airfield[] = [];

  constructor(private engine: Engine, private world: World) {
    mapSurface(engine, this.bodyMat);
    mapSurface(engine, this.apronMat);
  }

  update(dt: number, camX: number, camZ: number): void {
    this.refresh -= dt;
    if (this.refresh <= 0) {
      this.refresh = 1.5;
      this.near = this.world.airfieldsNear(camX, camZ, AIRFIELD.viewRange);
    }
    for (const a of this.near) if (!this.views.has(a.id)) this.views.set(a.id, this.build(a));
    const o = this.engine.origin;
    for (const [id, v] of this.views) {
      if (Math.hypot(v.a.x - camX, v.a.z - camZ) > AIRFIELD.viewRange + 2000) {
        this.engine.scene.remove(v.group);
        v.dispose();
        this.views.delete(id);
        continue;
      }
      v.group.position.set(v.a.x - o.x, v.a.y, v.a.z - o.z);
    }
  }

  private build(a: Airfield): FieldView {
    const group = new THREE.Group();
    // Local frame: x to the right, −z down the runway along its heading, pitched to its grade.
    group.rotation.set(Math.atan(a.grade), -a.heading, 0, 'YXZ');
    const disposables: { dispose(): void }[] = [];
    const L = a.length, W = a.halfWidth;

    const body = new THREE.PlaneGeometry(2 * W, L).rotateX(-Math.PI / 2);
    const uv = body.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * (L / PIECE));
    const bodyMesh = new THREE.Mesh(body, this.bodyMat);
    bodyMesh.position.y = 0.1;
    bodyMesh.receiveShadow = true;
    group.add(bodyMesh);
    disposables.push(body);

    // Thresholds: the first (at +z) reads along the heading, the second the other way.
    for (const k of [0, 1]) {
      const tex = endTexture(runwayNumber(a.heading + k * Math.PI));
      const mat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.4, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
      mapSurface(this.engine, mat);
      const geo = new THREE.PlaneGeometry(2 * W, 90).rotateX(-Math.PI / 2);
      if (k === 1) geo.rotateY(Math.PI);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(0, 0.14, (k === 0 ? 1 : -1) * (L / 2 - 45));
      m.receiveShadow = true;
      group.add(m);
      disposables.push(geo, mat, tex);
    }

    if (a.base) {
      // The apron to the right of the runway, in front of the hangars (structures.ts: v = W + 80 … W + 110).
      const u0 = -430, u1 = 150, v0 = W, v1 = W + 78;
      const geo = new THREE.PlaneGeometry(v1 - v0, u1 - u0).rotateX(-Math.PI / 2);
      const auv = geo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < auv.count; i++) auv.setXY(i, auv.getX(i) * ((v1 - v0) / 80), auv.getY(i) * ((u1 - u0) / 80));
      const m = new THREE.Mesh(geo, this.apronMat);
      m.position.set((v0 + v1) / 2, 0.08, -(u0 + u1) / 2);
      m.receiveShadow = true;
      group.add(m);
      disposables.push(geo);
    }

    // Edge lights every 60 m; a row across each end.
    const pos: number[] = [], col: number[] = [];
    const s = 0.35, h = 0.5;
    const corners = [[-s, 0, -s], [s, 0, -s], [s, 0, s], [-s, 0, s], [-s, h, -s], [s, h, -s], [s, h, s], [-s, h, s]];
    const faces = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0];
    const light = (x: number, z: number, r: number, g: number, b: number) => {
      for (const i of faces) {
        pos.push(x + corners[i][0], corners[i][1], z + corners[i][2]);
        col.push(r, g, b);
      }
    };
    for (let z = -L / 2; z <= L / 2 + 1e-6; z += 60) for (const x of [-W - 1.5, W + 1.5]) light(x, z, 2.2, 2.1, 1.7);
    for (let x = -W; x <= W + 1e-6; x += 4) {
      light(x, L / 2 + 2, 0.3, 2.6, 0.6);
      light(x, -L / 2 - 2, 2.6, 0.25, 0.2);
    }
    const lgeo = new THREE.BufferGeometry();
    lgeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    lgeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    group.add(new THREE.Mesh(lgeo, this.lightMat));
    disposables.push(lgeo);

    this.engine.scene.add(group);
    return { a, group, dispose: () => disposables.forEach((d) => d.dispose()) };
  }
}
