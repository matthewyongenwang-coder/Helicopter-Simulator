import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Paint a geometry one vertex colour (sRGB hex). Returns a non-indexed copy without UVs. */
export function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  g.deleteAttribute('uv');
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  const col = new THREE.Color(hex);
  for (let i = 0; i < n; i++) {
    c[i * 3] = col.r;
    c[i * 3 + 1] = col.g;
    c[i * 3 + 2] = col.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}

/** Merge painted parts into one geometry (and dispose the parts). */
export function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const out = mergeGeometries(parts, false)!;
  for (const p of parts) p.dispose();
  out.computeBoundingSphere();
  return out;
}

/**
 * A missile, nose toward −Z, 1.65 m long: body, seeker dome, mid-body wings
 * and tail fins. Vertex coloured, for a vertex-colour material.
 */
export function missileGeometry(): THREE.BufferGeometry {
  const L = 1.65, r = 0.09;
  const along = (g: THREE.BufferGeometry) => g.rotateX(-Math.PI / 2);
  return merge([
    paint(along(new THREE.CylinderGeometry(r, r, L * 0.82, 10)).translate(0, 0, 0.05), 0x5c6150),
    paint(along(new THREE.SphereGeometry(r, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2)).translate(0, 0, -L * 0.36), 0x262a2c),
    paint(along(new THREE.CylinderGeometry(r * 0.75, r * 0.95, 0.1, 10)).translate(0, 0, 0.77), 0x1d1f20),
    paint(new THREE.BoxGeometry(0.42, 0.012, 0.16).translate(0, 0, -0.18), 0x4b5042),
    paint(new THREE.BoxGeometry(0.012, 0.42, 0.16).translate(0, 0, -0.18), 0x4b5042),
    paint(new THREE.BoxGeometry(0.36, 0.012, 0.12).translate(0, 0, L * 0.4), 0x4b5042),
    paint(new THREE.BoxGeometry(0.012, 0.36, 0.12).translate(0, 0, L * 0.4), 0x4b5042),
    paint(along(new THREE.CylinderGeometry(r * 1.02, r * 1.02, 0.06, 10)).translate(0, 0, -0.5), 0xd3b13a),
  ]);
}

/**
 * An attack drone, nose toward −Z and 0.8 m across the propellers: a carbon X frame on four
 * motors, the battery strapped on top, a camera at the nose, and a shaped charge with its
 * copper-nosed probe slung underneath. `props`: the blades at rest (in flight they are a blur).
 */
export function droneGeometry(props: boolean): THREE.BufferGeometry {
  const along = (g: THREE.BufferGeometry) => g.rotateX(-Math.PI / 2);
  const carbon = 0x17191b, metal = 0x6d7176, olive = 0x4c5440;
  const parts = [
    paint(new THREE.BoxGeometry(0.15, 0.02, 0.34).translate(0, 0, 0), carbon),
    paint(new THREE.BoxGeometry(0.12, 0.014, 0.26).translate(0, 0.055, 0.01), carbon),
    paint(new THREE.BoxGeometry(0.1, 0.065, 0.2).translate(0, 0.097, 0.03), 0x2b3b57),
    paint(new THREE.BoxGeometry(0.112, 0.07, 0.025).translate(0, 0.097, 0.0), 0xc9a227),
    paint(new THREE.BoxGeometry(0.07, 0.06, 0.05).translate(0, 0.03, -0.18), 0x24272a),
    paint(along(new THREE.CylinderGeometry(0.02, 0.024, 0.03, 10)).translate(0, 0.036, -0.215), 0x5b2d7a),
    // The charge: a fat body, a cone, a stand-off probe, and the tail it once flew on cut short.
    paint(along(new THREE.CylinderGeometry(0.062, 0.062, 0.2, 14)).translate(0, -0.085, -0.02), olive),
    paint(along(new THREE.ConeGeometry(0.062, 0.17, 14)).translate(0, -0.085, -0.205), olive),
    paint(along(new THREE.CylinderGeometry(0.014, 0.018, 0.09, 8)).translate(0, -0.085, -0.32), 0xb87333),
    paint(along(new THREE.CylinderGeometry(0.03, 0.055, 0.14, 12)).translate(0, -0.085, 0.15), 0x3b412f),
    paint(new THREE.BoxGeometry(0.14, 0.13, 0.022).translate(0, -0.045, -0.07), 0x9a2d22),
    paint(new THREE.BoxGeometry(0.14, 0.13, 0.022).translate(0, -0.045, 0.06), 0x9a2d22),
    // The aerial, raked back.
    paint(new THREE.CylinderGeometry(0.005, 0.005, 0.16, 5).rotateX(0.5).translate(0, 0.14, 0.19), carbon),
    paint(new THREE.SphereGeometry(0.018, 8, 6).translate(0, 0.21, 0.23), 0xb8bcc0),
  ];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = sx * 0.2, z = sz * 0.2, a = Math.atan2(sx, sz);
    parts.push(
      paint(new THREE.BoxGeometry(0.035, 0.016, 0.3).rotateY(a).translate(x / 2, 0, z / 2), carbon),
      paint(new THREE.CylinderGeometry(0.026, 0.026, 0.045, 12).translate(x, 0.028, z), metal),
      paint(new THREE.CylinderGeometry(0.012, 0.018, 0.02, 10).translate(x, 0.06, z), 0xa33a26),
      paint(new THREE.CylinderGeometry(0.008, 0.012, 0.05, 6).translate(x, -0.03, z), carbon),
    );
    if (props) for (let k = 0; k < 3; k++) parts.push(paint(new THREE.BoxGeometry(0.018, 0.005, 0.13).translate(0, 0, 0.07).rotateZ(0.25).rotateY((k * 2 * Math.PI) / 3 + sx * 0.4 + sz).translate(x, 0.066, z), 0x33373b));
  }
  return merge(parts);
}

