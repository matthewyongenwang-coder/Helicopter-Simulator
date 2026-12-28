import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Station } from '../data/aircraftVisual';
import { hullSide } from './heliDetail';
import { airfoilHeight, type Section } from './jetWing';

// Fictional unit and serial, fin stripe, position of side roundel (z, y, width).
const liveries: Record<string, [string, string, string, number, number, number]> = {
  f16: ['SW', '042', '#b04632', -4.15, 0.2, 0.86],
  f22: ['AK', '118', '#bcc6ca', -5.15, 0.12, 1.05],
  f35: ['HL', '307', '#949fa5', -4.26, 0.18, 0.9],
  a10: ['FT', '281', '#d8a437', -2.79, 0.12, 1.06],
  ac130: ['FL', '514', '#a55035', 4.35, 0.32, 2.45],
  b52: ['LA', '063', '#d6aa45', 8.82, 0.35, 3.5],
};
type Rect = [number, number, number, number];
const insignia: Rect = [0, 512, 512, 256];
const title: Rect = [512, 512, 512, 128];
const rescue: Rect = [512, 640, 512, 128];
const line: Rect = [768, 0, 256, 512];
const walkway: Rect = [0, 768, 1024, 256];
let shared: THREE.CanvasTexture | undefined;

function stencils() {
  if (shared) return shared;
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  const g = c.getContext('2d')!;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const black = '#1b222a', grey = '#bec4bf';
  for (const [i, [code, serial, color]] of Object.values(liveries).entries()) {
    g.save(); g.translate(i % 3 * 256, Math.floor(i / 3) * 256);
    g.fillStyle = black; g.fillRect(4, 5, 248, 35);
    g.fillStyle = color; g.fillRect(4, 10, 248, 18);
    g.fillStyle = i < 2 || i === 3 ? black : grey;
    g.font = '900 137px Arial'; g.fillText(code, 128, 115, 225);
    g.font = 'bold 66px Arial'; g.fillText(serial, 163, 211);
    g.font = 'bold 34px Arial'; g.fillText('AF', 51, 210);
    g.restore();
  }
  g.save(); g.translate(0, 512);
  g.fillStyle = black; g.fillRect(6, 77, 500, 96);
  g.fillStyle = grey; g.fillRect(15, 91, 482, 68);
  g.fillStyle = black; g.fillRect(15, 116, 482, 18);
  g.beginPath(); g.arc(256, 128, 122, 0, 2 * Math.PI); g.fill();
  g.fillStyle = grey; g.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = i * Math.PI / 5, r = i % 2 ? 44 : 113;
    g.lineTo(256 + r * Math.sin(a), 128 - r * Math.cos(a));
  }
  g.fill();
  g.font = 'bold 82px Arial'; g.fillText('U.S. AIR FORCE', 768, 64, 487);
  g.fillStyle = '#d8a830'; g.fillRect(615, 146, 400, 90);
  g.beginPath(); g.moveTo(516, 191); g.lineTo(617, 132); g.lineTo(617, 250); g.fill();
  g.fillStyle = black; g.font = 'bold 77px Arial'; g.fillText('RESCUE', 810, 194);
  g.restore();
  // Riveted leading edge, inspection covers, and marked walkways.
  g.fillStyle = '#9ba3a3'; g.fillRect(768, 0, 256, 512);
  g.fillStyle = '#3d444a'; g.fillRect(768, 464, 256, 43);
  for (let i = 0; i < 16; i++) g.fillRect(775 + i * 16, 295, 4, 44);
  g.save(); g.translate(0, 768);
  g.lineWidth = 3; g.strokeStyle = '#343d42'; g.strokeRect(6, 12, 1012, 231);
  g.setLineDash([17, 8]); g.strokeStyle = '#a8afab'; g.strokeRect(12, 18, 1000, 219);
  g.setLineDash([]); g.fillStyle = '#333c41'; g.font = 'bold 31px Arial';
  for (const x of [98, 510, 918]) {
    g.fillText('NO STEP', x, 209);
    g.strokeStyle = '#343d42'; g.beginPath(); g.arc(x, 92, 41, 0, Math.PI * 2); g.stroke();
    for (const dx of [-20, 20]) g.fillRect(x + dx, 90, 5, 5);
  }
  g.restore();
  shared = new THREE.CanvasTexture(c);
  shared.colorSpace = THREE.SRGBColorSpace;
  shared.anisotropy = 4;
  return shared;
}

