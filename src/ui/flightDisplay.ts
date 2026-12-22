import { KTS } from '../sim/math';
import type { Telemetry } from '../sim/types';

/**
 * The HUD's drawing kit and its flight display. Everything is symbology, as on a real head-up
 * display: bare lines and figures on the view, each with a dark edge so it reads against sky,
 * snow or forest, and no boxes to hide what is behind.
 */

export const INK = {
  text: '#f6f3ea',
  dim: 'rgba(246,243,234,0.72)',
  faint: 'rgba(246,243,234,0.3)',
  track: 'rgba(12,11,8,0.42)',
  edge: 'rgba(8,8,6,0.6)',
  gold: '#f2c14e',
  ok: '#5fdc83',
  warn: '#ffb52e',
  danger: '#ff5a4a',
};

type Ctx = CanvasRenderingContext2D;
const UI_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';

/** Stroke the current path with a dark edge under it. */
export function line(c: Ctx, color: string, width: number): void {
  c.strokeStyle = INK.edge;
  c.lineWidth = width + 2;
  c.stroke();
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}

/** A figure or a label with the same dark edge. */
export function text(c: Ctx, s: string, x: number, y: number, size: number, color = INK.text, align: CanvasTextAlign = 'center', weight = 600): void {
  c.font = `${weight} ${size}px ${UI_FONT}`;
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.strokeStyle = INK.edge;
  c.lineWidth = 3;
  c.strokeText(s, x, y);
  c.fillStyle = color;
  c.fillText(s, x, y);
}

/** A thin upright gauge: a dark slot, its fill, limit marks beside it, and the figure under it. */
export function gauge(c: Ctx, x: number, top: number, h: number, o: { label: string; value: string; from?: number; to: number; color: string; bands?: [number, number, string][]; marks?: number[] }): void {
  const w = 7, y = (v: number) => top + h - Math.max(0, Math.min(1, v)) * h;
  c.fillStyle = INK.track;
  c.beginPath();
  c.roundRect(x - w / 2 - 1, top - 1, w + 2, h + 2, 2);
  c.fill();
  c.fillStyle = o.color;
  const a = y(Math.max(o.from ?? 0, o.to)), b = y(Math.min(o.from ?? 0, o.to));
  c.fillRect(x - w / 2, a, w, Math.max(2, b - a));
  for (const [p, q, col] of o.bands ?? []) {
    c.fillStyle = col;
    c.fillRect(x + w / 2 + 3, y(q), 2, y(p) - y(q));
  }
  for (const m of o.marks ?? []) {
    c.beginPath();
    c.moveTo(x - w / 2 - 4, y(m));
    c.lineTo(x + w / 2 + 4, y(m));
    line(c, INK.text, 1.2);
  }
  text(c, o.value, x, top + h + 13, 12, o.color === INK.danger || o.color === INK.warn ? o.color : INK.text, 'center', 650);
  text(c, o.label, x, top + h + 27, 9, INK.dim, 'center', 700);
}

/** Engine state on the left, airframe left as ten cells on the right: a hit takes cells off. */
export function condition(c: Ctx, y: number, W: number, state: string, color: string, health: number, blink: boolean): void {
  text(c, state, 2, y, 9, color, 'left', 750);
  const cells = 10, cw = 6, x0 = W - cells * (cw + 2), left = Math.ceil(Math.max(0, health) * cells - 1e-6);
  const col = health > 0.6 ? INK.text : health > 0.3 ? INK.warn : blink ? INK.danger : INK.warn;
  for (let i = 0; i < cells; i++) {
    c.fillStyle = i < left ? col : INK.track;
    c.fillRect(x0 + i * (cw + 2), y - 3.5, cw, 7);
  }
}

export const FLIGHT_W = 420;
export const FLIGHT_H = 156;

/** One moving tape: ticks slide past a fixed read-out. `ground` hatches everything below that value. */
function tape(c: Ctx, x: number, dir: 1 | -1, value: number, per: number, tick: number, label: number, ground?: number): void {
  const cy = FLIGHT_H / 2, half = 62, ppu = half / per;
  c.save();
  c.beginPath();
  c.rect(dir > 0 ? x - 2 : x - 62, cy - half, 64, half * 2);
  c.clip();
  if (ground !== undefined) {
    // The surface coming up: hatched, like the ground on a radar altimeter's tape.
    const gy = cy + (value - ground) * ppu;
    if (gy < cy + half) {
      c.save();
      c.beginPath();
      c.rect(Math.min(x, x + dir * 12), gy, 12, cy + half - gy);
      c.clip();
      c.beginPath();
      for (let k = gy - 12; k < cy + half + 12; k += 5) {
        c.moveTo(x, k + 9);
        c.lineTo(x + dir * 12, k);
      }
      line(c, INK.gold, 1.4);
      c.restore();
      c.beginPath();
      c.moveTo(x, gy);
      c.lineTo(x + dir * 14, gy);
      line(c, INK.gold, 2);
    }
  }
  for (let v = Math.ceil((value - per) / tick) * tick; v <= value + per; v += tick) {
    if (v < 0) continue;
    const y = cy - (v - value) * ppu, major = Math.abs(v / label - Math.round(v / label)) < 1e-6;
    c.globalAlpha = Math.max(0, Math.min(1, (half - Math.abs(y - cy)) / 18));
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x + dir * (major ? 9 : 5), y);
    line(c, INK.text, 1.2);
    if (major && Math.abs(y - cy) > 17) text(c, String(v), x + dir * 14, y, 10, INK.dim, dir > 0 ? 'left' : 'right');
  }
  c.restore();
}

