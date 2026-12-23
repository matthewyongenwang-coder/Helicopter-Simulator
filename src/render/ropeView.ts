import * as THREE from 'three';
import type { Rope } from '../game/squads';
import type { Engine } from './engine';

/** Ropes at once: two hanging, earlier ones still falling, and other players' on theirs. */
const MOST = 16;
/** Thicker than a real one (4 cm), or it would be lost against the ground from the chase camera. */
const THICK = 0.035;

/** Draws the ropes soldiers come down (Transport moves them): one mesh, nothing when there are none. */
export class RopeView {
  private mesh: THREE.InstancedMesh;
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
  private s = new THREE.Vector3();
  private q = new THREE.Quaternion();
  private m = new THREE.Matrix4();
  private down = new THREE.Vector3(0, -1, 0);

  constructor(private engine: Engine, private lists: () => readonly (readonly Rope[])[]) {
    const g = new THREE.CylinderGeometry(THICK, THICK, 1, 6, 1).translate(0, -0.5, 0);
    this.mesh = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ color: 0x6f6a45, roughness: 1 }), MOST);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.visible = false;
    engine.scene.add(this.mesh);
  }

  update(): void {
    const ropes = this.lists().flat(), n = Math.min(MOST, ropes.length);
    this.mesh.visible = n > 0;
    if (!n) return;
    for (let i = 0; i < n; i++) {
      const r = ropes[i];
      this.engine.toScene(r.x, r.y, r.z, this.a);
      this.engine.toScene(r.fx, r.fy, r.fz, this.b).sub(this.a);
      const len = Math.max(0.05, this.b.length());
      this.q.setFromUnitVectors(this.down, this.b.divideScalar(len));
      this.mesh.setMatrixAt(i, this.m.compose(this.a, this.q, this.s.set(1, len * r.out, 1)));
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
