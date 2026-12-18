import * as THREE from 'three';
import type { Telemetry } from '../sim/types';

/** Flight values the cockpit instruments read, refreshed while the cockpit is in view. */
export interface InstrumentFeed {
  tel: Telemetry;
  /** World position, for the moving map's track. */
  x: number;
  z: number;
  engine: string;
  engines: number;
}

const FONT = '"SF Mono", Menlo, Consolas, monospace';
const KT = 1.943844;
const D = 180 / Math.PI;

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** A texture redrawn often: no mipmaps to rebuild on every upload. */
export function liveTexture(c: HTMLCanvasElement): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  t.anisotropy = 4;
  return t;
}

function line(g: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number): void {
  g.beginPath();
  g.moveTo(x0, y0);
  g.lineTo(x1, y1);
  g.stroke();
}

const mod = (a: number, n: number) => ((a % n) + n) % n;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

function engineValues(f: InstrumentFeed): { tq: number; tot: number; ng: number; nr: number; nf: number } {
  const t = f.tel;
  const on = f.engine === 'running', start = f.engine === 'starting';
  const tq = on ? t.torque * 100 : 0;
  const ng = on ? 74 + 24 * clamp(t.torque, 0, 1.1) : start ? 20 + 40 * t.rotorRpm : 0;
  const tot = on ? 430 + 380 * clamp(t.torque, 0, 1.2) : start ? 200 + 500 * t.rotorRpm : 25;
  const nr = t.rotorRpm * 100;
  return { tq, tot, ng, nr, nf: on || start ? nr : 0 };
}

/** A vertical scrolling tape (airspeed or altitude) with a boxed readout. */
function tape(g: CanvasRenderingContext2D, x: number, w: number, cy: number, value: number, ppu: number, minor: number, major: number, right: boolean, floor0: boolean): void {
  g.save();
  g.beginPath();
  g.rect(x, 18, w, 196);
  g.clip();
  g.fillStyle = 'rgba(14,18,24,0.82)';
  g.fillRect(x, 18, w, 196);
  g.strokeStyle = '#e8eaec';
  g.fillStyle = '#e8eaec';
  g.lineWidth = 1.5;
  g.font = `bold 12px ${FONT}`;
  g.textBaseline = 'middle';
  g.textAlign = right ? 'left' : 'right';
  const span = 110 / ppu;
  const i0 = Math.floor((value - span) / minor), i1 = Math.ceil((value + span) / minor);
  for (let i = i0; i <= i1; i++) {
    const v = i * minor;
    if (floor0 && v < 0) continue;
    const y = cy - (v - value) * ppu;
    const big = v % major === 0;
    const len = big ? 9 : 5;
    if (right) line(g, x, y, x + len, y);
    else line(g, x + w - len, y, x + w, y);
    if (big) g.fillText(String(v), right ? x + 12 : x + w - 12, y);
  }
  g.restore();
  // Readout box with a pointer into the tape.
  g.fillStyle = '#000';
  g.strokeStyle = '#e8eaec';
  g.lineWidth = 1.5;
  g.beginPath();
  if (right) {
    g.moveTo(x - 6, cy);
    g.lineTo(x + 2, cy - 11);
    g.lineTo(x + w, cy - 11);
    g.lineTo(x + w, cy + 11);
    g.lineTo(x + 2, cy + 11);
  } else {
    g.moveTo(x + w + 6, cy);
    g.lineTo(x + w - 2, cy - 11);
    g.lineTo(x, cy - 11);
    g.lineTo(x, cy + 11);
    g.lineTo(x + w - 2, cy + 11);
  }
  g.closePath();
  g.fill();
  g.stroke();
  g.fillStyle = '#fff';
  g.font = `bold 14px ${FONT}`;
  g.textAlign = 'center';
  g.fillText(String(Math.round(value)), x + w / 2, cy + 1);
}

