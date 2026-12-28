import * as THREE from 'three';
import type { InstrumentFeed } from './cockpitDisplays';
import { liveTexture } from './cockpitDisplays';

type Rect = [number, number, number, number];
const plates = {
  bezel: [0, 0, 384, 384],
  switches: [384, 0, 224, 384],
  dial: [608, 0, 192, 192],
  vent: [800, 0, 224, 192],
  grab: [608, 192, 416, 64],
  data: [608, 256, 416, 128],
  strip: [0, 384, 1024, 128],
} satisfies Record<string, Rect>;

function plane(w: number, h: number, rect: Rect, width: number, height: number) {
  const geo = new THREE.PlaneGeometry(w, h);
  const uv = geo.attributes.uv;
  const [x, y, sx, sy] = rect;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, (x + 1 + (sx - 2) * uv.getX(i)) / width, 1 - (y + 1 + (sy - 2) * (1 - uv.getY(i))) / height);
  }
  return geo;
}

export function plate(kind: keyof typeof plates, w: number, h: number) {
  return plane(w, h, plates[kind], 1024, 512);
}

/** Painted legends, knurling and recessed fasteners share one baked map. */
export function instrumentPaint(name: string, limit: number, military: boolean) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 512;
  const g = c.getContext('2d')!;
  g.textBaseline = 'middle';
  g.textAlign = 'center';
  const text = (label: string, x: number, y: number, size: number, col = '#eee8d7') => {
    g.font = 'bold ' + size + 'px Menlo, monospace';
    g.fillStyle = col;
    g.fillText(label, x, y);
  };
  const box = (x: number, y: number, w: number, h: number, col: string) => {
    g.fillStyle = col;
    g.fillRect(x, y, w, h);
  };
  const screw = (x: number, y: number) => {
    for (const [r, color] of [[7, '#141617'], [5, '#a3a6a3'], [3, '#6d716d']] as const) {
      g.fillStyle = color;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    box(x - 4, y - 1, 8, 2, '#24272b');
  };
  for (const [key, rect] of Object.entries(plates)) {
    const [x, y, w, h] = rect;
    g.save();
    g.translate(x, y);
    g.beginPath(); g.rect(0, 0, w, h); g.clip();
    const base = military ? '#484d48' : '#454b52';
    box(0, 0, w, h, '#121516');
    box(3, 3, w - 6, h - 6, '#767d7b');
    box(5, 6, w - 10, h - 11, key === 'switches' || key === 'dial' ? base : '#272b2d');
    if (key === 'bezel') {
      for (const side of [0, 1]) for (let i = 0; i < 4; i++) {
        const x = side ? 363 : 21, y = 73 + 59 * i;
        box(x - 11, y - 19, 22, 38, '#0f1112');
        box(x - 8, y - 16, 16, 2, '#c6ccca');
      }
      text('BRT     •     DISPLAY     •     DIM', 192, 18, 13);
      text('NAV     ENG    MENU    AUX    CLR', 192, 367, 13);
      box(28, 31, 328, 319, '#070a0d');
      for (const x of [13, 371]) for (const y of [14, 370]) screw(x, y);
    } else if (key === 'switches') {
      text('ELECTRICAL', 112, 28, 19);
      box(15, 46, 194, 2, '#cfd0bc');
      for (let i = 0; i < 3; i++) {
        const y = 100 + 88 * i;
        text(['BATT', 'GEN', 'BUS'][i], 54, y - 30, 17);
        text(['AVION', 'INV', 'PITOT'][i], 166, y - 30, 17);
        for (const x of [54, 166]) {
          box(x - 23, y - 15, 46, 36, '#151718');
          text('OFF', x, y + 32, 12);
        }
      }
      box(16, 325, 192, 38, '#212525');
      text('DC  •  28 V', 112, 345, 17, '#d5b46d');
    } else if (key === 'vent') {
      for (let j = 0; j < 11; j++) {
        box(20, 17 + 13 * j, 184, 10, '#090d0e');
        box(20, 17 + 13 * j, 184, 2, '#6d7574');
      }
      text('CABIN AIR', 112, 171, 17);
    } else if (key === 'grab') {
      box(0, 0, w, h, '#e4ac31');
      for (let x = -24; x < w; x += 45) {
        g.fillStyle = '#191b1a';
        g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 20, 0); g.lineTo(x - 10, h); g.lineTo(x - 30, h); g.fill();
      }
      box(84, 4, 248, 56, '#171818');
      text('EMERGENCY EXIT', 208, 34, 25);
    } else if (key === 'data') {
      text(name.toUpperCase(), 208, 34, 33);
      box(28, 61, 360, 2, '#b5b5ac');
      text(limit ? 'VNE   ' + limit + '   KT' : 'FLIGHT  DECK', 208, 92, 31, '#f2bd67');
    } else if (key === 'strip') {
      for (let x = 18; x < 1020; x += 24) {
        box(x, 22, 11, 6, '#817965'); box(x, 98, 11, 6, '#817965');
        box(x, 44, 10, 42, '#0e1112');
      }
    }
    if (key !== 'bezel' && key !== 'grab') {
      for (const x of [14, w - 14]) for (const y of [14, h - 14]) screw(x, y);
    }
    g.restore();
  }
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