/** Draws speed on the left, the horizon in the middle, height on the right, with the climb beside it. */
export function drawFlight(c: Ctx, t: Telemetry, jet: { mach?: number } | null): void {
  const W = FLIGHT_W, H = FLIGHT_H, cx = W / 2, cy = H / 2, r = 66;
  c.clearRect(0, 0, W, H);
  c.lineCap = 'butt';

  // The horizon, seen through: only a breath of tint tells ground from sky.
  c.save();
  c.translate(cx, cy);
  c.beginPath();
  c.arc(0, 0, r, 0, Math.PI * 2);
  c.clip();
  c.rotate(-t.roll);
  const ppd = 2.5, y0 = ((t.pitch * 180) / Math.PI) * ppd;
  c.fillStyle = 'rgba(126,158,184,0.2)';
  c.fillRect(-r * 1.5, -r * 1.5, r * 3, r * 1.5 + y0);
  c.fillStyle = 'rgba(24,18,10,0.5)';
  c.fillRect(-r * 1.5, y0, r * 3, r * 3 + Math.abs(y0));
  for (let p = -80; p <= 80; p += 5) {
    const y = y0 - p * ppd;
    if (p === 0 || Math.abs(y) > r - 12) continue;
    const major = p % 10 === 0, w = major ? 20 : 9;
    c.beginPath();
    // Below the horizon the rungs are broken, so up and down never look alike.
    if (p < 0) c.setLineDash([5, 3]);
    c.moveTo(-w, y);
    c.lineTo(w, y);
    line(c, INK.dim, 1.2);
    c.setLineDash([]);
    if (major) text(c, String(Math.abs(p)), -w - 9, y, 9, INK.dim);
  }
  c.beginPath();
  c.moveTo(-r, y0);
  c.lineTo(r, y0);
  line(c, INK.text, 1.8);
  c.restore();

  // Bank: a fixed scale and a pointer that rides it.
  c.save();
  c.translate(cx, cy);
  for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    const q = ((a - 90) * Math.PI) / 180, l = a % 30 === 0 ? 7 : 4;
    c.beginPath();
    c.moveTo(Math.cos(q) * (r + 1), Math.sin(q) * (r + 1));
    c.lineTo(Math.cos(q) * (r + 1 + l), Math.sin(q) * (r + 1 + l));
    line(c, INK.text, 1.3);
  }
  c.save();
  c.rotate(-t.roll);
  c.beginPath();
  c.moveTo(0, -r + 1);
  c.lineTo(-5, -r + 9);
  c.lineTo(5, -r + 9);
  c.closePath();
  c.fillStyle = Math.abs(t.roll) > 1.05 ? INK.warn : INK.gold;
  c.fill();
  c.restore();
  // The aircraft, fixed.
  c.beginPath();
  c.moveTo(-32, 0);
  c.lineTo(-13, 0);
  c.lineTo(-13, 6);
  c.moveTo(32, 0);
  c.lineTo(13, 0);
  c.lineTo(13, 6);
  line(c, INK.gold, 2.4);
  c.fillStyle = INK.gold;
  c.fillRect(-1.5, -1.5, 3, 3);
  // Turning: a bead that slides the way the nose is swinging.
  const yaw = Math.max(-1, Math.min(1, t.yawRate / 0.6));
  c.beginPath();
  c.moveTo(-7, r - 5);
  c.lineTo(-7, r + 5);
  c.moveTo(7, r - 5);
  c.lineTo(7, r + 5);
  line(c, INK.text, 1.2);
  c.fillStyle = INK.edge;
  c.beginPath();
  c.arc(yaw * 30, r, 5, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = INK.text;
  c.beginPath();
  c.arc(yaw * 30, r, 3.8, 0, Math.PI * 2);
  c.fill();
  c.restore();

  const kt = t.airspeed / KTS, lx = 108, rx = W - 108;
  tape(c, lx, -1, kt, jet ? 60 : 30, jet ? 10 : 5, jet ? 50 : 20);
  const alt = t.baroAlt;
  tape(c, rx, 1, alt, 60, 10, 50, t.radarAlt < 450 ? alt - t.radarAlt : undefined);
  readout(c, 0, 72, String(Math.round(kt)), 'KT');
  const low = t.verticalSpeed < -5 && t.radarAlt < 60;
  readout(c, W - 72, 72, String(Math.round(alt)), 'M');
  text(c, jet?.mach !== undefined ? `M ${jet.mach.toFixed(2)}   ${t.gLoad.toFixed(1)} G` : `GS ${Math.round(t.groundSpeed / KTS)}`, 36, cy + 27, 10.5, INK.dim);
  text(c, t.radarAlt < 450 ? `RAD ${t.radarAlt < 10 ? t.radarAlt.toFixed(1) : Math.round(t.radarAlt)}` : 'RAD —', W - 36, cy + 27, 10.5, t.radarAlt < 15 ? INK.gold : INK.dim);
  // Climb and descent, m/s.
  const vs = t.verticalSpeed;
  text(c, `${vs > 0.05 ? '▲' : vs < -0.05 ? '▼' : '◆'} ${Math.abs(vs).toFixed(1)}`, W - 36, cy - 27, 10.5, low ? INK.danger : INK.dim, 'center', low ? 800 : 600);
}

