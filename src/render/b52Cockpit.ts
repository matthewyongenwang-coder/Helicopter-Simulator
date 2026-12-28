import * as THREE from 'three';
import type { Station } from '../data/aircraftVisual';
import { fineStations, windowCut } from './b52Model';
import type { CockpitFrame } from './cockpit';
import { drawPFD } from './cockpitDisplays';
import { loft } from './heliModel';
import { stationAt } from './heliDetail';
import {
  AMBER, basis, box, CYAN, cylX, cylY, cylZ, DIM, type Draw, FONT, frame, GREEN, InteriorKit, jetSystems, mapPage, RED, rwrPage, textPage, tr, V, WHITE,
} from './vehicleInteriors';

/**
 * The B-52H's upper deck, as the aircraft commander sees it from the left seat.
 *
 * A wide flight deck under a low roof: the six-pane windscreen with its eyebrow
 * windows and two side windows a side, a long glareshield with the bomb-door and
 * bomb-run lights, an instrument panel across the whole width (each pilot's
 * flight display, map and standby dials, eight columns of engine gauges in the
 * middle, the weapons page and the bomb-bay page), a pedestal between the seats
 * with eight throttles that move together, two control columns with ram's-horn
 * wheels, an overhead panel, side consoles, and behind it all the electronic
 * warfare officer's and gunner's aft-facing stations against the bulkhead, with
 * the ladder down to the navigators' deck.
 */

export interface B52CockpitSpec {
  eye: THREE.Vector3;
  stations: Station[];
  isWindow: (x: number, y: number, z: number) => boolean;
  engines: number;
}

const clamp = THREE.MathUtils.clamp;

/** Weapons: every bomb type with what is left, the selected one framed, the stick and the doors. */
const weaponsPage: Draw = (g, f) => {
  const v = f.veh;
  frame(g, 'WPN  BOMBS', AMBER);
  const types = v.bombTypes ?? [], stock = v.bombStock ?? [], sel = v.bombType ?? 0;
  g.font = `bold 14px ${FONT}`;
  g.textBaseline = 'middle';
  types.forEach((t, i) => {
    const y = 48 + i * 30, left = stock[i] ?? 0;
    if (i === sel) {
      g.strokeStyle = AMBER;
      g.lineWidth = 2;
      g.strokeRect(8, y - 12, 240, 24);
    }
    g.fillStyle = left > 0 ? (i === sel ? WHITE : GREEN) : DIM;
    g.textAlign = 'left';
    g.fillText(t.short, 14, y);
    g.textAlign = 'right';
    g.fillText(`${left}/${t.count}`, 240, y);
    // A row of pips: what is still on the racks.
    const pips = Math.min(t.count, 30), on = Math.round((left / Math.max(1, t.count)) * pips);
    for (let k = 0; k < pips; k++) {
      g.fillStyle = k < on ? (i === sel ? AMBER : GREEN) : '#1c2a22';
      g.fillRect(70 + k * 3.6, y - 4, 2.4, 8);
    }
  });
  g.textAlign = 'left';
  g.font = `bold 13px ${FONT}`;
  g.fillStyle = v.bayOpen ? AMBER : '#3a3a2a';
  g.fillText('DOORS OPEN', 12, 214);
  g.fillStyle = v.bombRun ? GREEN : '#3a3a2a';
  g.fillText('RUN', 130, 214);
  g.fillStyle = (stock[sel] ?? 0) > 0 ? GREEN : RED;
  g.fillText((stock[sel] ?? 0) > 0 ? 'RDY' : 'EMPTY', 180, 214);
  g.fillStyle = WHITE;
  g.fillText(`TOTAL ${stock.reduce((a, b) => a + b, 0)}`, 12, 238);
};