/** The compass card and glareshield readouts share one small upload with the
 * warning legends, on the existing cockpit display refresh cadence. */
export function standbyInstruments() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 192;
  const g = c.getContext('2d')!;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const readout = (label: string, n: number, x: number) => {
    g.fillStyle = '#b4c3c2'; g.font = 'bold 16px Menlo, monospace'; g.fillText(label, x, 14);
    g.fillStyle = '#96f8c3'; g.font = 'bold 38px Menlo, monospace'; g.fillText(String(n), x, 46);
  };
  const draw = ({ tel: t, engine }: InstrumentFeed) => {
    const heading = (360 + t.heading * 180 / Math.PI) % 360;
    g.fillStyle = '#0b1012'; g.fillRect(0, 0, 512, 192);
    readout('HDG', Math.round(heading) % 360, 61);
    readout('RAD ALT   M', Math.max(0, Math.round(t.radarAlt)), 203);
    readout('ROTOR   %', Math.round(t.rotorRpm * 100), 346);
    readout('FUEL   %', Math.round(t.fuelFraction * 100), 462);
    g.fillStyle = '#182021'; g.fillRect(0, 76, 262, 110);
    g.save(); g.beginPath(); g.rect(0, 76, 262, 110); g.clip();
    for (let a = Math.floor(heading / 5) * 5 - 30; a <= heading + 30; a += 5) {
      const x = 131 + (a - heading) * 4.7, deg = (a + 360) % 360;
      g.fillStyle = '#faf0c9'; g.fillRect(x - 2, 82, 4, deg % 10 ? 12 : 23);
      if (deg % 15 === 0) {
        g.font = 'bold 38px Menlo, monospace';
        g.fillText(['N', 'E', 'S', 'W'][deg / 90] ?? String(deg), x, 139);
      }
    }
    g.fillStyle = '#ff9735'; g.fillRect(129, 77, 4, 107);
    g.restore();
    g.fillStyle = (engine === 'failed' || t.health < 0.35) && Math.floor(t.time * 2.5) % 2 === 0 ? '#ff2916' : '#551b17';
    g.fillRect(272, 84, 114, 92);
    g.fillStyle = t.warnings || t.fuelFraction < 0.15 ? '#ffab12' : '#573814';
    g.fillRect(393, 84, 114, 92);
    g.fillStyle = '#f6e3c1'; g.font = 'bold 24px Arial';
    for (const x of [329, 450]) g.fillText('MASTER', x, 114);
    g.fillText('WARN', 329, 146); g.fillText('CAUT', 450, 146);
  };
  return {
    texture: liveTexture(c), draw,
    readout: () => plane(0.29, 0.041, [0, 0, 512, 70], 512, 192),
    compass: () => plane(0.094, 0.041, [0, 76, 262, 110], 512, 192),
    lamps: () => plane(0.109, 0.038, [270, 82, 239, 96], 512, 192),
  };
}
