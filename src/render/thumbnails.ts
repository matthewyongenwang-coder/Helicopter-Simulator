import * as THREE from 'three';
import { isFoot, VEHICLES } from '../data/vehicles';
import { buildNuke } from './nukeModel';
import { buildVehicleModel } from './vehicleModels';

/** A small throwaway renderer with the hangar's light, or null without WebGL. */
function studio(width: number, height: number): { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera } | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(width, height, false);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.9;

  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xfff1dc, 0x2a2118, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 2.6);
  key.position.set(6, 10, -4);
  const rim = new THREE.DirectionalLight(0xffc77a, 1.4);
  rim.position.set(-8, 4, 8);
  scene.add(key, rim);
  const camera = new THREE.PerspectiveCamera(24, width / height, 0.1, 500);
  return { renderer, scene, camera };
}

/** The nuclear bomb on its own, side on and a little from the front, for the B-52's page. '' without WebGL. */
export function renderNuke(width = 640, height = 230): string {
  const S = studio(width, height);
  if (!S) return '';
  const { renderer, scene, camera } = S, m = buildNuke();
  scene.add(m.root);
  camera.position.set(9.2, 1.7, -4.4);
  camera.lookAt(0, 0, 0);
  camera.fov = 10.2;
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL('image/png');
  renderer.dispose();
  renderer.forceContextLoss();
  return url;
}

/**
 * Still pictures of each aircraft for the menu cards, rendered once with a small
 * throwaway renderer. Returns PNG data URLs keyed by aircraft id; an id is missing
 * if WebGL is unavailable.
 */
export function renderThumbnails(ids: readonly string[], width = 360, height = 200): Record<string, string> {
  const out: Record<string, string> = {}, S = studio(width, height);
  if (!S) return out;
  const { renderer, scene, camera } = S;
  // Three-quarter view from the right, a little in front and above.
  const view = new THREE.Vector3(1, 0.32, -0.62).normalize();
  const box = new THREE.Box3(), centre = new THREE.Vector3(), size = new THREE.Vector3();

  for (const id of ids) {
    const d = VEHICLES[id];
    if (!d) continue;
    const m = buildVehicleModel(d);
    m.rotorBlur.visible = false;
    m.tailBlur.visible = false;
    m.cockpit.visible = false;
    m.landingLight.visible = false;
    scene.add(m.root);
    m.root.updateMatrixWorld(true);
    box.setFromObject(m.exterior);
    box.getCenter(centre);
    box.getSize(size);
    // Fit the bounding sphere to the narrower of the two view angles, then come closer: the
    // sphere is mostly rotor or wing, and the hull is what tells one from another.
    const radius = size.length() / 2;
    const vFov = THREE.MathUtils.degToRad(camera.fov);
    const fit = Math.min(vFov, 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect));
    const dist = (radius / Math.sin(fit / 2)) * (isFoot(d) ? 0.9 : 0.5);
    camera.position.copy(centre).addScaledVector(view, dist);
    camera.lookAt(centre);
    renderer.render(scene, camera);
    out[id] = renderer.domElement.toDataURL('image/png');
    scene.remove(m.root);
    m.dispose();
  }
  renderer.dispose();
  renderer.forceContextLoss();
  return out;
}