/** Bomb bay: a plan of the bay and wing stations, each rack lit while it still holds a bomb. */
const bayPage: Draw = (g, f) => {
  const v = f.veh;
  frame(g, 'BAY / STA', CYAN);
  const types = v.bombTypes ?? [], stock = v.bombStock ?? [];
  g.strokeStyle = '#4a5a60';
  g.lineWidth = 2;
  g.strokeRect(118, 34, 20, 210);
  g.beginPath();
  g.moveTo(118, 110);
  g.lineTo(14, 175);
  g.lineTo(14, 190);
  g.lineTo(118, 150);
  g.moveTo(138, 110);
  g.lineTo(242, 175);
  g.lineTo(242, 190);
  g.lineTo(138, 150);
  g.stroke();
  // Doors.
  g.fillStyle = v.bayOpen ? AMBER : '#203038';
  g.fillRect(112, 78, 4, 96);
  g.fillRect(140, 78, 4, 96);
  // Each bomb as a dot at its rack, scaled from body axes (x across, z along).
  types.forEach((t, i) => {
    const left = stock[i] ?? 0, from = t.from ?? [];
    for (let n = 0; n < Math.min(t.count, from.length); n++) {
      const p = from[n];
      const sx = 128 + p[0] * 7.6, sy = 140 + p[2] * 7.4;
      g.fillStyle = n >= t.count - left ? (i === (v.bombType ?? 0) ? AMBER : GREEN) : '#1c2a22';
      if (t.kind === 'mop' || t.kind === 'nuke') g.fillRect(sx - 3, sy - 9, 6, 18);
      else g.fillRect(sx - 1.5, sy - 1.5, 3, 3);
    }
  });
};

/** Defensive systems: the threat ring, and the jammer and flare state. */
const ewPage: Draw = (g, f) => {
  rwrPage(g, f);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.font = `bold 12px ${FONT}`;
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.fillStyle = f.veh.threat ? RED : GREEN;
  g.fillText(f.veh.threat ? 'JAM  ACTIVE' : 'JAM  STBY', 12, 244);
  g.fillStyle = (f.veh.flares ?? 0) > 20 ? GREEN : AMBER;
  g.textAlign = 'right';
  g.fillText(`FLR ${f.veh.flares ?? 0}`, 244, 244);
};

export class B52Cockpit {
  readonly group: THREE.Group;
  private kit: InteriorKit;
  private columns: THREE.Group[] = [];
  private wheels: THREE.Group[] = [];
  private throttles: THREE.Group[] = [];
  private pedals: THREE.Group[] = [];
  private gear = new THREE.Group();
  private sp = 0;
  private sr = 0;
  private thr = 0;
  private yaw = 0;
  private gearA = -0.45;

