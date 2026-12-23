import * as THREE from 'three';
import type { Engine } from './engine';
import { NOISE_GLSL, noiseUniforms } from './noise';

const MAX = 700;
/** Most blasts remembered, for working out the holes they make together. */
const MAX_BLASTS = 2800;

export interface WallHole {
  id: string;
  /** Whose strike on the building made it and which of theirs: the same in every player's game. */
  by: string;
  n: number;
  /** Centre on the wall (world), and the wall's outward normal. */
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
  /** Across, m. */
  size: number;
  /** Room to the wall's edges from the centre: left, right, down, up (m). Nothing is drawn past them. */
  room: [number, number, number, number];
  /** Height of the centre over the building's floor, so storeys line up. */
  over: number;
  /** When the fire inside goes out (engine time, s). */
  burnUntil: number;
}

/**
 * Holes blown through walls. Each is one quad, but its shader looks through the breach: a
 * ragged bite out of the wall with a spalled lip and bent reinforcing bars, and behind it the
 * floors, ceilings and partitions of the rooms, traced in depth, some with a fire going.
 */
export class WallHoles {
  private mesh: THREE.InstancedMesh;
  private room: THREE.InstancedBufferAttribute;
  private meta: THREE.InstancedBufferAttribute;
  /** Every blast through a wall, as it came, and the holes they add up to, each building's together. */
  private blasts: WallHole[] = [];
  private list: WallHole[] = [];
  private dirty = false;