type Surface = (u: number, v: number) => THREE.Vector3;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Conformal markings share one draw. Curved surfaces are sampled only at construction. */
export class JetPaint {
  private parts: THREE.BufferGeometry[] = [];
  private tail: Rect;

  constructor(id: string, stations: Station[]) {
    const livery = liveries[id];
    const i = Object.values(liveries).indexOf(livery);
    this.tail = [i % 3 * 256, Math.floor(i / 3) * 256, 256, 256];
    const [, , , z, y, w] = livery;
    for (const side of [-1, 1]) {
      const stamp = (region: Rect, x0: number, y0: number, width: number, height: number) =>
        this.wrap(region, (u, v) => {
          const pz = x0 - side * (u - 0.5) * width, py = y0 + (v - 0.5) * height;
          return V(side * (hullSide(stations, pz, py) + 0.012), py, pz);
        });
      stamp(insignia, z, y, w, w * 0.49);
      if (id === 'ac130') stamp(title, -5.2, 0.45, 4.65, 0.79);
      else if (id === 'b52') stamp(title, -13.9, 0.33, 6.4, 1.0);
      else stamp(rescue, id === 'a10' ? -4.24 : z + w * 0.29, y + w * 0.317, 0.38, 0.094);
    }
  }

  private wrap([x, y, w, h]: Rect, surface: Surface, nx = 8, ny = 6) {
    const geo = new THREE.PlaneGeometry(1, 1, nx, ny);
    const { position, uv } = geo.attributes;
    for (let i = 0; i < position.count; i++) {
      const u = uv.getX(i), v = uv.getY(i), p = surface(u, v);
      position.setXYZ(i, p.x, p.y, p.z);
      uv.setXY(i, (x + 2 + (w - 4) * u) / 1024, 1 - (y + 2 + (h - 4) * (1 - v)) / 1024);
    }
    geo.computeVertexNormals();
    this.parts.push(geo);
  }

  fin(origin: THREE.Vector3, cant: number, y: number, z: number, size: number, thickness: number | ((h: number, z: number) => number)) {
    for (const side of [-1, 1]) {
      this.wrap(this.tail, (u, v) => {
        const h = y + (v - 0.5) * size, pz = z - side * (u - 0.5) * size;
        const x = side * (typeof thickness === 'number' ? thickness : thickness(h, pz));
        return V(x * Math.cos(cant) - h * Math.sin(cant), h * Math.cos(cant) + x * Math.sin(cant), pz).add(origin);
      }, 6, 6);
    }
  }

  wing(root: number, tip: number, section: (x: number) => Omit<Section, 'x'>) {
    const span = tip - root;
    const at = (x: number, t: number) => {
      const s = section(Math.abs(x));
      return V(x, s.y + airfoilHeight(t, s.c, s.t) + 0.008, s.le + s.c * t);
    };
    for (const side of [-1, 1]) {
      const station = (u: number) => root + span * (side > 0 ? u : 1 - u);
      this.wrap(line, (u, v) => at(station(u) * side, 0.025 + 0.066 * (1 - v)), 18, 4);
      this.wrap(walkway, (u, v) => at(side * (root + span * 0.045) + (station(u) - root) * side * 0.45, 0.26 + 0.41 * (1 - v)), 12, 8);
    }
    const mid = root + span * 0.72, s = section(mid);
    const w = Math.min(span * 0.315, s.c * 0.73), z = s.le + s.c * 0.47;
    this.wrap(insignia, (u, v) => {
      const x = mid + (0.5 - u) * w, local = section(x);
      return at(-x, (z + (0.5 - v) * w * 0.48 - local.le) / local.c);
    });
  }

  finish(parent: THREE.Object3D) {
    const geometry = mergeGeometries(this.parts)!;
    // Match the shark paint on the A-10. Alpha masks must stay out of the
    // distant fleet model, which bakes only opaque colours into vertices.
    const material = new THREE.MeshLambertMaterial({ map: stencils(), alphaTest: 0.37 });
    const mesh = new THREE.Mesh(geometry, material);
    parent.add(mesh);
    for (const g of this.parts) g.dispose();
    return mesh;
  }
}