/** The blur of a drone's four propellers. */
export function dronePropGeometry(): THREE.BufferGeometry {
  return merge([-1, 1].flatMap((sx) => [-1, 1].map((sz) => paint(new THREE.CircleGeometry(0.15, 20).rotateX(-Math.PI / 2).translate(sx * 0.2, 0.068, sz * 0.2), 0x9aa0a6))));
}

/** Mk 82 low-drag bomb: olive body, yellow nose band, conical tail with four fins. */
export function bombGeometry(): THREE.BufferGeometry {
  const r = 0.137;
  const along = (g: THREE.BufferGeometry) => g.rotateX(-Math.PI / 2);
  const parts = [
    paint(along(new THREE.CylinderGeometry(r, r, 1.1, 14)), 0x4c5440),
    paint(along(new THREE.SphereGeometry(r, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2)).scale(1, 1, 3).translate(0, 0, -0.55), 0x4c5440),
    paint(along(new THREE.CylinderGeometry(r * 1.02, r * 1.02, 0.06, 14)).translate(0, 0, -0.62), 0xd4b02e),
    paint(along(new THREE.CylinderGeometry(0.025, 0.03, 0.12, 8)).translate(0, 0, -1.02), 0x6a6a64),
    paint(along(new THREE.CylinderGeometry(r * 0.45, r, 0.6, 14)).translate(0, 0, 0.85), 0x4c5440),
  ];
  for (let k = 0; k < 4; k++) parts.push(paint(new THREE.BoxGeometry(0.36, 0.01, 0.42).rotateZ((k * Math.PI) / 2 + Math.PI / 4).translate(0, 0, 1.0), 0x474f3b));
  return merge(parts);
}

/**
 * A low-drag bomb body, nose toward −Z: an ogive nose with its fuze, a parallel body with
 * suspension lugs, a band round the nose (yellow: high explosive), a conical tail and four fins.
 */
function lowDrag(L: number, r: number, body: number, opt: { band?: number; fins?: number; tail?: number; nose?: number } = {}): THREE.BufferGeometry[] {
  const along = (g: THREE.BufferGeometry) => g.rotateX(-Math.PI / 2);
  const nose = L * (opt.nose ?? 0.28), tail = L * (opt.tail ?? 0.27), mid = L - nose - tail;
  const z0 = -L / 2;
  const parts = [
    paint(along(new THREE.SphereGeometry(r, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2)).scale(1, 1, nose / r).translate(0, 0, z0 + nose), body),
    paint(along(new THREE.CylinderGeometry(r, r, mid, 16)).translate(0, 0, z0 + nose + mid / 2), body),
    paint(along(new THREE.CylinderGeometry(r * 0.42, r, tail, 16)).translate(0, 0, z0 + nose + mid + tail / 2), body),
    paint(along(new THREE.CylinderGeometry(r * 0.12, r * 0.16, L * 0.05, 8)).translate(0, 0, z0 - L * 0.015), 0x6a6a64),
  ];
  if (opt.band !== undefined) parts.push(paint(along(new THREE.CylinderGeometry(r * 1.02, r * 1.02, L * 0.025, 16)).translate(0, 0, z0 + nose + L * 0.02), opt.band));
  // Suspension lugs on top, 14 in apart (scaled), where the rack holds it.
  for (const k of [-0.18, 0.18]) parts.push(paint(new THREE.BoxGeometry(r * 0.25, r * 0.22, r * 0.25).translate(0, r * 1.05, k * mid), 0x3a3d38));
  const fs = (opt.fins ?? 1.4) * r, fc = tail * 0.75;
  for (let k = 0; k < 4; k++) {
    parts.push(paint(new THREE.BoxGeometry(fs * 2, Math.max(0.006, r * 0.05), fc).rotateZ((k * Math.PI) / 2 + Math.PI / 4).translate(0, 0, L / 2 - fc / 2), body));
  }
  return parts;
}

