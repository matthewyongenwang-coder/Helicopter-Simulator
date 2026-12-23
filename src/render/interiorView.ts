import * as THREE from 'three';
import type { Hollow } from '../game/interiors';
import { Stuff, type Interior } from '../world/interiors';
import type { Engine } from './engine';
import { NOISE_GLSL, noiseUniforms } from './noise';
import type { PropSystem } from './propSystem';

/** Paint, by what a box is made of (sRGB). Walls and floors vary from building to building. */
const PAINT: Record<Stuff, number> = {
  [Stuff.Plaster]: 0xcfc7b4, [Stuff.Concrete]: 0x9b9890, [Stuff.Floor]: 0x857c6e, [Stuff.Wood]: 0x7d5a38, [Stuff.Dark]: 0x23262a,
  [Stuff.Metal]: 0x6d747a, [Stuff.Crate]: 0xa98754, [Stuff.Cloth]: 0x5b6a73, [Stuff.Lamp]: 0xfff2d8,
};
const WALLS = [0xd2cab8, 0xc3cbc4, 0xd8c9a6, 0xb9c3cb, 0xd4bfae];
const FLOORS = [0x8a8073, 0x6f6557, 0x93897a, 0x77726c];
const CLOTHS = [0x5b6a73, 0x7a4a3c, 0x66704a, 0x8a7450];

/** Draws the insides of the buildings that stand open: one mesh each. */
export class InteriorView {
  private group = new THREE.Group();
  private meshes = new Map<Hollow, THREE.Mesh>();
  private mat: THREE.MeshLambertMaterial;

  constructor(engine: Engine, private props: PropSystem) {
    const night = props.nightUniform;
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, noiseUniforms(), { uNight: night });
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 aRoom;\nvarying vec4 vRoom;\nvarying vec3 vAt;\nvarying vec3 vFace;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRoom = aRoom;\nvAt = position;\nvFace = normal;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform float uNight;\nvarying vec4 vRoom;\nvarying vec3 vAt;\nvarying vec3 vFace;\n${NOISE_GLSL}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          // vRoom: what it is, height over this storey's floor, storey height, how far in from the windows.
          float stuff = floor(vRoom.x + 0.5), up = vRoom.y;
          vec2 uv = abs(vFace.y) > 0.5 ? vAt.xz : abs(vFace.x) > 0.5 ? vAt.zy : vAt.xy;
          vec4 grain = field4(uv * 1.7), stain = field4(uv * 0.31 + 3.7);
          float px = max(fwidth(uv.x), fwidth(uv.y));
          if (stuff < 0.5) {
            // Painted plaster: a darker band to elbow height with a line over it, a skirting board, damp and scuffs.
            diffuseColor.rgb *= mix(vec3(0.62, 0.68, 0.66), vec3(1.0), smoothstep(1.12, 1.14, up));
            diffuseColor.rgb *= 1.0 - 0.45 * smoothstep(0.03, 0.015, abs(up - 1.13)) - 0.5 * (1.0 - smoothstep(0.1, 0.11, up)) * step(-0.02, up);
            diffuseColor.rgb *= 0.86 + 0.2 * grain.r - 0.3 * smoothstep(0.55, 0.8, stain.r);
          } else if (stuff < 1.5) {
            diffuseColor.rgb *= 0.8 + 0.32 * grain.r;
          } else if (stuff < 2.5) {
            // Tiles, some of them loose or stained.
            vec2 t = fract(uv / 0.6), id = floor(uv / 0.6);
            float joint = max(1.0 - smoothstep(0.012, 0.03, min(t.x, 1.0 - t.x)), 1.0 - smoothstep(0.012, 0.03, min(t.y, 1.0 - t.y)));
            float pick = fract(sin(dot(id, vec2(12.9898, 78.233))) * 43758.5453);
            diffuseColor.rgb *= (0.9 + 0.16 * pick) * (0.8 + 0.3 * grain.g) * (1.0 - 0.4 * joint * (1.0 - smoothstep(0.02, 0.12, px)));
            diffuseColor.rgb *= 1.0 - 0.35 * smoothstep(0.52, 0.78, stain.g);
          } else if (stuff < 3.5 || (stuff > 5.5 && stuff < 6.5)) {
            float plank = fract(uv.y / 0.16), along = field4(vec2(uv.x * 0.4, floor(uv.y / 0.16) * 3.1)).r;
            diffuseColor.rgb *= (0.76 + 0.4 * along) * (1.0 - 0.5 * (1.0 - smoothstep(0.02, 0.07, min(plank, 1.0 - plank))) * (1.0 - smoothstep(0.01, 0.05, px)));
          } else diffuseColor.rgb *= 0.86 + 0.24 * grain.b;
          // Daylight from the windows dies away further in; corners and the foot of the walls keep some dark.
          float deep = exp(-vRoom.w / 5.0);
          float nook = 0.72 + 0.28 * smoothstep(0.0, 0.5, up) * smoothstep(0.0, 0.45, vRoom.z - up);
          vec3 paint = diffuseColor.rgb;
          diffuseColor.rgb *= (0.45 + 0.55 * deep) * nook;`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          float lampR = stuff > 7.5 ? 1.0 : 0.0;
          // What bounces round the rooms by day, and the lamps by night.
          vec3 day = vec3(0.9, 0.95, 1.0) * (0.12 + 0.24 * deep) * (1.0 - uNight);
          vec3 lamp = vec3(1.0, 0.8, 0.52) * (0.05 + 0.26 * uNight) * (0.55 + 0.45 * smoothstep(0.0, 2.4, up)) * (vFace.y < -0.5 ? 0.55 : 1.0);
          totalEmissiveRadiance += paint * nook * (day + lamp) + lampR * vec3(1.0, 0.86, 0.62) * (0.5 + 1.3 * uNight);`);
    };
    this.group.matrixAutoUpdate = false;
    engine.scene.add(this.group);
    const place = () => {
      this.group.position.set(-engine.origin.x, 0, -engine.origin.z);
      this.group.updateMatrix();
      this.group.matrixWorldNeedsUpdate = true;
    };
    engine.onRebase(place);
    place();
  }

  open(h: Hollow, inside: Interior): void {
    this.props.openBuilding(h.cell, h.lx, h.lz, inside.levels);
    const mesh = new THREE.Mesh(roomGeometry(inside, h), this.mat);
    mesh.position.set(h.x, h.y, h.z);
    mesh.rotation.y = -Math.atan2(h.sin, h.cos);
    mesh.receiveShadow = true;
    this.group.add(mesh);
    this.meshes.set(h, mesh);
  }

  shut(h: Hollow): void {
    this.props.openBuilding(h.cell, h.lx, h.lz, 0);
    const mesh = this.meshes.get(h);
    if (!mesh) return;
    this.group.remove(mesh);
    mesh.geometry.dispose();
    this.meshes.delete(h);
  }
}

