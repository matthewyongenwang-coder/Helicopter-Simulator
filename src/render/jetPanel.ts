import * as THREE from 'three';
import type { Draw, InteriorKit } from './vehicleInteriors';

// One baked sheet per occupied flight deck. Keep all engraved plates in one
// batch, including the translucent lettering on the warning light lenses.
const regions = {
  bezel: [0, 0, 384, 384], dial: [384, 0, 192, 192], switches: [576, 0, 224, 384],
  vent: [800, 0, 224, 192], type: [384, 192, 192, 128], eject: [384, 320, 192, 64],
  master: [800, 192, 224, 64], warning: [800, 256, 224, 64],
  lock: [800, 320, 224, 64], power: [800, 384, 224, 64],
  defrost: [0, 384, 800, 128], selector: [800, 448, 224, 64],
};
type Plate = keyof typeof regions;
const names: Record<string, string> = { f16: 'F-16C', f22: 'F-22A', f35: 'F-35A', a10: 'A-10C', b52: 'B-52H', ac130: 'AC-130U' };

function panelMap(id: string) {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 512;
  const g = c.getContext('2d')!;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const lettering: Partial<Record<Plate, string>> = {
    master: 'CAUTION', warning: 'WARNING',
    lock: id === 'ac130' ? 'ORBIT' : id === 'b52' ? 'BAY' : 'LOCK',
    power: id === 'ac130' ? 'TRACK' : id === 'b52' ? 'RUN' : 'A / B',
  };
  const fill = (x: number, y: number, w: number, h: number, color: string) => {
    g.fillStyle = color; g.fillRect(x, y, w, h);
  };
  const text = (label: string, x: number, y: number, size: number, color = '#eef3da') => {
    g.fillStyle = color; g.font = 'bold ' + size + 'px Arial'; g.fillText(label, x, y);
  };
  for (const name of Object.keys(regions) as Plate[]) {
    const [x, y, w, h] = regions[name];
    g.save(); g.translate(x, y); g.beginPath(); g.rect(0, 0, w, h); g.clip();
    const lamp = lettering[name];
    if (lamp) {
      text(lamp, w / 2, 34, 40);
    } else {
      fill(0, 0, w, h, '#151a1d');
      fill(4, 4, w - 8, h - 8, '#505758');
      fill(6, 6, w - 12, h - 12, '#242a2d');
      for (const sx of [15, w - 15]) for (const sy of [15, h - 15]) {
        g.fillStyle = '#090b0d'; g.beginPath(); g.arc(sx, sy, 10, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#757d7f'; g.beginPath(); g.arc(sx, sy - 1, 7, 0, Math.PI * 2); g.fill();
        fill(sx - 5, sy - 2, 10, 2, '#101012');
      }
      if (name === 'bezel') {
        fill(31, 31, 322, 322, '#070c0e');
        for (let i = 0; i < 5; i++) {
          for (const k of [0, 1, 2, 3]) {
            g.save(); g.translate(192, 192); g.rotate(k * Math.PI / 2);
            fill(-144 + i * 61, -180, 44, 23, '#0e1012');
            fill(-134 + i * 61, -158, 24, 3, '#a5a98e');
            g.restore();
          }
        }
      } else if (name === 'switches') {
        text('ELECTRICAL', 112, 31, 23);
        for (const [i, label] of ['BATT', 'GEN', 'BUS', 'INV', 'LTS', 'TEST'].entries()) {
          const dx = 57 + i % 2 * 110, dy = 70 + Math.floor(i / 2) * 104;
          text(label, dx, dy, 20);
          fill(dx - 35, dy + 14, 70, 50, '#121719');
          text('OFF', dx, dy + 75, 14, '#b1b7a7');
        }
      } else if (name === 'vent') {
        for (let j = 0; j < 9; j++) {
          fill(18, 22 + j * 14, 188, 10, '#070b0e');
          fill(18, 22 + j * 14, 188, 2, '#8a928e');
        }
        text('CABIN AIR', 112, 165, 21);
      } else if (name === 'defrost') {
        for (let i = 27; i < w - 16; i += 19) {
          fill(i, 21, 10, 4, '#b4a284'); fill(i, 104, 10, 4, '#b4a284');
          fill(i, 38, 11, 52, '#090c0f'); fill(i, 87, 11, 4, '#747d7b');
        }
      } else if (name === 'type') {
        text(names[id], 96, 45, 37);
        text('PITOT   HEAT', 96, 91, 19, '#f6c580');
      } else if (name === 'eject') {
        for (let j = -20; j < w; j += 28) {
          g.fillStyle = '#e8af25'; g.beginPath(); g.moveTo(j, 0); g.lineTo(j + 14, 0);
          g.lineTo(j + 40, h); g.lineTo(j + 26, h); g.fill();
        }
        fill(24, 4, 144, 56, '#141618'); text('JETTISON', 96, 33, 27);
      } else if (name === 'selector') {
        text('BRT      DIM', 112, 32, 25);
      }
    }
    g.restore();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export const flightStrip: Draw = (g, { tel, veh }) => {
  g.fillStyle = '#06110e'; g.fillRect(0, 0, 512, 80);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const read = (x: number, name: string, n: string) => {
    g.fillStyle = '#bdd5c5'; g.font = 'bold 18px Menlo, monospace'; g.fillText(name, x, 15);
    g.fillStyle = '#7dffb0'; g.font = 'bold 40px Menlo, monospace'; g.fillText(n, x, 52);
  };
  const heading = ((Math.round(tel.heading * 180 / Math.PI) % 360) + 360) % 360;
  read(65, 'HDG', String(heading).padStart(3, '0'));
  read(192, 'MACH', (veh.mach ?? 0).toFixed(2));
  read(321, 'G', tel.gLoad.toFixed(1));
  read(446, 'FUEL %', String(Math.round(tel.fuelFraction * 100)));
};

const at = (x: number, y: number, z: number, tilt = 0) => new THREE.Matrix4().makeRotationX(tilt).setPosition(x, y, z);
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

export class JetPanel {
  private ink: THREE.MeshStandardMaterial;

  constructor(private kit: InteriorKit, private id: string) {
    const map = kit.keep(panelMap(id));
    this.ink = kit.keep(new THREE.MeshStandardMaterial({
      map, roughness: 0.68, metalness: 0.18, alphaTest: 0.3, emissiveMap: map, emissive: 0xe7f6d4, emissiveIntensity: 0.55,
    }));
  }

  light(night: number) {
    this.ink.emissive.setRGB(0.83 - night * 0.48, 0.95, 0.75 - night * 0.26);
    this.ink.emissiveIntensity = 0.55 + 0.22 * night;
  }

  plate(name: Plate, w: number, h: number, m: THREE.Matrix4) {
    const [x, y, width, height] = regions[name];
    const geo = new THREE.PlaneGeometry(w, h), uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (x + 1 + (width - 2) * uv.getX(i)) / 1024, 1 - (y + 1 + (height - 2) * (1 - uv.getY(i))) / 512);
    }
    this.kit.quad(geo.applyMatrix4(m), this.ink);
  }

  // Knurled brightness controls, recessed grille and a stitched glare pad.
  coaming(x: number, y: number, z: number, width: number, depth: number) {
    const { M } = this.kit;
    this.plate('defrost', width, depth, at(x, y, z, -Math.PI / 2));
    if (width > 0.5) x += Math.sign(x) * (width / 2 - 0.045);
    this.kit.put(box(0.112, 0.042, 0.036), M.bezel, at(x, y - 0.026, z + depth / 2 + 0.02));
    this.plate('selector', 0.106, 0.036, at(x, y - 0.026, z + depth / 2 + 0.0386));
    for (const dir of [-1, 1]) {
      const px = x + dir * 0.044;
      this.kit.put(new THREE.CylinderGeometry(0.011, 0.013, 0.021, 10).rotateX(Math.PI / 2), M.key,
        at(px, y - 0.026, z + depth / 2 + 0.049));
      this.kit.put(box(0.002, 0.008, 0.002), M.cream, at(px, y - 0.023, z + depth / 2 + 0.06));
    }
  }

  switches(m: THREE.Matrix4, w: number, h: number) {
    const { M } = this.kit;
    const pos = (x: number, y: number, z: number) => m.clone().multiply(at(x, y, z));
    this.kit.put(box(w, h, 0.015), M.bezel, pos(0, 0, 0.0075));
    this.plate('switches', w, h, pos(0, 0, 0.0156));
    for (const side of [-1, 1]) for (let row = 0; row < 3; row++) {
      const x = side * w * 0.245, y = h * (0.217 - row * 104 / 384);
      this.kit.put(new THREE.CylinderGeometry(0.007, 0.008, 0.008, 8).rotateX(Math.PI / 2), M.steel, pos(x, y, 0.02));
      this.kit.put(new THREE.CylinderGeometry(0.002, 0.003, 0.016, 6).rotateX(1.12), M.metal, pos(x, y + 0.003, 0.028));
      if (row === 0) for (const n of [-1, 1]) this.kit.put(box(0.004, 0.024, 0.018), M.red, pos(x + n * 0.01, y, 0.024));
    }
  }

  strip(x: number, y: number, z: number, w: number) {
    const h = w * 0.156;
    this.kit.put(box(w + 0.015, h + 0.012, 0.018), this.kit.M.bezel, at(x, y, z));
    this.kit.flightReadout(flightStrip, w, h, at(x, y, z + 0.0095));
  }

  // The warning lights still use their own live materials beneath the lettering.
  labels(xs: number[], y: number, z: number, width: number) {
    const names = ['master', 'warning', 'lock', 'power'] as const;
    xs.forEach((x, i) => {
      if (i === 3 && this.id === 'a10') return;
      this.plate(names[i], width * (i > 1 && this.id !== 'b52' ? 0.74 : 1), width * 0.33, at(x, y, z));
    });
  }
}
