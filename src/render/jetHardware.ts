import * as THREE from 'three';
import type { Kit } from './vehicleModels';

type Point = [number, number, number];
type Paint = Record<'dark' | 'paint' | 'metal', THREE.Material>;

/** Loft a stack of cross sections without capping the mouth of the duct. */
function sleeve(rings: Point[][], reverse = false) {
  const geo = new THREE.BufferGeometry();
  const n = rings[0].length, indices: number[] = [];
  for (let row = 0; row < rings.length - 1; row++) for (let j = 0; j < n; j++) {
    const a = row * n + j, b = row * n + (j + 1) % n;
    indices.push(a, b, a + n, b, b + n, a + n);
  }
  geo.setIndex(reverse ? indices.reverse() : indices);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(rings.flat(2), 3));
  geo.computeVertexNormals();
  return geo;
}

export function inlet(kit: Kit, group: THREE.Group, m: Paint & { soot: THREE.Material },
  style: 'chin' | 'caret' | 'dsi', x: number, y: number, z: number) {
  const chin = style === 'chin', side = Math.sign(x);
  const section = (depth: number, scale: number, inset = 0): Point[] => {
    const ring: Point[] = [];
    for (let i = 0; i < 24; i++) {
      const a = i * Math.PI / 12;
      const power = (f: number) => Math.sign(f) * Math.abs(f) ** (chin ? 0.89 : 0.32);
      const u = power(Math.cos(a)), v = power(Math.sin(a));
      if (chin) {
        ring.push([u * 0.55 * scale, y + Math.min(v, 0.57) * 0.43 * scale + inset, z + depth - v * 0.09]);
      } else {
        const lip = style === 'caret' ? -v * 0.29 : Math.abs(v) * 0.34;
        ring.push([x + side * ((u * 0.391 + v * 0.15) * scale - inset), y + v * 0.53 * scale, z + depth + lip - u * 0.12]);
      }
    }
    return ring;
  };
  const flip = side < 0;
  const outer = section(-0.07, 1), inner = section(-0.065, 0.88);
  kit.geo(group, m.paint, sleeve([outer, section(0.13, 1.06), section(1.1, 1.08, 0.04), section(2.85, 0.82, 0.28), section(3.65, 0.44, 0.48)], flip));
  kit.geo(group, m.metal, sleeve([inner, section(-0.10, 0.94), outer], flip));
  kit.geo(group, m.dark, sleeve([inner, section(0.16, 0.86)], !flip));
  kit.geo(group, m.soot, sleeve([section(0.16, 0.86), section(0.42, 0.01)], !flip));
  if (chin) kit.rod(group, m.dark, 0.016, [0, y - 0.36, z + 0.1], [0, y + 0.23, z - 0.04]);
  else for (let i = 0; i < 5; i++) {
    kit.geo(group, m.dark, new THREE.BoxGeometry(0.03, 0.2, 0.036), x + side * 0.42, y, z + 0.76 + i * 0.085, -0.31, 0, -side * 0.28);
  }
}

/** A dark sill, weather gasket and swept bubble. Pilot parts stay in the
 * exterior group so they disappear with the canopy in first person. */
export function canopy(kit: Kit, shell: THREE.Group,
  m: Paint & Record<'glass' | 'helmet' | 'visor' | 'pilotMat', THREE.Material>,
  cp: { len: number; w: number; h: number; framed: boolean }, y: number, z: number) {
  const half = cp.len / 2;
  const bubble = new THREE.SphereGeometry(1, 36, 16, 0, Math.PI * 2, 0, Math.PI / 2);
  const p = bubble.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), t = p.getZ(i), h = p.getY(i);
    p.setXYZ(i, x * cp.w * (1 + 0.12 * h), h * (cp.h + 0.071) * (1 + 0.19 * t), t * half);
  }
  bubble.computeVertexNormals();
  const windscreen = new THREE.Mesh(bubble, m.glass);
  windscreen.position.set(0, y, z);
  windscreen.renderOrder = 2;
  shell.add(windscreen);
  const tube = (pts: THREE.Vector3[], r: number, mat: THREE.Material, closed = false) =>
    kit.geo(shell, mat, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, closed), pts.length, r, 6, closed), 0, y, z);
  for (const level of [0, -0.049]) {
    tube(Array.from({ length: 40 }, (_, i) => {
      const a = Math.PI * i / 20;
      return new THREE.Vector3(cp.w * Math.cos(a), level, half * Math.sin(a));
    }), level ? 0.041 : 0.027, level ? m.paint : m.dark, true);
  }
  for (const t of cp.framed ? [-0.32, 0.45] : [0.55]) {
    const k = Math.sqrt(1 - t * t);
    tube(Array.from({ length: 21 }, (_, i) => {
      const a = Math.PI * i / 20, h = k * Math.sin(a);
      return new THREE.Vector3(cp.w * k * Math.cos(a) * (1 + 0.12 * h), h * (cp.h + 0.071) * (1 + 0.19 * t), t * half);
    }), 0.027, m.dark);
  }
  kit.sphere(shell, m.dark, 1, 0, y + 0.067, z, cp.w, 0.195, half * 0.93, 22);
  kit.box(shell, m.dark, 0.41, 0.48, 0.18, 0, y + 0.237, z + 0.52, -0.18);
  kit.sphere(shell, m.pilotMat, 0.23, 0, y + 0.153, z + 0.22, 1.07, 0.76, 0.81);
  kit.sphere(shell, m.helmet, 0.15, 0, y + 0.374, z + 0.205, 1, 1.08, 1.09);
  kit.sphere(shell, m.visor, 0.147, 0, y + 0.37, z + 0.112, 1, 0.64, 0.83);
  for (const s of [-1, 1]) {
    kit.rod(shell, m.metal, 0.018, [s * 0.182, y + 0.12, z + 0.35], [s * 0.182, y + 0.46, z + 0.53]);
    kit.rod(shell, m.pilotMat, 0.063, [s * 0.18, y + 0.23, z + 0.22], [s * 0.25, y + 0.105, z - 0.18]);
  }
  kit.box(shell, m.dark, 0.57, 0.17, 0.32, 0, y + 0.168, z - 0.54, 0.22);
}

// Twist and taper each turboprop blade, including its round shoulder at the hub.
export function propellerBlade(radius: number) {
  const rings = [[0.3, 0.096, 0.65], [0.56, 0.185, 0.48], [radius * 0.64, 0.17, 0.29], [radius - 0.13, 0.122, 0.14]];
  return sleeve(rings.map(([y, w, twist]) => Array.from({ length: 10 }, (_, j): Point => {
    const a = Math.PI * j / 5, x = w * Math.cos(a);
    return [x * Math.cos(twist), y, 0.034 * Math.sin(a) - x * Math.sin(twist)];
  })), true);
}