  constructor(s: B52CockpitSpec) {
    const kit = (this.kit = new InteriorKit(s.engines, { panel: 0x3b4043, trim: 0x2f3437, wall: 0x50564e, frame: 0x2a2d30, floor: 0x24272a, seat: 0x3c4236, cushion: 0x2d3229, strap: 0x6c674b }, 0.1, {
      floor: s.eye.y - 1.15, sill: 1.0, panel: V(0, 0.8, -19.5), half: 1.1, eye: s.eye.clone(),
    }));
    this.group = kit.group;
    const M = kit.M, put = kit.put.bind(kit), strut = kit.strut.bind(kit);
    const ey = s.eye.y, ez = s.eye.z;
    const floorY = ey - 1.15, seatY = ey - 0.8;
    const zPanel = -19.58, zBulk = -16.9;
    const PX = [-0.55, 0.55];

    // ─── Lining: the fuselage's inner skin, windows cut through it ──────────
    const K = 0.965;
    const lining = loft(fineStations(s.stations, -21.6, -16.4, 0.1, K), new THREE.Color(), new THREE.Color(), undefined, 96);
    lining.deleteAttribute('color');
    windowCut(M.wallIn, 'skin', K, 0.1);
    put(lining, M.wallIn, new THREE.Matrix4());
    // Stringers along the walls.
    for (const sx of [-1, 1]) for (const y of [0.55, 0.78]) strut(V(sx * 1.43, y, -19.4), V(sx * 1.43, y, -17.0), 0.012, M.frame);
    // Window frames: posts between the windscreen panes, and round the side windows.
    const surfY = (x: number, z: number) => {
      const st = stationAt(s.stations, z), ax = Math.min(0.999, Math.abs(x) / st.w);
      return st.y + st.h * Math.pow(1 - Math.pow(ax, st.p), 1 / st.p);
    };
    for (const x of [0, -0.62, 0.62, -1.12, 1.12]) {
      const point = (t: number) => {
        const z = THREE.MathUtils.lerp(-21.82 + 0.97 * Math.abs(x) ** 2, -19.77, t);
        return V(x * K, surfY(x, z) * K - 0.015, z);
      };
      for (let i = 0; i < 6; i++) {
        const a = point(i / 6), b = point((i + 1) / 6);
        strut(a, b, 0.032, M.frame);
        const inset = V(0.03, -0.006, 0.01);
        strut(a.clone().add(inset), b.clone().add(inset), 0.011, M.rubber);
        put(cylZ(0.009, 0.009, 0.02, 6), M.steel, tr(a.x, a.y - 0.024, a.z + 0.023));
      }
    }
    for (const sx of [-1, 1]) {
      const x = sx * 1.43;
      for (const y of [0.85, 1.62]) strut(V(x, y, -19.65), V(x, y, -17.55), 0.024, M.frame);
      for (const z of [-19.65, -18.62, -17.55]) strut(V(x, 0.85, z), V(x, 1.62, z), 0.024, M.frame);
      // Window curtain, rolled up; a sun visor clipped above each pilot.
      put(cylZ(0.035, 0.035, 1.9, 10), M.olive, tr(sx * 1.38, 1.7, -18.6));
      put(box(0.32, 0.18, 0.012), M.shield, tr(PX[sx < 0 ? 0 : 1], 1.83, -19.55, -0.6));
    }

    // ─── Floor, rear bulkhead with the EW and gunner stations ─────────────────
    put(box(2.7, 0.04, zBulk + 20.4), M.floor, tr(0, floorY, (zBulk - 20.4) / 2));
    for (let z = -20.2; z < zBulk; z += 0.3) put(box(2.6, 0.006, 0.02), M.steel, tr(0, floorY + 0.022, z));
    put(box(2.9, 2.0, 0.05), M.wall, tr(0, floorY + 0.95, zBulk));
    // Ladder hatch down to the lower deck, between the aft stations.
    put(box(0.6, 0.008, 0.7), M.shield, tr(0, floorY + 0.024, zBulk - 0.45));
    for (const sx of [-1, 1]) strut(V(sx * 0.32, floorY, zBulk - 0.1), V(sx * 0.32, floorY + 0.9, zBulk - 0.1), 0.015, M.yellow);
    strut(V(-0.32, floorY + 0.9, zBulk - 0.1), V(0.32, floorY + 0.9, zBulk - 0.1), 0.015, M.yellow);
    // Bulkhead stations: the gunner (left) and the electronic warfare officer (right), facing aft.
    const back = (x: number, y: number) => basis(V(x, y, zBulk - 0.03), V(-1, 0, 0), V(0, 1, 0));
    for (const [i, x] of [-0.85, 0.85].entries()) {
      put(box(0.75, 0.06, 0.35), M.panel, tr(x, floorY + 0.75, zBulk - 0.2));
      put(box(0.75, 0.7, 0.03), M.panel, tr(x, floorY + 1.15, zBulk - 0.045));
      kit.screen(i === 0 ? jetSystems : ewPage, 0.22, 0.22, back(x - 0.13, floorY + 1.2), { keys: true });
      kit.screen(i === 0 ? bayPage : rwrPage, 0.18, 0.18, back(x + 0.2, floorY + 1.22), { keys: true });
      kit.face(i === 0 ? 'breakers' : 'radio', 0.3, 0.12, back(x, floorY + 0.95));
      kit.consoleFaces(i === 0 ? ['keys'] : ['sincgars'], x, floorY + 0.785, 0.28, zBulk - 0.37, zBulk - 0.04);
      // Aft-facing seat (its back toward the pilots).
      const sz = zBulk - 0.75;
      put(box(0.46, seatY - 0.06 - floorY, 0.4), M.seat, tr(x, (seatY - 0.06 + floorY) / 2, sz));
      put(box(0.42, 0.06, 0.42), M.cushion, tr(x, seatY, sz));
      put(box(0.46, 0.85, 0.08), M.seat, tr(x, seatY + 0.42, sz - 0.24, -0.15));
      put(box(0.32, 0.24, 0.16), M.seat, tr(x, seatY + 0.92, sz - 0.3, -0.15));
      for (let k = 0; k < 5; k++) put(box(0.022, 0.02, 0.022), k % 2 ? M.yellow : M.knob, tr(x - 0.044 + k * 0.022, seatY + 0.03, sz + 0.24));
    }
    // Breaker panels on the bulkhead's sides; an oxygen bottle and a fire extinguisher.
    for (const sx of [-1, 1]) kit.face('breakers', 0.24, 0.36, basis(V(sx * 1.32, floorY + 1.05, zBulk - 0.03), V(-1, 0, 0), V(0, 1, 0)));
    put(cylY(0.07, 0.07, 0.42, 14), M.olive, tr(-0.3, floorY + 0.25, zBulk - 0.15));
    put(cylY(0.05, 0.05, 0.36, 12), M.red, tr(0.35, floorY + 0.2, zBulk - 0.12));
    put(cylY(0.016, 0.016, 0.08, 8), M.knob, tr(0.35, floorY + 0.42, zBulk - 0.12));

    const deck = kit.airplane('b52');
    // ─── Glareshield, its lamps, and the instrument panel ─────────────────────
    const gy = 1.02;
    put(box(2.55, 0.06, 0.75), M.shield, tr(0, gy - 0.03, zPanel - 0.36));
    put(cylX(0.03, 0.03, 2.5, 12), M.shield, tr(0, gy - 0.04, zPanel + 0.03));
    const lip = (x: number) => tr(x, gy - 0.06, zPanel + 0.065);
    for (const px of PX) {
      deck.coaming(px, gy + 0.001, zPanel - 0.13, 0.8, 0.26);
      deck.labels([-0.2, -0.11, 0.11, 0.2].map(x => px + x), gy - 0.06, zPanel + 0.0716, 0.07);
      kit.lamp(0.07, 0.03, lip(px - 0.2), 0xffa600, (f) => !!f.tel.warnings || f.tel.fuelFraction < 0.15);
      kit.lamp(0.07, 0.03, lip(px - 0.11), 0xff2a14, (f) => (f.engine === 'failed' || f.tel.health < 0.35 || !!f.veh.threat) && Math.floor(f.tel.time * 2.5) % 2 === 0);
      kit.lamp(0.07, 0.03, lip(px + 0.11), 0xffb020, (f) => !!f.veh.bayOpen);
      kit.lamp(0.07, 0.03, lip(px + 0.2), 0x40ff70, (f) => !!f.veh.bombRun);
    }
    deck.strip(PX[0], gy - 0.012, zPanel + 0.074, 0.25);
    deck.plate('type', 0.11, 0.05, tr(0, gy - 0.035, zPanel + 0.063));
    const tilt = 0.12, PH = 0.56, PW = 2.5;
    const PM = basis(V(0, gy - 0.07, zPanel), V(1, 0, 0), V(0, Math.cos(tilt), -Math.sin(tilt)));
    const on = (x: number, y: number, z = 0) => PM.clone().multiply(tr(x, y, z));
    for (const side of [-1, 1]) {
      deck.switches(on(side * 1.148, -0.163), 0.14, 0.237);
      deck.plate('vent', 0.13, 0.088, on(side * 1.148, -0.342, 0.002));
    }
    put(box(PW, PH, 0.05), M.panel, on(0, -PH / 2, -0.025));
    const bottom = V(0, -PH, 0).applyMatrix4(PM);
    put(box(PW, bottom.y - floorY, 0.03), M.wall, tr(0, (bottom.y + floorY) / 2, zPanel - 0.05));
    for (const [i, px] of PX.entries()) {
      const sx = i === 0 ? -1 : 1;
      // Flight display inboard, map or weapons outboard, steam standbys beside them.
      kit.screen(drawPFD, 0.2, 0.2, on(px + sx * 0.1, -0.15), { keys: true });
      kit.screen(i === 0 ? mapPage : weaponsPage, 0.2, 0.2, on(px + sx * 0.38, -0.15), { keys: true });
      const dx = px - sx * 0.2;
      kit.dial('asi', 0.034, on(dx, -0.1));
      kit.dial('att', 0.042, on(dx, -0.2));
      kit.dial('alt', 0.034, on(dx, -0.31));
      kit.dial('vsi', 0.03, on(px + sx * 0.04, -0.36));
      kit.dial('hdg', 0.034, on(px + sx * 0.18, -0.36));
      kit.dial('turn', 0.026, on(px + sx * 0.32, -0.36));
      kit.face('annun', 0.32, 0.034, on(px + sx * 0.25, -0.45, 0.002));
      kit.face(i === 0 ? 'gannun' : 'placard', 0.16, 0.06, on(px + sx * 0.48, -0.37, 0.002));
    }
    // Eight engines: a column each of rpm, turbine temperature, pressure ratio and fuel flow.
    const n = s.engines, colW = 0.054;
    for (let e = 0; e < n; e++) {
      const x = -((n - 1) * colW) / 2 + e * colW;
      kit.dial('nr', 0.022, on(x, -0.07));
      kit.dial('tot', 0.022, on(x, -0.13));
      kit.dial('tq', 0.022, on(x, -0.19));
      kit.dial('fuel', 0.022, on(x, -0.25));
    }
    kit.screen(textPage((f) => [
      [`THR ${Math.round((f.veh.throttle ?? 0) * 100)}%`, `FF ${Math.round(f.tel.fuelFlow * 3600)}`],
      [`FUEL ${Math.round(f.tel.fuel)}`, `G ${f.tel.gLoad.toFixed(1)}`],
    ], 3), 0.3, 0.1, on(0, -0.34), { bezel: 0.014 });
    kit.screen(bayPage, 0.14, 0.14, on(0, -0.47), { bezel: 0.014 });
    // Panel screws.
    for (let i = 0; i <= 16; i++) for (const y of [-0.012, -PH + 0.012]) put(cylZ(0.004, 0.004, 0.004, 8), M.metal, on(-PW / 2 + 0.02 + (i * (PW - 0.04)) / 16, y, 0.002));
    // Gear handle on the centre panel's right, with its lights.
    const gx = 0.24, gyP = -0.47;
    put(box(0.07, 0.11, 0.012), M.knob, on(gx, gyP, 0.006));
    const gm = new THREE.Group();
    gm.applyMatrix4(on(gx, gyP, 0.012));
    kit.group.add(gm);
    gm.add(this.gear);
    put(box(0.014, 0.014, 0.08), M.metal, tr(0, 0, 0.04), this.gear);
    put(cylX(0.026, 0.026, 0.02, 16), M.cream, tr(0, 0, 0.085), this.gear);
    for (let i = 0; i < 4; i++) kit.lamp(0.013, 0.013, on(gx + 0.055, gyP + 0.04 - i * 0.022, 0.008), 0x40ff60, (f) => (f.veh.gearPos ?? 0) > 0.98);

    // ─── Pedestal and the eight throttles ─────────────────────────────────────
    const pedTop = floorY + 0.62, pz0 = zPanel + 0.05, pz1 = -18.0;
    put(box(0.42, pedTop - floorY, pz1 - pz0), M.panel, tr(0, (pedTop + floorY) / 2, (pz0 + pz1) / 2));
    put(box(0.44, 0.02, pz1 - pz0 + 0.02), M.trim, tr(0, pedTop, (pz0 + pz1) / 2));
    kit.consoleFaces(['radio', 'autopilot', 'xpdr'], 0, pedTop + 0.011, 0.38, -19.05, pz1);
    // The throttle quadrant: a raised hump with a slot per lever.
    const tq = -19.32;
    put(box(0.4, 0.07, 0.3), M.knob, tr(0, pedTop + 0.04, tq));
    for (let e = 0; e < n; e++) {
      const x = -0.175 + e * 0.05;
      put(box(0.012, 0.005, 0.24), M.shield, tr(x, pedTop + 0.077, tq));
      const lever = new THREE.Group();
      lever.position.set(x, pedTop + 0.075, tq + 0.02);
      kit.group.add(lever);
      this.throttles.push(lever);
      put(box(0.012, 0.14, 0.016), M.steel, tr(0, 0.07, 0), lever);
      put(box(0.04, 0.03, 0.035), M.knob, tr(0, 0.145, 0), lever);
    }
    put(box(0.09, 0.015, 0.12), M.yellow, tr(0.235, pedTop + 0.06, tq + 0.05));
    // Spoiler lever, and the trim wheels on the pedestal's sides.
    put(box(0.02, 0.14, 0.02), M.metal, tr(-0.24, pedTop + 0.07, tq + 0.1, 0.3));
    put(box(0.05, 0.03, 0.04), M.cream, tr(-0.24, pedTop + 0.14, tq + 0.08));
    for (const sx of [-1, 1]) put(cylX(0.08, 0.08, 0.025, 20), M.knob, tr(sx * 0.215, floorY + 0.38, -18.6));

    // ─── Control columns with ram's-horn wheels, rudder pedals, side consoles ──
    for (const [i, px] of PX.entries()) {
      const col = new THREE.Group();
      col.position.set(px, floorY + 0.05, -19.3);
      kit.group.add(col);
      this.columns.push(col);
      put(box(0.14, 0.06, 0.22), M.knob, tr(px, floorY + 0.03, -19.3));
      put(cylY(0.03, 0.035, 0.72, 12), M.frame, tr(0, 0.36, 0.065, 0.18), col);
      const wheel = new THREE.Group();
      wheel.position.set(0, 0.73, 0.13);
      wheel.rotation.x = 0.35;
      col.add(wheel);
      this.wheels.push(wheel);
      put(cylZ(0.035, 0.04, 0.08, 12), M.knob, tr(0, 0, -0.03), wheel);
      put(box(0.34, 0.035, 0.035), M.knob, tr(0, 0, 0.01), wheel);
      for (const sx of [-1, 1]) {
        put(box(0.035, 0.13, 0.04), M.rubber, tr(sx * 0.17, 0.05, 0.01, 0, 0, sx * 0.12), wheel);
        put(cylY(0.006, 0.006, 0.012, 8), M.red, tr(sx * 0.17, 0.12, 0.01), wheel);
        put(box(0.02, 0.012, 0.016), M.key, tr(sx * 0.12, 0.022, 0.012), wheel);
      }
      put(box(0.1, 0.06, 0.006), M.cream, tr(0, 0.02, 0.03), wheel);
      for (const sx of [-1, 1]) {
        const p = new THREE.Group();
        const z0 = -19.48;
        p.position.set(px + sx * 0.14, floorY + 0.14, z0);
        p.userData = { z0, side: sx };
        kit.group.add(p);
        this.pedals.push(p);
        put(box(0.1, 0.2, 0.022), M.knob, tr(0, 0, 0, -0.5), p);
        put(box(0.085, 0.012, 0.024), M.metal, tr(0, -0.06, 0.035, -0.5), p);
        put(box(0.022, 0.022, 0.2), M.metal, tr(0, -0.08, -0.1), p);
      }
      const sx = i === 0 ? -1 : 1, cx = sx * 1.17, cTop = floorY + 0.58;
      put(box(0.34, cTop - floorY, 1.9), M.panel, tr(cx, (cTop + floorY) / 2, -18.5));
      put(box(0.02, 0.02, 1.9), M.trim, tr(cx - sx * 0.17, cTop - 0.005, -18.5));
      kit.consoleFaces(i === 0 ? ['lights', 'engine', 'fireSup', 'radio'] : ['xpdr', 'sincgars', 'autopilot', 'breakers'], cx, cTop + 0.001, 0.3, -19.45, -17.55);
      // A checklist binder on each console.
      put(box(0.24, 0.035, 0.3), sx < 0 ? M.red : M.olive, tr(cx, cTop + 0.02, -17.75, 0, 0.1));
    }

    // ─── Seats: two ejection seats, the copilot in the right ─────────────────
    for (const px of PX) {
      const sz = ez + 0.05, backZ = ez + 0.3;
      put(box(0.5, seatY - 0.06 - floorY, 0.44), M.seat, tr(px, (seatY - 0.06 + floorY) / 2, sz));
      put(box(0.48, 0.09, 0.48), M.seat, tr(px, seatY - 0.04, sz - 0.02));
      put(box(0.44, 0.05, 0.44), M.cushion, tr(px, seatY + 0.02, sz - 0.03));
      put(box(0.5, 0.95, 0.09), M.seat, tr(px, seatY + 0.46, backZ, 0.14));
      put(box(0.43, 0.75, 0.045), M.cushion, tr(px, seatY + 0.44, backZ - 0.06, 0.14));
      put(box(0.34, 0.28, 0.18), M.seat, tr(px, ey + 0.1, ez + 0.42, 0.14));
      for (const sx of [-1, 1]) {
        strut(V(px + sx * 0.21, seatY - 0.05, ez + 0.36), V(px + sx * 0.2, ey + 0.28, ez + 0.48), 0.016, M.metal);
        put(box(0.04, 0.05, 0.4), M.seat, tr(px + sx * 0.27, seatY + 0.2, sz));
        for (let k = 0; k < 4; k++) put(box(0.042, 0.03, 0.06), k % 2 ? M.yellow : M.knob, tr(px + sx * 0.272, seatY + 0.24, sz - 0.12 + k * 0.06));
        put(box(0.05, 0.64, 0.012), M.strap, tr(px + sx * 0.1, seatY + 0.46, backZ - 0.09, 0.14));
      }
    }
    // The copilot: flight suit, harness, gloves on the wheel, helmet and visor.
    {
      const px = PX[1], sz = ez + 0.05;
      put(box(0.38, 0.5, 0.26), M.olive, tr(px, seatY + 0.34, sz + 0.1, 0.1));
      put(box(0.34, 0.14, 0.42), M.olive, tr(px, seatY + 0.1, sz - 0.12));
      for (const sx of [-1, 1]) {
        put(box(0.13, 0.13, 0.45), M.olive, tr(px + sx * 0.1, seatY + 0.08, sz - 0.3));
        put(box(0.11, 0.4, 0.12), M.olive, tr(px + sx * 0.1, floorY + 0.24, -19.15, -0.3));
        put(box(0.12, 0.07, 0.24), M.knob, tr(px + sx * 0.1, floorY + 0.05, -19.3));
        strut(V(px + sx * 0.22, seatY + 0.55, sz + 0.05), V(px + sx * 0.22, seatY + 0.32, sz - 0.18), 0.045, M.olive);
        strut(V(px + sx * 0.22, seatY + 0.32, sz - 0.18), V(px + sx * 0.17, floorY + 0.8, -19.12), 0.04, M.olive);
        put(box(0.06, 0.08, 0.06), M.knob, tr(px + sx * 0.17, floorY + 0.8, -19.14));
        put(box(0.05, 0.5, 0.012), M.strap, tr(px + sx * 0.09, seatY + 0.36, sz - 0.04, 0.1));
      }
      put(cylY(0.06, 0.065, 0.08, 12), M.olive, tr(px, seatY + 0.64, sz + 0.07));
      put(new THREE.SphereGeometry(0.135, 16, 12).scale(1, 1.08, 1.12), M.cream, tr(px, seatY + 0.8, sz + 0.05));
      put(new THREE.SphereGeometry(0.12, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2).scale(1, 0.8, 0.7), M.lens, tr(px, seatY + 0.78, sz - 0.03));
      put(cylZ(0.022, 0.03, 0.16, 8), M.rubber, tr(px, seatY + 0.68, sz - 0.12, 0.4));
      strut(V(px, seatY + 0.65, sz - 0.2), V(px + 0.12, seatY + 0.3, sz - 0.05), 0.012, M.rubber);
    }

    // ─── Overhead panel, dome lights ─────────────────────────────────────────
    const oy = 1.96, oz0 = -18.85, oz1 = -17.35;
    put(box(0.86, 0.08, oz1 - oz0), M.panel, tr(0, oy + 0.04, (oz0 + oz1) / 2));
    const overhead = (x: number, z: number) => basis(V(x, oy - 0.001, z), V(1, 0, 0), V(0, 0, 1));
    kit.face('engine', 0.38, 0.19, overhead(-0.2, -18.7));
    kit.face('fireSup', 0.38, 0.19, overhead(0.2, -18.7));
    kit.face('lights', 0.38, 0.19, overhead(-0.2, -18.45));
    kit.face('breakers', 0.38, 0.19, overhead(0.2, -18.45));
    kit.face('radio', 0.38, 0.19, overhead(-0.2, -18.2));
    kit.face('vic', 0.38, 0.19, overhead(0.2, -18.2));
    // Eight fire handles in a row.
    for (let e = 0; e < n; e++) put(box(0.04, 0.05, 0.03), M.red, tr(-0.175 + e * 0.05, oy - 0.03, -17.55));
    kit.glow(box(0.16, 0.012, 0.06), 0xffe6c0, tr(0, oy - 0.01, -17.1), 1.1);
    for (const sx of [-1, 1]) kit.glow(cylY(0.03, 0.03, 0.01, 12), 0xffd8a0, tr(sx * 0.9, 1.9, -18.3), 0.9);
    // Oxygen regulators and hoses by each seat; a thermos at the pedestal's aft end.
    for (const [i, px] of PX.entries()) {
      const sx = i === 0 ? -1 : 1;
      put(box(0.08, 0.12, 0.05), M.olive, tr(px + sx * 0.32, floorY + 0.75, ez + 0.2));
      put(cylZ(0.02, 0.02, 0.45, 8), M.rubber, tr(px + sx * 0.32, floorY + 0.62, ez - 0.02));
    }
    put(cylY(0.045, 0.045, 0.24, 12), M.steel, tr(0.12, pedTop + 0.13, pz1 - 0.08));
    put(cylY(0.05, 0.05, 0.04, 12), M.knob, tr(0.12, pedTop + 0.27, pz1 - 0.08));

    kit.finish();
    // The lining is lit by the cabin, not by shadow-mapped sun: at this aircraft's size the sun's shadow map is too
    // coarse for a cockpit wall, and its texels show as teeth round the window edges.
    kit.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.material === M.wallIn) m.receiveShadow = false;
    });
  }

  /** The columns, wheels, throttles, pedals and gear handle follow the controls; the pages redraw. */
  update(f: CockpitFrame): void {
    const v = f.veh ?? {}, k = Math.min(1, f.dt * 10);
    this.sp += (clamp(f.stickPitch * 0.4, -0.22, 0.22) - this.sp) * k;
    this.sr += (clamp(f.stickRoll * 0.9, -1.0, 1.0) - this.sr) * k;
    for (const c of this.columns) c.rotation.x = -this.sp;
    for (const w of this.wheels) w.rotation.z = -this.sr;
    this.thr += ((v.throttle ?? 0) - this.thr) * Math.min(1, f.dt * 6);
    for (const t of this.throttles) t.rotation.x = 0.4 - this.thr * 0.8;
    this.yaw += (clamp(v.yaw ?? 0, -1, 1) - this.yaw) * k;
    for (const p of this.pedals) p.position.z = p.userData.z0 - p.userData.side * this.yaw * 0.05;
    this.gearA += ((v.gearDown ? -0.45 : 0.45) - this.gearA) * Math.min(1, f.dt * 10);
    this.gear.rotation.x = this.gearA;
    this.kit.update(f);
  }

  dispose(): void {
    this.kit.dispose();
  }
}
