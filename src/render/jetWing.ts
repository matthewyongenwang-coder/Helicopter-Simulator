import * as THREE from 'three';

export type Section = { x: number; y: number; le: number; c: number; t: number };
export function airfoilHeight(u: number, chord: number, t: number, side = 1) {
  const half = 5 * t * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u ** 3 - 0.1036 * u ** 4);
  return chord * (0.048 * u * (1 - u) + side * half);
}

/** A tapered panel: an airfoil lofted through spanwise sections along +X, capped at both ends. */
export function airfoilGeo(sections: Section[], n = 16): THREE.BufferGeometry {
  const us: number[] = [];
  for (let i = 0; i <= n; i++) us.push((1 - Math.cos((Math.PI * i) / n)) / 2);
  // Around each section: the upper surface from the trailing edge forward, then the lower surface back.
  const ring: [number, number][] = [];
  for (let i = n; i >= 0; i--) ring.push([us[i], 1]);
  for (let i = 1; i < n; i++) ring.push([us[i], -1]);
  const m = ring.length;
  const pos: number[] = [], idx: number[] = [];
  for (const s of sections) {
    for (const [u, side] of ring) {
      pos.push(s.x, s.y + airfoilHeight(u, s.c, s.t, side), s.le + u * s.c);
    }
  }
  for (let j = 0; j < sections.length - 1; j++) {
    for (let i = 0; i < m; i++) {
      const a = j * m + i, b = j * m + ((i + 1) % m), c = a + m, d = b + m;
      idx.push(a, c, b, b, c, d);
    }
  }
  for (const [j, root] of [[0, true], [sections.length - 1, false]] as const) {
    const s = sections[j], centre = pos.length / 3;
    pos.push(s.x, s.y + 0.012 * s.c, s.le + s.c * 0.4);
    for (let i = 0; i < m; i++) {
      const a = j * m + i, b = j * m + ((i + 1) % m);
      if (root) idx.push(centre, a, b);
      else idx.push(centre, b, a);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Mirror a geometry across x = 0, keeping its faces outward. */
export function mirrorX(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = g.clone();
  out.scale(-1, 1, 1);
  const idx = out.index;
  if (idx) {
    for (let i = 0; i < idx.count; i += 3) {
      const b = idx.getX(i + 1);
      idx.setX(i + 1, idx.getX(i + 2));
      idx.setX(i + 2, b);
    }
  }
  out.computeVertexNormals();
  return out;
}