/** Each bomb kind's model, nose toward −Z, vertex coloured. */
export function bombGeometryOf(kind: string): THREE.BufferGeometry {
  const along = (g: THREE.BufferGeometry) => g.rotateX(-Math.PI / 2);
  switch (kind) {
    case 'mk84':
      // 2,000 lb, 3.3 m: olive drab, yellow band.
      return merge(lowDrag(3.3, 0.23, 0x4c5440, { band: 0xd4b02e }));
    case 'jdam': {
      // An Mk 84 in grey with the guidance kit: a tail section with four movable fins, strakes on the body.
      const p = lowDrag(3.4, 0.23, 0x6e7376, { band: 0xd4b02e, fins: 0.2 });
      p.push(paint(along(new THREE.CylinderGeometry(0.2, 0.235, 0.9, 16)).translate(0, 0, 1.25), 0x5d6265));
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2 + Math.PI / 4;
        p.push(paint(new THREE.BoxGeometry(0.7, 0.014, 0.34).translate(0.42, 0, 0).rotateZ(a).translate(0, 0, 1.52), 0x55595b));
      }
      for (const s of [-1, 1]) p.push(paint(new THREE.BoxGeometry(0.09, 0.012, 1.0).translate(s * 0.27, 0, -0.1), 0x55595b));
      return merge(p);
    }
    case 'cbu': {
      // SUU-65 tactical munitions dispenser: a clamshell case (seam along its length), folded tail fins.
      const p = lowDrag(2.35, 0.2, 0x56604a, { band: 0xd4b02e, fins: 1.0, nose: 0.22 });
      p.push(paint(new THREE.BoxGeometry(0.012, 0.015, 1.5).translate(0, 0.2, 0.05), 0x2f342a));
      p.push(paint(new THREE.BoxGeometry(0.012, 0.015, 1.5).translate(0, -0.2, 0.05), 0x2f342a));
      p.push(paint(along(new THREE.CylinderGeometry(0.205, 0.205, 0.05, 16)).translate(0, 0, 0.6), 0x2f342a));
      return merge(p);
    }
    case 'mop': {
      // GBU-57: 6.2 m and 13.6 t, a thick steel case, lattice fins on the tail.
      const p = lowDrag(6.2, 0.4, 0x585c5e, { band: 0xd4b02e, fins: 0.01, tail: 0.18, nose: 0.3 });
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2 + Math.PI / 4;
        const lattice: THREE.BufferGeometry[] = [];
        // A grid fin: an open frame with crossing webs.
        for (const [w, h, x, y] of [[0.62, 0.03, 0, 0.17], [0.62, 0.03, 0, -0.17], [0.03, 0.37, 0.3, 0], [0.03, 0.37, -0.3, 0], [0.62, 0.02, 0, 0], [0.02, 0.37, 0, 0], [0.02, 0.37, 0.15, 0], [0.02, 0.37, -0.15, 0]]) {
          lattice.push(new THREE.BoxGeometry(w, h, 0.05).translate(x, y, 0));
        }
        const fin = mergeGeometries(lattice, false)!;
        for (const g of lattice) g.dispose();
        fin.rotateX(Math.PI / 2).translate(0.75, 0, 0).rotateZ(a).translate(0, 0, 2.7);
        p.push(paint(fin, 0x484c4e));
      }
      return merge(p);
    }
    case 'bomblet': {
      // BLU-97 combined-effects bomblet: a yellow can with a spring-out drag ring.
      const p = [
        paint(along(new THREE.CylinderGeometry(0.032, 0.032, 0.17, 10)), 0xc9a524),
        paint(along(new THREE.SphereGeometry(0.032, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2)).translate(0, 0, -0.085), 0xc9a524),
        paint(new THREE.TorusGeometry(0.05, 0.006, 4, 12).translate(0, 0, 0.11), 0x2a2a28),
      ];
      return merge(p);
    }
    default:
      return bombGeometry();
  }
}