/** Primary flight display: attitude, airspeed and altitude tapes, heading, vertical speed. */
export function drawPFD(g: CanvasRenderingContext2D, f: InstrumentFeed): void {
  const t = f.tel;
  const W = 256, cx = 128, cy = 112, ppd = 3.4;
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, W);
  g.save();
  g.beginPath();
  g.rect(0, 0, W, 220);
  g.clip();
  g.translate(cx, cy);
  g.rotate(-t.roll);
  g.translate(0, t.pitch * D * ppd);
  const sky = g.createLinearGradient(0, -260, 0, 0);
  sky.addColorStop(0, '#0b4597');
  sky.addColorStop(1, '#3d8ee0');
  g.fillStyle = sky;
  g.fillRect(-420, -800, 840, 800);
  const gnd = g.createLinearGradient(0, 0, 0, 260);
  gnd.addColorStop(0, '#8b5a2a');
  gnd.addColorStop(1, '#4a2c12');
  g.fillStyle = gnd;
  g.fillRect(-420, 0, 840, 800);
  g.strokeStyle = '#fff';
  g.lineWidth = 2;
  line(g, -420, 0, 420, 0);
  g.font = `bold 10px ${FONT}`;
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 1.5;
  for (let p = -40; p <= 40; p += 5) {
    if (!p) continue;
    const y = -p * ppd, w = p % 10 ? 12 : 26;
    line(g, -w, y, w, y);
    if (!(p % 10)) {
      g.fillText(String(Math.abs(p)), -w - 11, y);
      g.fillText(String(Math.abs(p)), w + 11, y);
    }
  }
  g.restore();
  // Roll scale and pointer.
  g.save();
  g.translate(cx, cy);
  g.strokeStyle = '#fff';
  g.fillStyle = '#fff';
  g.lineWidth = 2;
  g.beginPath();
  g.arc(0, 0, 82, (-150 * Math.PI) / 180, (-30 * Math.PI) / 180);
  g.stroke();
  for (const a of [-60, -45, -30, -20, -10, 10, 20, 30, 45, 60]) {
    const r = ((a - 90) * Math.PI) / 180, len = a % 30 === 0 ? 11 : 6;
    line(g, Math.cos(r) * 82, Math.sin(r) * 82, Math.cos(r) * (82 + len), Math.sin(r) * (82 + len));
  }
  g.beginPath();
  g.moveTo(0, -83);
  g.lineTo(-6, -93);
  g.lineTo(6, -93);
  g.fill();
  g.rotate(-t.roll);
  g.beginPath();
  g.moveTo(0, -80);
  g.lineTo(-7, -69);
  g.lineTo(7, -69);
  g.closePath();
  g.fill();
  g.restore();
  // Aircraft symbol.
  g.lineCap = 'square';
  for (const [col, w] of [['#000', 6], ['#ffd60a', 3]] as const) {
    g.strokeStyle = col;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(cx - 54, cy);
    g.lineTo(cx - 20, cy);
    g.lineTo(cx - 20, cy + 9);
    g.moveTo(cx + 54, cy);
    g.lineTo(cx + 20, cy);
    g.lineTo(cx + 20, cy + 9);
    g.stroke();
  }
  g.fillStyle = '#ffd60a';
  g.fillRect(cx - 3, cy - 3, 6, 6);
  g.lineCap = 'butt';
  // Tapes: airspeed in knots, altitude in metres.
  tape(g, 2, 44, cy, t.airspeed * KT, 2.4, 5, 10, false, true);
  tape(g, 206, 48, cy, t.baroAlt, 0.9, 10, 50, true, false);
  // Vertical speed and radar altitude under the altitude tape.
  g.font = `bold 11px ${FONT}`;
  g.textAlign = 'right';
  g.fillStyle = '#4cd964';
  const vs = t.verticalSpeed;
  g.fillText(`${vs >= 0 ? '+' : '−'}${Math.abs(vs).toFixed(1)}`, 252, 206);
  if (t.radarAlt < 300) {
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.fillText(`R ${Math.round(t.radarAlt)}`, cx, 200);
  }
  // Heading strip.
  g.fillStyle = '#0b0e12';
  g.fillRect(0, 220, W, 36);
  g.save();
  g.beginPath();
  g.rect(0, 220, W, 36);
  g.clip();
  const hd = mod(t.heading * D, 360);
  g.strokeStyle = '#e8eaec';
  g.fillStyle = '#e8eaec';
  g.lineWidth = 1.5;
  g.font = `bold 11px ${FONT}`;
  g.textAlign = 'center';
  const names: Record<number, string> = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
  for (let a = Math.floor((hd - 60) / 5) * 5; a <= hd + 60; a += 5) {
    const x = cx + (a - hd) * 2.4, an = mod(a, 360);
    line(g, x, 222, x, an % 10 === 0 ? 230 : 226);
    if (an % 30 === 0) g.fillText(names[an] ?? String(an / 10), x, 240);
  }
  g.restore();
  g.fillStyle = '#000';
  g.strokeStyle = '#fff';
  g.fillRect(cx - 20, 238, 40, 17);
  g.strokeRect(cx - 20, 238, 40, 17);
  g.fillStyle = '#fff';
  g.font = `bold 12px ${FONT}`;
  g.fillText(String(Math.round(hd) % 360).padStart(3, '0'), cx, 247);
  // Mode annunciations.
  g.fillStyle = 'rgba(0,0,0,0.6)';
  g.fillRect(48, 0, 158, 17);
  g.font = `bold 11px ${FONT}`;
  g.fillStyle = '#4cd964';
  g.fillText(f.engine === 'running' ? 'ATT    HDG    ALT' : 'ATT', cx, 9);
}