const FACES: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];

function roomGeometry(inside: Interior, h: Hollow): THREE.BufferGeometry {
  const boxes = inside.boxes.filter((b) => !b.unseen), pos: number[] = [], nor: number[] = [], col: number[] = [], room: number[] = [], idx: number[] = [];
  const c = new THREE.Color(), s = h.shell, pick = (list: number[], k: number) => list[Math.floor(s.seed / k) % list.length];
  for (const b of boxes) {
    c.set(b.stuff === Stuff.Plaster ? pick(WALLS, 3) : b.stuff === Stuff.Floor ? pick(FLOORS, 7) : b.stuff === Stuff.Cloth ? pick(CLOTHS, 5) : PAINT[b.stuff]);
    FACES.forEach(([nx, ny, nz], f) => {
      // The building's own walls are drawn there.
      if (f === b.outer) return;
      const base = pos.length / 3;
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const x = b.x + b.hx * (nx || (nz ? u * nz : u)), y = b.y + b.hy * (ny || v), z = b.z + b.hz * (nz || (nx ? -u * nx : -v * ny));
        pos.push(x, y, z);
        nor.push(nx, ny, nz);
        col.push(c.r, c.g, c.b);
        let l = 0;
        const mid = b.y + ny * b.hy + ny * 0.1;
        while (l + 1 < inside.levels && mid > inside.floors[l + 1] - 0.3) l++;
        const roof = l + 1 < inside.levels ? inside.floors[l + 1] - 0.25 : inside.top;
        room.push(b.stuff, y - inside.floors[l], roof - inside.floors[l], Math.max(0, Math.min(s.sx / 2 - Math.abs(x), s.sz / 2 - Math.abs(z))));
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    });
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aRoom', new THREE.Float32BufferAttribute(room, 4));
  g.setIndex(idx);
  return g;
}