  constructor(engine: Engine, parent: THREE.Object3D) {
    const geo = new THREE.PlaneGeometry(1, 1);
    this.room = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
    this.meta = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
    geo.setAttribute('aRoom', this.room);
    geo.setAttribute('aMeta', this.meta);
    const mat = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, noiseUniforms(), { uTime: engine.timeUniform, uHdr: engine.hdrGain });
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>
          attribute vec4 aRoom;
          attribute vec4 aMeta;
          varying vec2 vP;
          varying vec3 vRay;
          varying vec4 vRoom;
          varying vec4 vMeta;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float side = length(instanceMatrix[0].xyz);
          vP = position.xy * side;
          vRoom = aRoom;
          vMeta = aMeta;
          vec3 hRel = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz - cameraPosition;
          vRay = vec3(dot(hRel, instanceMatrix[0].xyz), dot(hRel, instanceMatrix[1].xyz), dot(hRel, instanceMatrix[2].xyz)) / side;`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform float uTime;
          uniform float uHdr;
          varying vec2 vP;
          varying vec3 vRay;
          varying vec4 vRoom;
          varying vec4 vMeta;
          ${NOISE_GLSL}
          float hHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }`)
        .replace('#include <color_fragment>', `
          if (vP.x < -vRoom.x || vP.x > vRoom.y || vP.y < -vRoom.z || vP.y > vRoom.w) discard;
          vec3 hN = vec3(0.0, 0.0, 1.0);
          vec3 hGlow = vec3(0.0);
          float hAlpha = 1.0;
          vec3 hCol;
          {
            float R = vMeta.x * 0.5, seed = vMeta.y;
            vec4 nA = field4(vP * 0.55 + seed * 17.0), nB = field4(vP * 2.3 + seed * 5.0), nC = field4(vP * 9.0);
            float ang = atan(vP.y, vP.x);
            float lobe = field4(vec2(cos(ang), sin(ang)) * 1.6 + seed * 9.0).r;
            // 0 at the centre, 1 at the edge of the damage; masonry breaks in steps, not curves.
            float e = length(vP * vec2(1.0, 1.08)) / (R * (0.66 + 0.75 * lobe)) + (nB.r - 0.5) * 0.24 + (nC.g - 0.5) * 0.07;
            float storey = 3.7;
            float yAbs = vP.y + vMeta.z;
            float inFloor = fract(yAbs / storey) * storey;
            float slab = 0.34;
            // The floor slabs' edges stick out into the hole further than the wall between them.
            float slabEdge = step(inFloor, slab) * step(0.0, yAbs);
            float through = 0.66 - slabEdge * (0.16 + 0.22 * nB.g);
            if (e < through) {
              vec3 rd = normalize(vRay);
              float inward = max(-rd.z, 0.05);
              float lvl = floor(yAbs / storey);
              float roomW = 5.5;
              float cx = vP.x + seed * 11.0;
              float h0 = hHash(vec2(lvl, floor(cx / roomW)) + seed);
              float depth = 4.0 + 3.5 * h0;
              float ty = rd.y > 0.0 ? (storey - inFloor) / max(rd.y, 1e-3) : (inFloor - slab) / max(-rd.y, 1e-3);
              float fx = fract(cx / roomW) * roomW;
              float tx = rd.x > 0.0 ? (roomW - fx) / max(rd.x, 1e-3) : fx / max(-rd.x, 1e-3);
              float tz = depth / inward;
              float t = min(ty, min(tx, tz));
              vec3 hit = vec3(vP, 0.0) + rd * t;
              vec3 paint = mix(vec3(0.5, 0.47, 0.4), mix(vec3(0.34, 0.42, 0.44), vec3(0.52, 0.44, 0.36), step(0.5, h0)), step(0.3, h0));
              vec2 muv;
              if (t == ty) {
                hN = vec3(0.0, rd.y > 0.0 ? -1.0 : 1.0, 0.0);
                muv = hit.xz;
                // Broken stuff all over the floor; a bare ceiling with its tiles down.
                paint = rd.y > 0.0 ? vec3(0.42, 0.41, 0.38) : mix(vec3(0.24, 0.21, 0.18), vec3(0.4, 0.37, 0.33), step(0.52, field4(muv * 2.6).r));
              } else if (t == tz) {
                hN = vec3(0.0, 0.0, 1.0);
                muv = hit.xy;
                // A doorway in some of the back walls.
                float dx = abs(fract((hit.x + seed * 11.0) / roomW) * roomW - 1.4 - 2.0 * h0);
                float hy = hit.y + vMeta.z - lvl * storey - slab;
                paint = mix(paint, vec3(0.03), step(dx, 0.5) * step(hy, 2.1));
              } else {
                hN = vec3(rd.x > 0.0 ? -1.0 : 1.0, 0.0, 0.0);
                muv = hit.zy;
              }
              vec4 g = field4(muv * 1.1 + seed);
              hCol = paint * (0.55 + 0.75 * g.r);
              // Scorched, and darker the deeper in.
              hCol *= mix(0.5, 1.0, smoothstep(0.3, 0.6, g.b));
              hCol *= 1.5 * exp(-t * 0.2) + 0.12;
              // The shadow of the lip on what is just behind it.
              hCol *= 0.45 + 0.55 * smoothstep(through, through - 0.25, e);
              float lit = step(0.45, h0) * smoothstep(0.0, 4.0, vMeta.w - uTime);
              if (lit > 0.0) {
                float hy = hit.y + vMeta.z - lvl * storey - slab;
                float fl = 0.65 + 0.35 * sin(uTime * 13.0 + h0 * 40.0) * sin(uTime * 7.3 + hit.x);
                float lick = field4(vec2(hit.x * 1.2, hy * 0.8 - uTime * 1.9) + seed).r;
                hGlow = vec3(1.0, 0.36, 0.08) * uHdr * lit * fl * (0.22 * exp(-hy * 0.8) + 1.5 * step(t, tz + 0.01) * smoothstep(0.5, 0.75, lick - hy * 0.12) * step(tz - 0.01, t));
              }
              // Reinforcing bars across the edge of the breach, bent where they were torn.
              vec2 bend = (nA.gb - 0.5) * 0.5 * smoothstep(0.35, 0.66, e);
              vec2 bar = abs(fract((vP + bend) / 0.42) - 0.5) * 0.42;
              float near = smoothstep(through - 0.34 * nB.b - 0.06, through - 0.02, e);
              float px = length(fwidth(vP));
              float rod = (1.0 - smoothstep(0.016, 0.016 + px, min(bar.x, bar.y))) * step(0.5, near + 0.35 * nB.r) * (1.0 - smoothstep(0.04, 0.12, px));
              hCol = mix(hCol, vec3(0.2, 0.11, 0.07), rod);
              hGlow *= 1.0 - rod;
              hN = mix(hN, vec3(0.0, 0.0, 1.0), rod);
            } else if (e < 1.0) {
              // The spalled lip: raw concrete sloping in toward the hole, aggregate showing.
              float k = (e - through) / (1.0 - through);
              vec2 dir = normalize(vP + 1e-4);
              hN = normalize(vec3(-dir * (1.1 - k) + (vec2(nB.g, nC.r) - 0.5) * 1.5, 0.75));
              float grit = nC.r;
              hCol = mix(vec3(0.5, 0.48, 0.45), vec3(0.38, 0.36, 0.33), nB.b) * (0.6 + 0.75 * grit);
              hCol = mix(hCol, vec3(0.42, 0.26, 0.19) * (0.7 + 0.6 * grit), step(0.62, nA.a) * 0.8);
              hCol *= mix(0.42, 1.0, smoothstep(0.0, 0.5, k));
              hCol = mix(hCol, vec3(0.05, 0.045, 0.04), smoothstep(0.55, 0.8, nA.r) * 0.75);
              hAlpha = 1.0 - smoothstep(0.93, 1.0, e);
              hAlpha = max(hAlpha, 0.55);
            } else {
              // Cracks running out through the wall, and soot fading with them.
              float crack = 1.0 - smoothstep(0.0, 0.035 / e, abs(nA.r - 0.5) * (0.6 + nB.r));
              crack *= 1.0 - smoothstep(1.1, 1.75, e);
              float soot = (1.0 - smoothstep(0.95, 1.7, e)) * (0.35 + 0.7 * nA.g) * 0.8;
              hCol = vec3(0.035, 0.032, 0.03);
              hAlpha = max(crack * 0.85, soot);
              if (hAlpha < 0.01) discard;
            }
          }
          diffuseColor = vec4(pow(hCol, vec3(2.2)), hAlpha);`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
          {
            // The wall's own frame, from the quad's normal and the world's up.
            vec3 hU = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
            vec3 hT = normalize(cross(hU, normal));
            normal = normalize(hT * hN.x + hU * hN.y + normal * hN.z);
          }`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += hGlow;');
    };
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 4;
    parent.add(this.mesh);
  }

  add(h: WallHole): void {
    this.blasts.push(h);
    this.join(h.id);
    while (this.list.length > MAX || this.blasts.length > MAX_BLASTS) this.join(this.blasts.shift()!.id);
  }

  /** Drop all of a building's holes. */
  remove(id: string): void {
    this.blasts = this.blasts.filter((h) => h.id !== id);
    this.join(id);
  }

  /** A building's top came off `cut` metres up: drop the holes that `gone` says went with it, and end the rest there. */
  shear(id: string, cut: number, gone: (over: number) => boolean): void {
    this.blasts = this.blasts.filter((h) => h.id !== id || !gone(h.over));
    for (const h of this.blasts) if (h.id === id) h.room[3] = Math.min(h.room[3], Math.max(0, cut - h.over));
    this.join(id);
  }

  /**
   * Work out a building's holes from its blasts. A second blast into the same breach tears it wider
   * instead of overlapping it, and a wider one takes in blasts from further off, so the outcome hangs
   * on which came first. Players hear of each other's blasts in different orders, so they are always
   * gone through in the order of their numbers, not as they came.
   */
  private join(id: string): void {
    const holes: WallHole[] = [];
    const inOrder = this.blasts.filter((h) => h.id === id).sort((a, b) => a.n - b.n || (a.by < b.by ? -1 : a.by > b.by ? 1 : 0));
    for (const h of inOrder) {
      const o = holes.find((q) => q.nx * h.nx + q.nz * h.nz >= 0.9 && Math.hypot(q.x - h.x, q.y - h.y, q.z - h.z) <= (q.size + h.size) * 0.2);
      if (o) {
        o.size = Math.min(14, Math.hypot(o.size, h.size * 0.8));
        o.burnUntil = Math.max(o.burnUntil, h.burnUntil);
      } else holes.push({ ...h });
    }
    this.list = this.list.filter((h) => h.id !== id).concat(holes);
    this.dirty = true;
  }

  update(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.list.forEach((h, i) => {
      const s = h.size * 1.7;
      // Columns: along the wall, up, out.
      _m.set(h.nz * s, 0, h.nx * s, h.x, 0, s, 0, h.y, -h.nx * s, 0, h.nz * s, h.z, 0, 0, 0, 1);
      this.mesh.setMatrixAt(i, _m);
      this.room.setXYZW(i, ...h.room);
      this.meta.setXYZW(i, h.size, Math.abs(Math.sin(h.x * 3.1 + h.y * 1.7 + h.z * 2.3)), h.over, h.burnUntil);
    });
    this.mesh.count = this.list.length;
    this.mesh.instanceMatrix.needsUpdate = this.room.needsUpdate = this.meta.needsUpdate = true;
  }
}

const _m = new THREE.Matrix4();