/** The figure a tape is read against. */
function readout(c: Ctx, x: number, w: number, value: string, unit: string): void {
  const cy = FLIGHT_H / 2;
  c.fillStyle = 'rgba(14,12,8,0.62)';
  c.beginPath();
  c.roundRect(x, cy - 15, w, 30, 3);
  c.fill();
  text(c, value, x + w - 23, cy + 0.5, value.length > 4 ? 17 : 21, INK.text, 'right', 680);
  text(c, unit, x + w - 6, cy + 4, 9, INK.dim, 'right', 700);
}

/** A ground vehicle's: speed large, gear, heading, and the hull's lean drawn as the hull itself. */
export function drawDrive(c: Ctx, t: Telemetry): void {
  const W = FLIGHT_W, H = FLIGHT_H, cx = W / 2, cy = H - 40;
  c.clearRect(0, 0, W, H);
  const v = Math.round(Math.hypot(t.groundSpeed, t.verticalSpeed) * 3.6);
  text(c, String(v), cx - 58, cy - 2, 34, INK.text, 'right', 680);
  text(c, 'KM/H', cx - 52, cy + 7, 9, INK.dim, 'left', 700);
  const gears: [string, boolean][] = [['R', t.collective < -0.05], ['N', Math.abs(t.collective) <= 0.05], ['D', t.collective > 0.05]];
  gears.forEach(([g, on], i) => text(c, g, cx - 116 + i * 18, cy + 24, 11, on ? INK.gold : INK.faint, 'center', on ? 800 : 650));
  const roll = Math.abs(t.roll), col = roll > 0.45 ? INK.danger : roll > 0.3 ? INK.warn : INK.text;
  const hull = (x: number, angle: number, side: boolean, name: string) => {
    c.save();
    c.translate(x, cy - 4);
    c.beginPath();
    c.moveTo(-24, 0);
    c.lineTo(24, 0);
    c.setLineDash([2, 4]);
    line(c, INK.faint, 1);
    c.setLineDash([]);
    c.rotate(angle);
    c.beginPath();
    if (side) {
      c.moveTo(-18, 3);
      c.lineTo(-20, -3);
      c.lineTo(14, -3);
      c.lineTo(20, 0);
      c.lineTo(17, 3);
      c.closePath();
      c.rect(-9, -9, 15, 6);
      c.moveTo(6, -7);
      c.lineTo(23, -7);
    } else {
      c.rect(-13, -4, 26, 6);
      c.rect(-14, 1, 6, 6);
      c.rect(8, 1, 6, 6);
      c.rect(-7, -10, 14, 6);
    }
    line(c, col, 1.4);
    c.restore();
    text(c, `${Math.round(Math.abs((angle * 180) / Math.PI))}°`, x, cy + 17, 10.5, col === INK.text ? INK.dim : col);
    text(c, name, x, cy + 30, 9, INK.dim, 'center', 700);
  };
  hull(cx + 40, -t.pitch, true, 'SLOPE');
  hull(cx + 108, t.roll, false, 'LEAN');
}

/** The compass along the top. */
export function drawCompass(c: Ctx, W: number, H: number, heading: number): void {
  c.clearRect(0, 0, W, H);
  const deg = (heading * 180) / Math.PI, ppd = 4, span = W / 2 / ppd;
  const names: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
  for (let d = Math.ceil((deg - span) / 5) * 5; d <= deg + span; d += 5) {
    const x = W / 2 + (d - deg) * ppd, dn = ((d % 360) + 360) % 360;
    c.globalAlpha = Math.max(0, Math.min(1, (W / 2 - Math.abs(x - W / 2)) / 70));
    const card = names[dn];
    c.beginPath();
    c.moveTo(x, 22);
    c.lineTo(x, 22 + (dn % 10 === 0 ? 8 : 4));
    line(c, INK.text, 1.2);
    if ((card || dn % 30 === 0) && Math.abs(x - W / 2) > 30) text(c, card ?? String(dn).padStart(3, '0'), x, 11, card ? 13 : 10.5, card ? INK.text : INK.dim, 'center', card ? 750 : 600);
  }
  c.globalAlpha = 1;
  text(c, String(((Math.round(deg) % 360) + 360) % 360).padStart(3, '0'), W / 2, 10, 17, INK.text, 'center', 700);
  c.beginPath();
  c.moveTo(W / 2, 21);
  c.lineTo(W / 2 - 5, 31);
  c.lineTo(W / 2 + 5, 31);
  c.closePath();
  c.fillStyle = INK.gold;
  c.fill();
}