/** Moving map, heading up, with the aircraft's track behind it. */
export function drawMap(g: CanvasRenderingContext2D, f: InstrumentFeed, trail: number[]): void {
  const t = f.tel;
  const W = 256, cx = 128, cy = 178, R = 150, range = 3000, sc = R / range;
  g.fillStyle = '#03070a';
  g.fillRect(0, 0, W, W);
  const h = t.heading, sh = Math.sin(h), ch = Math.cos(h);
  const toScreen = (x: number, z: number): [number, number] => {
    const dx = x - f.x, dz = z - f.z;
    const fwd = dx * sh - dz * ch, right = dx * ch + dz * sh;
    return [cx + right * sc, cy - fwd * sc];
  };
  // Grid every 500 m, turning with the map.
  g.strokeStyle = 'rgba(40,90,110,0.35)';
  g.lineWidth = 1;
  const step = 500, n = 8;
  const gx0 = Math.floor(f.x / step) * step, gz0 = Math.floor(f.z / step) * step;
  for (let i = -n; i <= n; i++) {
    let [a, b] = toScreen(gx0 + i * step, gz0 - n * step);
    let [c, d] = toScreen(gx0 + i * step, gz0 + n * step);
    line(g, a, b, c, d);
    [a, b] = toScreen(gx0 - n * step, gz0 + i * step);
    [c, d] = toScreen(gx0 + n * step, gz0 + i * step);
    line(g, a, b, c, d);
  }
  // Range rings.
  g.strokeStyle = 'rgba(100,210,255,0.45)';
  g.setLineDash([3, 4]);
  for (const k of [0.5, 1]) {
    g.beginPath();
    g.arc(cx, cy, R * k, Math.PI, 2 * Math.PI);
    g.stroke();
  }
  g.setLineDash([]);
  // Compass arc.
  g.strokeStyle = '#e8eaec';
  g.fillStyle = '#e8eaec';
  g.font = `bold 11px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (let a = 0; a < 360; a += 10) {
    const r = (a * Math.PI) / 180 - h;
    const s = Math.sin(r), c = -Math.cos(r);
    if (cy + c * R > cy + 4) continue;
    const len = a % 30 === 0 ? 9 : 5;
    line(g, cx + s * R, cy + c * R, cx + s * (R - len), cy + c * (R - len));
    if (a % 30 === 0) {
      const lab = ({ 0: 'N', 90: 'E', 180: 'S', 270: 'W' } as Record<number, string>)[a] ?? String(a / 10);
      g.fillText(lab, cx + s * (R - 18), cy + c * (R - 18));
    }
  }
  // Track flown.
  if (trail.length >= 4) {
    g.strokeStyle = '#ff4fd8';
    g.lineWidth = 2;
    g.beginPath();
    for (let i = 0; i < trail.length; i += 2) {
      const [x, y] = toScreen(trail[i], trail[i + 1]);
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    const [x, y] = toScreen(f.x, f.z);
    g.lineTo(x, y);
    g.stroke();
  }
  // Ownship.
  g.fillStyle = '#fff';
  g.beginPath();
  g.moveTo(cx, cy - 10);
  g.lineTo(cx - 7, cy + 8);
  g.lineTo(cx, cy + 4);
  g.lineTo(cx + 7, cy + 8);
  g.closePath();
  g.fill();
  // Heading box and data corners.
  g.fillStyle = '#000';
  g.strokeStyle = '#fff';
  g.fillRect(cx - 20, 2, 40, 17);
  g.strokeRect(cx - 20, 2, 40, 17);
  g.fillStyle = '#fff';
  g.font = `bold 12px ${FONT}`;
  g.fillText(String(Math.round(mod(h * D, 360)) % 360).padStart(3, '0'), cx, 11);
  g.font = `bold 11px ${FONT}`;
  g.textAlign = 'left';
  g.fillStyle = '#64d2ff';
  g.fillText('MAP', 6, 10);
  g.fillText(`${range / 1000} KM`, 6, 24);
  g.textAlign = 'right';
  g.fillStyle = '#4cd964';
  g.fillText(`GS ${Math.round(t.groundSpeed * KT)}`, 250, 10);
  g.fillText(`FF ${Math.round(t.fuelFlow * 3600)}`, 250, 24);
  g.textAlign = 'center';
  g.fillStyle = '#e8eaec';
  g.fillText(`${(R * 0.5) / sc / 1000} KM`, cx + R * 0.5 - 12, cy + 12);
}

/** Vertical bar gauge for the engine page. */
function bar(g: CanvasRenderingContext2D, x: number, v: number, max: number, green: number, amber: number, red: number, digits: string): void {
  const y0 = 46, y1 = 172, H = y1 - y0;
  const y = (q: number) => y1 - (clamp(q, 0, max) / max) * H;
  g.fillStyle = '#11161c';
  g.fillRect(x - 6, y0, 12, H);
  // Scale bands down the left edge.
  g.fillStyle = '#2fbf4f';
  g.fillRect(x - 10, y(green), 3, y1 - y(green));
  g.fillStyle = '#ffb000';
  g.fillRect(x - 10, y(amber), 3, y(green) - y(amber));
  g.fillStyle = '#ff3b30';
  g.fillRect(x - 12, y(red) - 1, 20, 2);
  g.fillStyle = v > red ? '#ff3b30' : v > amber ? '#ffb000' : '#e8eaec';
  g.fillRect(x - 5, y(v), 10, y1 - y(v));
  g.font = `bold 11px ${FONT}`;
  g.textAlign = 'center';
  g.fillText(digits, x, 184);
}

/** Engine and fuel page: torque, turbine temperature, gas generator and rotor speeds, fuel, cautions. */
export function drawEngines(g: CanvasRenderingContext2D, f: InstrumentFeed): void {
  const t = f.tel, e = engineValues(f);
  g.fillStyle = '#04070a';
  g.fillRect(0, 0, 256, 256);
  g.textBaseline = 'middle';
  const groups = [
    { label: 'TQ', v: e.tq, max: 125, green: 100, amber: 110, red: 115, fmt: (q: number) => String(Math.round(q)) },
    { label: 'TOT', v: e.tot, max: 1000, green: 750, amber: 850, red: 900, fmt: (q: number) => String(Math.round(q)) },
    { label: 'NG', v: e.ng, max: 110, green: 100, amber: 103, red: 105, fmt: (q: number) => q.toFixed(0) },
  ];
  const twin = f.engines > 1;
  groups.forEach((p, i) => {
    const gx = 34 + i * 62;
    g.fillStyle = '#9aa3ad';
    g.font = `bold 11px ${FONT}`;
    g.textAlign = 'center';
    g.fillText(p.label, gx, 34);
    const xs = twin ? [gx - 12, gx + 12] : [gx];
    for (const x of xs) bar(g, x, p.v, p.max, p.green, p.amber, p.red, p.fmt(p.v));
  });
  // Rotor and power turbine.
  g.fillStyle = '#9aa3ad';
  g.fillText('NR  NF', 222, 34);
  bar(g, 210, e.nr, 120, 105, 107, 110, String(Math.round(e.nr)));
  bar(g, 234, e.nf, 120, 105, 107, 110, String(Math.round(e.nf)));
  g.strokeStyle = '#2a323b';
  g.lineWidth = 1;
  line(g, 4, 196, 252, 196);
  // Fuel.
  g.textAlign = 'left';
  g.font = `bold 12px ${FONT}`;
  g.fillStyle = t.fuelFraction < 0.15 ? '#ffb000' : '#4cd964';
  g.fillText(`FUEL ${Math.round(t.fuel)} KG`, 8, 210);
  g.fillStyle = '#e8eaec';
  g.fillText(`FF ${Math.round(t.fuelFlow * 3600)} KG/H`, 8, 226);
  // Cautions.
  const msgs: [string, string][] = [];
  if (f.engine === 'off' || f.engine === 'failed') msgs.push(['#ffb000', f.engine === 'failed' ? 'ENG FAIL' : 'ENG OUT']);
  if (f.engine === 'starting') msgs.push(['#4cd964', 'START']);
  if (t.fuelFraction < 0.15) msgs.push(['#ffb000', 'FUEL LOW']);
  if (e.nr > 0 && e.nr < 90 && f.engine === 'running') msgs.push(['#ff3b30', 'LOW ROTOR']);
  if (t.health < 0.6) msgs.push(['#ffb000', 'XMSN CHIP']);
  if (t.warnings) msgs.push(['#ffb000', 'CAUTION']);
  g.textAlign = 'right';
  msgs.slice(0, 3).forEach(([c, m], i) => {
    g.fillStyle = c;
    g.fillText(m, 250, 210 + i * 15);
  });
  g.textAlign = 'left';
  g.fillStyle = '#9aa3ad';
  g.font = `bold 10px ${FONT}`;
  g.fillText(twin ? 'ENG 1   ENG 2' : 'ENGINE', 8, 12);
}

// ─── Analog dials ───────────────────────────────────────────────────────────

/** Dial kinds, in their cells of the dial atlas (5 × 2 cells of 128 px). */
export const DIAL = { asi: 0, att: 1, alt: 2, turn: 3, hdg: 4, vsi: 5, tq: 6, nr: 7, tot: 8, fuel: 9 } as const;
export type DialKind = keyof typeof DIAL;
export const DIAL_COLS = 5, DIAL_ROWS = 2, DIAL_PX = 128;

interface Scale {
  min: number;
  max: number;
  /** Start angle, degrees clockwise from 12 o'clock, and sweep. */
  a0: number;
  sweep: number;
  minor: number;
  major: number;
  label: string;
  text?: (v: number) => string;
  arcs?: [number, number, string][];
  redline?: number;
}

const SCALES: Partial<Record<DialKind, Scale>> = {
  asi: { min: 0, max: 160, a0: 20, sweep: 320, minor: 5, major: 20, label: 'KNOTS', arcs: [[20, 120, '#2fbf4f'], [120, 140, '#ffb000']], redline: 140 },
  alt: { min: 0, max: 1000, a0: 0, sweep: 360, minor: 20, major: 100, label: 'ALT  M', text: (v) => String(v / 100) },
  vsi: { min: -10, max: 10, a0: 100, sweep: 340, minor: 1, major: 5, label: 'VS  M/S', text: (v) => String(Math.abs(v)) },
  tq: { min: 0, max: 120, a0: 225, sweep: 270, minor: 5, major: 20, label: 'TQ  %', arcs: [[0, 100, '#2fbf4f'], [100, 110, '#ffb000']], redline: 110 },
  nr: { min: 0, max: 120, a0: 225, sweep: 270, minor: 5, major: 20, label: 'NR  %', arcs: [[95, 105, '#2fbf4f']], redline: 107 },
  tot: { min: 0, max: 1000, a0: 225, sweep: 270, minor: 50, major: 200, label: 'TOT °C', text: (v) => String(v / 100), arcs: [[300, 750, '#2fbf4f'], [750, 850, '#ffb000']], redline: 850 },
  fuel: { min: 0, max: 1, a0: 240, sweep: 240, minor: 0.125, major: 0.5, label: 'FUEL', text: (v) => (v === 0 ? 'E' : v === 1 ? 'F' : '½'), arcs: [[0, 0.15, '#ffb000']] },
};

const angleOf = (s: Scale, v: number) => (((s.a0 + ((clamp(v, s.min, s.max) - s.min) / (s.max - s.min)) * s.sweep) - 90) * Math.PI) / 180;

function face(g: CanvasRenderingContext2D, s: Scale): void {
  const R = 58;
  g.fillStyle = '#0b0c0d';
  g.beginPath();
  g.arc(0, 0, 63, 0, Math.PI * 2);
  g.fill();
  for (const [a, b, col] of s.arcs ?? []) {
    g.strokeStyle = col;
    g.lineWidth = 5;
    g.beginPath();
    g.arc(0, 0, R - 3, angleOf(s, a), angleOf(s, b));
    g.stroke();
  }
  g.strokeStyle = '#ecebe4';
  g.fillStyle = '#ecebe4';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `bold 13px ${FONT}`;
  const n = Math.round((s.max - s.min) / s.minor);
  for (let i = 0; i <= n; i++) {
    const v = s.min + i * s.minor;
    if (s.sweep >= 360 && i === n) break;
    const a = angleOf(s, v), c = Math.cos(a), sn = Math.sin(a);
    const big = Math.abs(v / s.major - Math.round(v / s.major)) < 1e-6;
    g.lineWidth = big ? 2.5 : 1.2;
    line(g, c * R, sn * R, c * (R - (big ? 11 : 6)), sn * (R - (big ? 11 : 6)));
    if (big) g.fillText(s.text ? s.text(v) : String(v), c * (R - 22), sn * (R - 22));
  }
  if (s.redline !== undefined) {
    const a = angleOf(s, s.redline);
    g.strokeStyle = '#ff3b30';
    g.lineWidth = 3;
    line(g, Math.cos(a) * R, Math.sin(a) * R, Math.cos(a) * (R - 13), Math.sin(a) * (R - 13));
  }
  g.fillStyle = '#b9b8b0';
  g.font = `bold 9px ${FONT}`;
  g.fillText(s.label, 0, 24);
}

function needle(g: CanvasRenderingContext2D, a: number, len: number, w: number, col = '#f4f3ec'): void {
  g.save();
  g.rotate(a);
  g.fillStyle = col;
  g.beginPath();
  g.moveTo(-10, -w);
  g.lineTo(len, -w * 0.35);
  g.lineTo(len + 4, 0);
  g.lineTo(len, w * 0.35);
  g.lineTo(-10, w);
  g.closePath();
  g.fill();
  g.restore();
}

function cap(g: CanvasRenderingContext2D): void {
  g.fillStyle = '#2a2b2c';
  g.beginPath();
  g.arc(0, 0, 6, 0, Math.PI * 2);
  g.fill();
}

/** The dial atlas: static faces cached, needles and moving cards redrawn on demand. */
export class DialAtlas {
  readonly canvas = canvas(DIAL_COLS * DIAL_PX, DIAL_ROWS * DIAL_PX);
  readonly texture = liveTexture(this.canvas);
  private g = this.canvas.getContext('2d')!;
  private faces = new Map<DialKind, HTMLCanvasElement>();

  constructor(readonly kinds: DialKind[]) {
    for (const k of kinds) {
      const s = SCALES[k];
      if (!s) continue;
      const c = canvas(DIAL_PX, DIAL_PX), g = c.getContext('2d')!;
      g.translate(64, 64);
      face(g, s);
      this.faces.set(k, c);
    }
  }

  draw(f: InstrumentFeed): void {
    const g = this.g, t = f.tel, e = engineValues(f);
    for (const k of this.kinds) {
      const i = DIAL[k];
      const ox = (i % DIAL_COLS) * DIAL_PX, oy = Math.floor(i / DIAL_COLS) * DIAL_PX;
      g.save();
      g.translate(ox, oy);
      g.clearRect(0, 0, DIAL_PX, DIAL_PX);
      const fc = this.faces.get(k);
      if (fc) g.drawImage(fc, 0, 0);
      g.translate(64, 64);
      const s = SCALES[k];
      switch (k) {
        case 'asi':
          needle(g, angleOf(s!, t.airspeed * KT), 48, 3.4);
          break;
        case 'alt': {
          const a = t.baroAlt;
          needle(g, angleOf(s!, mod(a, 10000) / 10), 30, 4.5);
          needle(g, angleOf(s!, mod(a, 1000)), 50, 3);
          break;
        }
        case 'vsi':
          needle(g, angleOf(s!, t.verticalSpeed), 48, 3.4);
          break;
        case 'tq':
          needle(g, angleOf(s!, e.tq), 46, 3.4);
          break;
        case 'nr':
          needle(g, angleOf(s!, e.nf), 40, 3, '#ffd60a');
          needle(g, angleOf(s!, e.nr), 48, 3.2);
          break;
        case 'tot':
          needle(g, angleOf(s!, e.tot), 46, 3.4);
          break;
        case 'fuel':
          needle(g, angleOf(s!, t.fuelFraction), 46, 3.4);
          break;
        case 'att':
          this.attitude(g, t);
          break;
        case 'hdg':
          this.heading(g, t);
          break;
        case 'turn':
          this.turn(g, t);
          break;
      }
      if (k !== 'att') cap(g);
      g.restore();
    }
    this.texture.needsUpdate = true;
  }

  private attitude(g: CanvasRenderingContext2D, t: Telemetry): void {
    g.save();
    g.beginPath();
    g.arc(0, 0, 62, 0, Math.PI * 2);
    g.clip();
    g.rotate(-t.roll);
    g.translate(0, clamp(t.pitch * D, -40, 40) * 2.2);
    g.fillStyle = '#2b7bd0';
    g.fillRect(-140, -240, 280, 240);
    g.fillStyle = '#6a4523';
    g.fillRect(-140, 0, 280, 240);
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    line(g, -140, 0, 140, 0);
    g.lineWidth = 1.5;
    for (const p of [-20, -10, 10, 20]) line(g, -(p % 20 ? 10 : 18), -p * 2.2, p % 20 ? 10 : 18, -p * 2.2);
    g.restore();
    // Bank marks on the bezel.
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    for (const a of [-60, -30, -20, -10, 0, 10, 20, 30, 60]) {
      const r = ((a - 90) * Math.PI) / 180;
      line(g, Math.cos(r) * 62, Math.sin(r) * 62, Math.cos(r) * 52, Math.sin(r) * 52);
    }
    g.strokeStyle = '#ff9f0a';
    g.lineWidth = 3.5;
    line(g, -34, 0, -12, 0);
    line(g, 12, 0, 34, 0);
    g.fillStyle = '#ff9f0a';
    g.beginPath();
    g.arc(0, 0, 3, 0, Math.PI * 2);
    g.fill();
  }

  private heading(g: CanvasRenderingContext2D, t: Telemetry): void {
    g.fillStyle = '#0b0c0d';
    g.beginPath();
    g.arc(0, 0, 63, 0, Math.PI * 2);
    g.fill();
    g.save();
    g.rotate(-t.heading);
    g.strokeStyle = '#ecebe4';
    g.fillStyle = '#ecebe4';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `bold 13px ${FONT}`;
    for (let a = 0; a < 360; a += 5) {
      g.save();
      g.rotate((a * Math.PI) / 180);
      g.lineWidth = a % 10 ? 1.2 : 2;
      line(g, 0, -58, 0, a % 10 ? -53 : -48);
      if (a % 30 === 0) g.fillText(({ 0: 'N', 90: 'E', 180: 'S', 270: 'W' } as Record<number, string>)[a] ?? String(a / 10), 0, -38);
      g.restore();
    }
    g.restore();
    g.fillStyle = '#ff9f0a';
    g.beginPath();
    g.moveTo(0, -60);
    g.lineTo(-5, -68);
    g.lineTo(5, -68);
    g.fill();
    // Fixed aircraft outline.
    g.strokeStyle = '#ff9f0a';
    g.lineWidth = 2.5;
    line(g, 0, -16, 0, 14);
    line(g, -14, -2, 14, -2);
    line(g, -6, 12, 6, 12);
  }

  private turn(g: CanvasRenderingContext2D, t: Telemetry): void {
    g.fillStyle = '#0b0c0d';
    g.beginPath();
    g.arc(0, 0, 63, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#ecebe4';
    g.strokeStyle = '#ecebe4';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `bold 13px ${FONT}`;
    g.fillText('L', -46, 22);
    g.fillText('R', 46, 22);
    g.lineWidth = 2.5;
    for (const s of [-1, 1]) {
      line(g, s * 56, 0, s * 46, 0);
      const a = s * 0.33;
      line(g, Math.cos(a) * 56 * s, Math.sin(a) * 56, Math.cos(a) * 46 * s, Math.sin(a) * 46);
    }
    g.font = `bold 8px ${FONT}`;
    g.fillText('2 MIN', 0, -34);
    // Wings bank with the rate of turn (standard rate, 3°/s, at the marks).
    const rate = clamp((t.yawRate * D) / 3, -1.6, 1.6) * 0.33;
    g.save();
    g.rotate(rate);
    g.strokeStyle = '#fff';
    g.lineWidth = 3.5;
    line(g, -40, 0, 40, 0);
    line(g, 0, -10, 0, 0);
    g.beginPath();
    g.arc(0, 0, 6, 0, Math.PI * 2);
    g.fillStyle = '#fff';
    g.fill();
    g.restore();
    // Inclinometer: the ball sits off-centre when the turn is not coordinated.
    g.strokeStyle = '#555';
    g.lineWidth = 12;
    g.lineCap = 'round';
    g.beginPath();
    g.arc(0, -40, 80, Math.PI / 2 - 0.36, Math.PI / 2 + 0.36);
    g.stroke();
    g.lineCap = 'butt';
    const slip = clamp(Math.tan(t.roll) - (t.airspeed * t.yawRate) / 9.81, -0.3, 0.3);
    const ba = Math.PI / 2 - slip;
    g.fillStyle = '#111';
    g.beginPath();
    g.arc(Math.cos(ba) * 80, -40 + Math.sin(ba) * 80, 5, 0, Math.PI * 2);
    g.fill();
  }
}

// ─── Static panel faces ─────────────────────────────────────────────────────

/** Pixel rectangles of the faces on the panel atlas (1024 × 512). */
export const FACES = {
  radio: [0, 0, 256, 128],
  autopilot: [256, 0, 256, 128],
  xpdr: [512, 0, 256, 128],
  lights: [768, 0, 256, 128],
  engine: [0, 128, 256, 256],
  breakers: [256, 128, 256, 256],
  annun: [512, 128, 512, 64],
  placard: [512, 192, 256, 128],
  keys: [768, 192, 256, 128],
  // Armour and trucks: their own switches, intercom, radio and caution lamps.
  gannun: [512, 320, 512, 64],
  turret: [0, 512, 256, 128],
  fireSup: [256, 512, 256, 128],
  vic: [512, 512, 256, 128],
  sincgars: [768, 512, 256, 128],
} as const;
export type FaceKind = keyof typeof FACES;
export const ATLAS_W = 1024, ATLAS_H = 640;

/** Face-relative spots (0–1 across, 0–1 down) for raised parts placed on each face. */
export const FACE_PARTS: Partial<Record<FaceKind, { knobs?: number[][]; keys?: number[][]; toggles?: number[][]; breakers?: number[][]; guard?: number[][] }>> = {
  radio: { knobs: [[0.88, 0.32], [0.88, 0.75]], keys: [[0.08, 0.32], [0.08, 0.75]] },
  autopilot: { keys: [0.13, 0.38, 0.62, 0.87].flatMap((u) => [[u, 0.42], [u, 0.82]]) },
  xpdr: { knobs: [[0.87, 0.5]], keys: [[0.1, 0.72], [0.28, 0.72]] },
  lights: { toggles: [0.14, 0.38, 0.62, 0.86].map((u) => [u, 0.5]) },
  engine: { toggles: [0.16, 0.39, 0.62, 0.85].flatMap((u) => [[u, 0.22], [u, 0.52]]), guard: [[0.16, 0.82], [0.39, 0.82]], knobs: [[0.75, 0.82]] },
  turret: { toggles: [0.14, 0.38, 0.62, 0.86].map((u) => [u, 0.5]) },
  fireSup: { guard: [[0.2, 0.55], [0.45, 0.55]], toggles: [[0.82, 0.55]] },
  vic: { knobs: [[0.2, 0.55], [0.5, 0.55]], keys: [[0.8, 0.4], [0.8, 0.72]] },
  sincgars: { knobs: [[0.1, 0.6], [0.9, 0.35], [0.9, 0.78]], keys: [[0.32, 0.82], [0.5, 0.82], [0.68, 0.82]] },
  breakers: { breakers: Array.from({ length: 6 }, (_, j) => Array.from({ length: 7 }, (_, i) => [(i + 0.5) / 7, 0.12 + j * 0.155])).flat() },
};

const LABELS = ['GEN', 'BATT', 'FUEL', 'HYD', 'XMSN', 'ENG', 'NAV', 'COM', 'ICS', 'AHRS', 'ADC', 'MFD', 'PFD', 'LTS', 'PITOT', 'DEFOG', 'WIPER', 'START', 'IGN', 'AFCS', 'TRIM', 'GPS', 'XPDR', 'RAD', 'FLOAT', 'HOIST', 'CARGO', 'DC BUS', 'AC BUS', 'INV', 'BLWR', 'HTR'];

/**
 * Labelled faces for consoles and the overhead, drawn once. A second canvas holds
 * only what lights up at night (the lettering and the readouts), used as an emissive map.
 */
export function panelAtlas(): { map: THREE.CanvasTexture; glow: THREE.CanvasTexture } {
  const base = canvas(ATLAS_W, ATLAS_H), glow = canvas(ATLAS_W, ATLAS_H);
  const g = base.getContext('2d')!, l = glow.getContext('2d')!;
  g.fillStyle = '#2b2e32';
  g.fillRect(0, 0, ATLAS_W, ATLAS_H);
  l.fillStyle = '#000';
  l.fillRect(0, 0, ATLAS_W, ATLAS_H);
  const text = (s: string, x: number, y: number, size = 11) => {
    for (const [c, col] of [[g, '#d9dad3'], [l, '#e6f0d8']] as const) {
      c.font = `bold ${size}px ${FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = col;
      c.fillText(s, x, y);
    }
  };
  const lcd = (x: number, y: number, w: number, h: number, s: string, size = 18) => {
    for (const c of [g, l]) {
      c.fillStyle = '#0a0a08';
      c.fillRect(x, y, w, h);
      c.font = `bold ${size}px ${FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = '#ffb340';
      c.fillText(s, x + w / 2, y + h / 2 + 1);
    }
  };
  const frame = (r: readonly number[]) => {
    const [x, y, w, h] = r;
    g.fillStyle = '#25282c';
    g.fillRect(x + 2, y + 2, w - 4, h - 4);
    g.strokeStyle = '#3c4046';
    g.lineWidth = 2;
    g.strokeRect(x + 3, y + 3, w - 6, h - 6);
    // Quarter-turn fasteners in the corners.
    g.fillStyle = '#8d9095';
    for (const [sx, sy] of [[x + 9, y + 9], [x + w - 9, y + 9], [x + 9, y + h - 9], [x + w - 9, y + h - 9]]) {
      g.beginPath();
      g.arc(sx, sy, 3.5, 0, Math.PI * 2);
      g.fill();
    }
  };
  for (const r of Object.values(FACES)) frame(r);

  // Radio: active and standby frequencies for two sets.
  {
    const [x, y] = FACES.radio;
    text('COM 1', x + 70, y + 18, 10);
    text('COM 2', x + 70, y + 72, 10);
    lcd(x + 40, y + 26, 160, 28, '121.500 118.30', 17);
    lcd(x + 40, y + 80, 160, 28, '134.825 122.95', 17);
    text('XFR', x + 20, y + 60, 8);
    text('XFR', x + 20, y + 114, 8);
  }
  // Autopilot mode keys.
  {
    const [x, y] = FACES.autopilot;
    ['AP', 'HDG', 'ALT', 'NAV', 'YD', 'IAS', 'VS', 'APR'].forEach((s, i) => {
      const u = [0.13, 0.38, 0.62, 0.87][i % 4], v = i < 4 ? 0.42 : 0.82;
      text(s, x + u * 256, y + (v - 0.22) * 128, 10);
    });
    text('AFCS', x + 128, y + 12, 9);
  }
  // Transponder.
  {
    const [x, y] = FACES.xpdr;
    text('XPDR', x + 40, y + 20, 10);
    lcd(x + 60, y + 30, 120, 30, '7000 ALT', 17);
    text('IDENT', x + 26, y + 74, 8);
    text('VFR', x + 72, y + 74, 8);
  }
  // Lighting switches.
  {
    const [x, y] = FACES.lights;
    ['NAV', 'A-COL', 'POS', 'LDG'].forEach((s, i) => {
      const u = [0.14, 0.38, 0.62, 0.86][i];
      text(s, x + u * 256, y + 24, 10);
      text('ON', x + u * 256, y + 40, 7);
      text('OFF', x + u * 256, y + 92, 7);
    });
    text('EXT LIGHTS', x + 128, y + 114, 8);
  }
  // Overhead: power and engine switches.
  {
    const [x, y] = FACES.engine;
    ['BATT', 'GEN 1', 'GEN 2', 'INV', 'FUEL 1', 'FUEL 2', 'IGN', 'BOOST'].forEach((s, i) => {
      const u = [0.16, 0.39, 0.62, 0.85][i % 4], v = i < 4 ? 0.22 : 0.52;
      text(s, x + u * 256, y + (v - 0.11) * 256, 10);
    });
    text('START 1', x + 0.16 * 256, y + 0.7 * 256, 9);
    text('START 2', x + 0.39 * 256, y + 0.7 * 256, 9);
    text('INST LT', x + 0.75 * 256, y + 0.7 * 256, 9);
    g.fillStyle = '#c8a400';
    g.fillRect(x + 10, y + 0.64 * 256, 116, 3);
  }
  // Circuit breakers.
  {
    const [x, y] = FACES.breakers;
    let k = 0;
    for (let j = 0; j < 6; j++) for (let i = 0; i < 7; i++) {
      text(LABELS[k++ % LABELS.length], x + ((i + 0.5) / 7) * 256, y + (0.12 + j * 0.155) * 256 + 17, 7);
    }
  }
  // Caution panel: lamps unlit.
  {
    const [x, y, w] = FACES.annun;
    const names = ['GEN 1', 'GEN 2', 'FUEL P', 'CHIP', 'XMSN', 'HYD 1', 'HYD 2', 'ROTOR', 'BATT', 'PITOT', 'FILTER', 'DOOR'];
    const cw = (w - 12) / 6;
    names.forEach((s, i) => {
      const cx = x + 6 + (i % 6) * cw, cy = y + 6 + Math.floor(i / 6) * 26;
      g.fillStyle = '#121314';
      g.fillRect(cx + 2, cy, cw - 4, 24);
      g.font = `bold 11px ${FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = '#56564f';
      g.fillText(s, cx + cw / 2, cy + 12);
    });
  }
  // Turret power and stabilisation.
  {
    const [x, y] = FACES.turret;
    ['TUR PWR', 'STAB', 'GUN SEL', 'NBC'].forEach((s, i) => {
      const u = [0.14, 0.38, 0.62, 0.86][i];
      text(s, x + u * 256, y + 24, 10);
      text('ON', x + u * 256, y + 40, 7);
      text('OFF', x + u * 256, y + 92, 7);
    });
    text('TURRET NETWORKS BOX', x + 128, y + 114, 8);
  }
  // Fire suppression: guarded pulls for the crew and engine bottles, and the ammunition door.
  {
    const [x, y] = FACES.fireSup;
    text('FIRE EXTINGUISHER', x + 100, y + 16, 9);
    text('CREW', x + 0.2 * 256, y + 38, 9);
    text('ENGINE', x + 0.45 * 256, y + 38, 9);
    text('AMMO DOOR', x + 0.82 * 256, y + 38, 8);
    text('OPEN', x + 0.82 * 256, y + 52, 7);
    text('CLOSE', x + 0.82 * 256, y + 104, 7);
    g.fillStyle = '#b02a1e';
    g.fillRect(x + 12, y + 116, 170, 3);
  }
  // Crew intercom box.
  {
    const [x, y] = FACES.vic;
    text('INTERCOM', x + 128, y + 14, 9);
    text('CREW VOL', x + 0.2 * 256, y + 40, 8);
    text('RADIO VOL', x + 0.5 * 256, y + 40, 8);
    text('MON', x + 0.8 * 256, y + 34, 8);
    text('ALL', x + 0.8 * 256, y + 76, 8);
    text('PTT', x + 0.5 * 256, y + 110, 7);
  }
  // Combat net radio: channel and frequency, hopping, keypad.
  {
    const [x, y] = FACES.sincgars;
    text('RT  CNR', x + 60, y + 16, 9);
    lcd(x + 50, y + 26, 160, 30, 'CH3  51.250', 17);
    text('HOP', x + 0.32 * 256, y + 90, 8);
    text('SC', x + 0.5 * 256, y + 90, 8);
    text('LD', x + 0.68 * 256, y + 90, 8);
    text('CHAN', x + 0.1 * 256, y + 56, 7);
  }
  // Caution lamps for engines on the ground.
  {
    const [x, y, w] = FACES.gannun;
    const names = ['ENG OIL', 'COOLANT', 'TRANS', 'HYD', 'FUEL LO', 'BATT', 'ALT', 'FIRE', 'NBC', 'STAB', 'TURRET', 'DOOR'];
    const cw = (w - 12) / 6;
    names.forEach((s, i) => {
      const cx = x + 6 + (i % 6) * cw, cy = y + 6 + Math.floor(i / 6) * 26;
      g.fillStyle = '#121314';
      g.fillRect(cx + 2, cy, cw - 4, 24);
      g.font = `bold 11px ${FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = '#56564f';
      g.fillText(s, cx + cw / 2, cy + 12);
    });
  }
  // Placard.
  {
    const [x, y, w, h] = FACES.placard;
    g.fillStyle = '#bfc1c2';
    g.fillRect(x + 4, y + 4, w - 8, h - 8);
    g.fillStyle = '#1d1d1d';
    g.font = `bold 11px ${FONT}`;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    ['VNE  150 KT', 'MAX ALT  6000 M', 'MAX GW  SEE FLT MANUAL', 'NO SMOKING', 'DO NOT EXCEED', 'TQ 100 % CONT'].forEach((s, i) => g.fillText(s, x + 12, y + 18 + i * 18));
  }
  // Keypad for the navigation computer.
  {
    const [x, y] = FACES.keys;
    const keys = ['1', '2', '3', 'CLR', 'ENT', '4', '5', '6', 'DIR', 'FPL', '7', '8', '9', 'PG', 'MSG'];
    for (let j = 0; j < 3; j++) for (let i = 0; i < 5; i++) {
      g.fillStyle = '#3d4046';
      g.fillRect(x + 14 + i * 46, y + 18 + j * 34, 38, 24);
      text(keys[j * 5 + i], x + 33 + i * 46, y + 30 + j * 34, 10);
    }
  }
  const map = new THREE.CanvasTexture(base), gl = new THREE.CanvasTexture(glow);
  for (const t of [map, gl]) {
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
  }
  return { map, glow: gl };
}

/** A fresh canvas and texture for one glass display page. */
export function displayCanvas(): { g: CanvasRenderingContext2D; texture: THREE.CanvasTexture } {
  const c = canvas(256, 256);
  return { g: c.getContext('2d')!, texture: liveTexture(c) };
}
