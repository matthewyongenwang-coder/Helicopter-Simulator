import * as THREE from 'three';
import { FlagState, TEAM_COLORS, type Match } from '../game/match';
import type { Engine } from './engine';

const NEUTRAL = new THREE.Color(0xd8d2c4);
const TEAM = TEAM_COLORS.map((c) => new THREE.Color(c));

interface Banner {
  root: THREE.Group;
  cloth: THREE.MeshStandardMaterial;
  ring?: THREE.MeshBasicMaterial;
}

/**
 * The match in the world: capture zones as painted rings with a flag that takes
 * the colour of whoever holds them, and the two teams' flags for capture the flag
 * (at their base, lying where they fell, or flying over whoever carries them).
 */
export class MatchView {
  private group = new THREE.Group();
  private zones: Banner[] = [];
  private flags: Banner[] = [];
  private pole = new THREE.CylinderGeometry(0.09, 0.12, 12, 8).translate(0, 6, 0);
  private cloth = new THREE.PlaneGeometry(3.6, 2.2, 8, 3).translate(1.8, 0, 0);
  private poleMat = new THREE.MeshStandardMaterial({ color: 0xb8bcc2, roughness: 0.4, metalness: 0.6 });
  private time = 0;

  constructor(private engine: Engine, private match: Match, private ground: (x: number, z: number) => number, private carrierAt: (id: number) => { x: number; y: number; z: number } | null) {
    for (const z of match.zoneList()) {
      const b = this.banner(true, z.r);
      b.root.position.set(z.x, Math.max(0, ground(z.x, z.z)), z.z);
      this.zones.push(b);
    }
    if (match.mode === 'ctf') for (const t of [0, 1]) this.flags.push(this.banner(false, 0, TEAM[t]));
    this.group.matrixAutoUpdate = false;
    engine.scene.add(this.group);
  }

  private banner(zone: boolean, r: number, color = NEUTRAL): Banner {
    const root = new THREE.Group();
    const pole = new THREE.Mesh(this.pole, this.poleMat);
    pole.castShadow = true;
    root.add(pole);
    const clothMat = new THREE.MeshStandardMaterial({ color, roughness: 0.8, side: THREE.DoubleSide, emissive: color, emissiveIntensity: 0.25 });
    const cloth = new THREE.Mesh(this.cloth, clothMat);
    cloth.position.y = 10.6;
    cloth.name = 'cloth';
    root.add(cloth);
    let ring: THREE.MeshBasicMaterial | undefined;
    if (zone) {
      ring = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
      const m = new THREE.Mesh(new THREE.RingGeometry(r - 2.2, r, 96).rotateX(-Math.PI / 2), ring);
      m.position.y = 0.6;
      m.renderOrder = 3;
      root.add(m);
    }
    this.group.add(root);
    return { root, cloth: clothMat, ring };
  }

  update(dt: number): void {
    this.time += dt;
    const o = this.engine.origin, s = this.match.state;
    this.group.position.set(-o.x, 0, -o.z);
    this.group.updateMatrix();
    this.group.matrixWorldNeedsUpdate = true;
    this.zones.forEach((b, i) => {
      const own = s.owners[i];
      const c = own >= 0 ? TEAM[own] : NEUTRAL;
      // While a zone is being taken it blends toward the side pulling it.
      const p = s.zones[i];
      const toward = p < 0 ? TEAM[0] : TEAM[1];
      const col = own >= 0 ? c : NEUTRAL.clone().lerp(toward, Math.min(1, Math.abs(p)));
      b.cloth.color.copy(col);
      b.cloth.emissive.copy(col);
      b.ring?.color.copy(col);
      this.wave(b);
    });
    this.flags.forEach((b, t) => {
      const f = s.flags[t];
      let x = f.x, z = f.z, y = Math.max(0, this.ground(x, z));
      if (f.state === FlagState.Carried) {
        const c = this.carrierAt(f.carrier);
        if (c) {
          x = c.x;
          y = c.y + 1.5;
          z = c.z;
        }
      }
      b.root.position.set(x, y, z);
      b.root.rotation.z = f.state === FlagState.Dropped ? 1.2 : 0;
      this.wave(b);
    });
  }

  private wave(b: Banner): void {
    const cloth = b.root.getObjectByName('cloth');
    if (cloth) cloth.rotation.y = Math.sin(this.time * 1.7 + b.root.position.x) * 0.25;
  }

  dispose(): void {
    this.engine.scene.remove(this.group);
  }
}
