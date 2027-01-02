import { isFoot, isGround, isHeli, kindOf, type VehicleSpec } from '../data/vehicles';
import { TUNING } from '../data/tuning';
import { LOADOUTS } from '../data/weapons';
import { KTS } from '../sim/math';
import { TOUCH } from '../game/device';
import { Warn, type EngineState, type Telemetry } from '../sim/types';
import type { Helipad } from '../world/structures';
import type { WorkerPool } from '../world/workerPool';
import type { World } from '../world/world';
import { FormStrip, type FormState } from './formStrip';
import { condition, drawCompass, drawDrive, drawFlight, FLIGHT_H, FLIGHT_W, gauge, INK, text } from './flightDisplay';
import { el } from './menu';
import { Minimap } from './minimap';

/** Everything the HUD shows, gathered by the game each frame. */
export interface HudState {
  tel: Telemetry;
  aircraft: VehicleSpec;
  /** Jets and ground vehicles: what their instruments show. */
  vehicle?: {
    throttle: number;
    afterburner?: boolean;
    gearDown?: boolean;
    gearPos?: number;
    airbrake?: number;
    aoa?: number;
    mach?: number;
    stall?: boolean;
    /** Jets (F-22): fly-by-wire limiters switched off. */
    fbwOff?: boolean;
    /** Turret angle off the hull, rad (positive right), and the main gun's reload, 0 ready … 1 just fired. */
    turretYaw?: number;
    reload?: number;
    shell?: string;
    shellsLeft?: string;
    /** In the water: swimming, or in deeper than it should be. */
    water?: 'afloat' | 'deep' | null;
  };
  /** The drone truck: ready to launch, or its driver is flying a drone. */
  drone?: 'ready' | 'flying';
  /** The Osprey: its shape (null for everything else). */
  shape?: FormState | null;
  engine: EngineState;
  autohoverEngaged: boolean;
  autohoverActive: boolean;
  /** Jets: what the autoland is doing, while it is engaged. */
  autolandStatus?: string;
  destroyed: boolean;
  destroyedReason: string;
  brake: boolean;
  x: number;
  z: number;
  lastPad: { x: number; z: number } | null;
  hour: number;
  /** Weather label, preset id, and the label it is changing from (null when settled). */
  weather: string;
  weatherId: string;
  weatherLeaving: string | null;
  /** 0 at night, 1 in full daylight. */
  daylight: number;
  nightVision: boolean;
  windX: number;
  windZ: number;
  turbulence: number;
  seed: string;
  /** The mouse is captured for looking around. */
  mouseLook: boolean;
  /** Combat warnings, most urgent first: [class, text]. */
  combat?: [string, string][];
}

export interface HudActions {
  respawn(): void;
  menu(): void;
  /** Current key label for each action, for the hints. */
  keys(): Record<string, string>;
}

const TAPE_W = 440, TAPE_H = 34, GAUGE_W = 208, GAUGE_H = 134;

/** Warnings in priority order: bit, text, severity. */
const WARNINGS: [number, string, 'warning' | 'caution'][] = [
  [Warn.EngineOut, 'Engine out', 'warning'],
  [Warn.SinkRate, 'Sink rate', 'warning'],
  [Warn.TailRotor, 'Tail rotor failure', 'warning'],
  [Warn.Damage, 'Damage', 'caution'],
  [Warn.LowFuel, 'Low fuel', 'caution'],
  [Warn.LowerCollective, 'Lower collective to start', 'caution'],
];

function hidpi(w: number, h: number, cls: string): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const c = el('canvas', { class: cls });
  c.width = w * dpr;
  c.height = h * dpr;
  c.style.width = `${w}px`;
  c.style.height = `${h}px`;
  const ctx = c.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return [c, ctx];
}

/** One thing worth knowing now, for thumbs. */
function touchHint(s: HudState, kind: ReturnType<typeof kindOf>): [string, string][] {
  const t = s.tel, flying = 'Drag anywhere to look and aim';
  const say = s.destroyed ? ''
    : s.drone === 'flying' ? 'Push the left joystick up to fly where you look'
    : kind === 'foot' ? 'Left thumb walks, right thumb looks'
    : kind === 'ground' ? (isGround(s.aircraft) && s.aircraft.class === 'mlrs' ? 'Tap Fire map to pick a target' : 'Left thumb drives, right thumb aims')
    : kind === 'jet' ? (!t.onGround ? flying : t.airspeed < 30 ? 'Push the right joystick up for power' : 'Pull the left joystick back to take off')
    : s.engine === 'starting' ? 'Wait for the rotor'
    : t.onGround && t.rotorRpm >= TUNING.engine.greenMin ? 'Push the right joystick up to lift off'
    : t.onGround ? '' : flying;
  return say ? [['', say]] : [];
}

const pad2 = (n: number) => String(Math.floor(n)).padStart(2, '0');

/** What part of the day an hour falls in. */
function dayPhase(h: number): string {
  if (h >= 5 && h < 7) return 'Dawn';
  if (h >= 7 && h < 11) return 'Morning';
  if (h >= 11 && h < 13.5) return 'Midday';
  if (h >= 13.5 && h < 17) return 'Afternoon';
  if (h >= 17 && h < 19) return 'Dusk';
  if (h >= 19 && h < 22) return 'Evening';
  return 'Night';
}

/** Weather glyphs, 20 × 20, stroked in the current colour. */
const CLOUD = '<path d="M6.2 15.5h8.3a3.2 3.2 0 0 0 .3-6.4 4.6 4.6 0 0 0-8.8 1.2 2.6 2.6 0 0 0 .2 5.2z"/>';
const SUN = '<circle cx="10" cy="10" r="3.4"/><path d="M10 2.6v1.8M10 15.6v1.8M2.6 10h1.8M15.6 10h1.8M4.8 4.8l1.3 1.3M13.9 13.9l1.3 1.3M4.8 15.2l1.3-1.3M13.9 6.1l1.3-1.3"/>';
const MOON = '<path d="M14.6 12.9A6 6 0 0 1 7.1 5.4a6 6 0 1 0 7.5 7.5z"/>';
const RAISED = (body: string) => `<g transform="translate(0 -2.5)">${body}</g>`;
const ICONS: Record<string, (night: boolean) => string> = {
  clear: (n) => (n ? MOON : SUN),
  fair: (n) => `<g transform="translate(3.2 -3.2) scale(0.62)">${n ? MOON : SUN}</g>${CLOUD}`,
  gale: () => '<path d="M2.5 7.5h9.2a2.3 2.3 0 1 0-2.3-2.3M2.5 11h12.8a2.3 2.3 0 1 1-2.3 2.3M2.5 14.5h6"/>',
  mist: () => '<path d="M3 7h14M5 10.5h12M3 14h11"/>',
  fog: () => '<path d="M3 5.5h14M3 9h14M3 12.5h14M5 16h10"/>',
  overcast: () => `<path d="M8.6 6.6a3.6 3.6 0 0 1 6.6 1.4 2.5 2.5 0 0 1 .4 5" opacity="0.55"/>${CLOUD}`,
  showers: (n) => `${RAISED(`<g transform="translate(3.2 -3.2) scale(0.62)">${n ? MOON : SUN}</g>${CLOUD}`)}<path d="M8 15.8l-.7 1.8M12 15.8l-.7 1.8"/>`,
  rain: () => `${RAISED(CLOUD)}<path d="M6.8 15.6l-.8 2M10 15.6l-.8 2M13.2 15.6l-.8 2"/>`,
  storm: () => `${RAISED(CLOUD)}<path d="M10.6 13.2l-2 3.2h2.6l-1.6 2.8"/>`,
  snow: () => `${RAISED(CLOUD)}<path d="M7 16.4h.01M10 17.6h.01M13 16.4h.01" stroke-width="2.4"/>`,
};

/** Flight instruments, engine gauges, warnings, minimap and the crash banner. */
export class Hud {
  readonly minimap: Minimap;
  private flight: CanvasRenderingContext2D;
  private flightCanvas: HTMLCanvasElement;
  private lastSaid = '';
  private tape: CanvasRenderingContext2D;
  private gauges: CanvasRenderingContext2D;
  private info = el('div', { class: 'hud-seed hud-panel' });
  private sky = el('div', { class: 'hud-sky hud-panel', role: 'status', 'aria-label': 'Time and weather' });
  private dial: CanvasRenderingContext2D;
  private skyClock = el('div', { class: 'clock num' });
  private skyPhase = el('div', { class: 'phase' });
  private wxIcon = el('span', { class: 'wx-icon', 'aria-hidden': 'true' });
  private wxLabel = el('span', { class: 'wx-label' });
  private wxSub = el('div', { class: 'wx-sub num' });
  private nvg = el('div', { class: 'nvg-chip' }, 'NVG');
  private lastSky = '';
  private lastIcon = '';
  private hint = el('div', { class: 'hud-hint hud-panel' });
  private mapCap = el('div', { class: 'cap' });
  /** Warnings. CombatHud puts them in its stack at the top, under any cards there. */
  readonly pills = el('div', { class: 'pills', 'aria-live': 'polite' });
  private banner: HTMLElement;
  private bannerReason = el('p', {});
  private forms = new FormStrip();
  private lastPills = '';
  private lastInfo = '';
  private lastHint = '';
  /** Seconds the present hint has been up: once read, it fades back. */
  private hintAge = 0;
  private bannerTitle = el('h2', {}, 'Aircraft destroyed');
  private lastCap = -1;
  private frame = 0;
  private blink = 0;

  constructor(root: HTMLElement, world: World, pool: WorkerPool, helipads: (x: number, z: number, r: number) => Helipad[], private actions: HudActions) {
    const [flightC, flight] = hidpi(FLIGHT_W, FLIGHT_H, 'flight');
    const [tapeC, tape] = hidpi(TAPE_W, TAPE_H, 'tape');
    const [gC, g] = hidpi(GAUGE_W, GAUGE_H, 'gauges');
    this.flight = flight;
    this.flightCanvas = flightC;
    flightC.setAttribute('role', 'img');
    this.tape = tape;
    this.gauges = g;
    this.minimap = new Minimap(world, pool, helipads, 196);
    const [dialC, dial] = hidpi(38, 38, 'dial');
    this.dial = dial;
    this.sky.append(
      dialC,
      el('div', { class: 'sky-time' }, this.skyClock, this.skyPhase),
      el('div', { class: 'sky-sep' }),
      el('div', { class: 'sky-wx' }, el('div', { class: 'wx-row' }, this.wxIcon, this.wxLabel), this.wxSub),
      this.nvg,
    );

    this.banner = el('div', { class: 'banner glass', role: 'alertdialog', 'aria-label': 'Destroyed' },
      this.bannerTitle,
      this.bannerReason,
      el('div', { class: 'actions' },
        el('button', { class: 'btn primary', onclick: () => actions.respawn() }, 'Respawn'),
        el('button', { class: 'btn', onclick: () => actions.menu() }, 'Menu'),
      ),
    );
    this.banner.style.display = 'none';
    root.append(
      el('div', { class: 'hud-shade', 'aria-hidden': 'true' }),
      this.sky,
      this.info,
      el('div', { class: 'hud-top hud-panel' }, tapeC),
      el('div', { class: 'hud-flight hud-panel' }, flightC),
      el('div', { class: 'hud-engine hud-panel' }, gC),
      el('div', { class: 'hud-map hud-panel' }, this.minimap.canvas, this.mapCap),
      this.forms.root,
      this.hint,
      this.banner,
    );
  }

  update(s: HudState, dt: number): void {
    this.frame++;
    this.blink = (this.blink + dt) % 1;
    const t = s.tel;
    const kind = kindOf(s.aircraft);
    if (this.frame % 2 === 0) {
      if (kind === 'foot') {} // Nothing to fly: FootHud shows what matters.
      else if (kind === 'ground') drawDrive(this.flight, t);
      else drawFlight(this.flight, t, kind === 'jet' ? (s.vehicle ?? {}) : null);
      drawCompass(this.tape, TAPE_W, TAPE_H, t.heading);
    } else if (kind !== 'foot') this.drawGauges(s);
    this.hintAge += dt;
    this.hint.classList.toggle('old', this.hintAge > 14);
    if (this.frame % 6 === 0) {
      this.minimap.draw(s.x, s.z, t.heading, s.lastPad, { x: s.windX, z: s.windZ });
      if (this.lastCap !== this.minimap.zoom) {
        this.lastCap = this.minimap.zoom;
        this.mapCap.replaceChildren(el('span', { class: 'num' }, `${((this.minimap.radius * 2) / 1000).toFixed(1)} km`), el('span', {}, `${this.actions.keys().toggleMap} zoom`));
      }
      this.updateText(s);
    }
    this.updatePills(s);
    this.forms.update(s.destroyed ? null : s.shape ?? null, this.actions.keys());
    this.banner.style.display = s.destroyed ? '' : 'none';
    if (s.destroyed) {
      this.bannerTitle.textContent = isFoot(s.aircraft) ? 'You are down' : 'Aircraft destroyed';
      this.bannerReason.textContent = `${s.destroyedReason || 'Crashed'}. Respawn, or pick another start.`;
    }
  }

  private updateText(s: HudState): void {
    const wind = Math.hypot(s.windX, s.windZ);
    // Direction the wind blows from, in compass degrees (north = −z, east = +x).
    const from = ((Math.atan2(-s.windX, s.windZ) * 180) / Math.PI + 360) % 360;
    const clock = `${pad2(s.hour)}:${pad2((s.hour % 1) * 60)}`;
    const windText = wind < 0.5 ? 'Calm' : `Wind ${String(Math.round(from / 10) * 10 || 360).padStart(3, '0')}° ${Math.round(wind / KTS)} kt${s.turbulence > 1.5 ? ' · gusty' : ''}`;
    if (s.seed !== this.lastInfo) {
      this.lastInfo = s.seed;
      this.info.replaceChildren(el('span', {}, 'Seed'), el('b', {}, s.seed));
    }
    this.updateSky(s, clock, windText);
    // What the drawn instruments read, in words.
    const said = isGround(s.aircraft) || isFoot(s.aircraft)
      ? `Speed ${Math.round(s.tel.groundSpeed * 3.6)} kilometres an hour`
      : `Airspeed ${Math.round(s.tel.airspeed / KTS)} knots, altitude ${Math.round(s.tel.baroAlt)} metres`;
    if (said !== this.lastSaid) this.flightCanvas.setAttribute('aria-label', (this.lastSaid = said));
    const k = this.actions.keys();
    let hint: [string, string][];
    const kind = kindOf(s.aircraft);
    if (s.destroyed) hint = [[k.respawn, 'Respawn'], [k.pause, 'Menu']];
    else if (kind === 'foot') hint = !s.mouseLook ? [['Click', 'Look around'], [k.toggleControls, 'Controls']] : [[`${k.pitchDown} ${k.rollLeft} ${k.pitchUp} ${k.rollRight}`, 'Walk'], [k.collectiveDown, 'Sprint'], [k.autohoverToggle, 'Kneel'], [k.yawLeft, 'Aim'], [k.cameraNext, 'Camera']];
    else if (kind === 'ground' && isGround(s.aircraft) && s.aircraft.class === 'mlrs') hint = [[`${k.pitchDown}/${k.pitchUp}`, 'Drive'], [`${k.rollLeft}/${k.rollRight}`, 'Steer'], [`${k.toggleMap} or ${k.fireGun}`, 'Fire map'], [k.toggleControls, 'Controls']];
    else if (s.drone === 'flying') hint = [[`${k.pitchDown}/${k.pitchUp}`, 'Fly where you look'], [`${k.collectiveUp}/${k.collectiveDown}`, 'Up, down'], ['Click', 'Set it off'], ['Right click', 'Give it up']];
    else if (s.drone === 'ready') hint = [[`${k.pitchDown}/${k.pitchUp}`, 'Drive'], [`${k.rollLeft}/${k.rollRight}`, 'Steer'], ['Stop, then click', 'Launch a drone'], [k.toggleControls, 'Controls']];
    else if (kind === 'ground') hint = [[`${k.pitchDown}/${k.pitchUp}`, 'Drive'], [`${k.rollLeft}/${k.rollRight}`, 'Steer'], ['Mouse', 'Aim'], [k.cameraNext, 'Sight'], [k.toggleControls, 'Controls']];
    else if (kind === 'jet' && s.tel.onGround && s.tel.airspeed < 5) hint = [[k.collectiveUp, 'Throttle up'], [k.wheelBrake, s.brake ? 'Release brake' : 'Parking brake'], [k.toggleControls, 'Controls']];
    else if (kind === 'jet' && s.tel.onGround) hint = [[k.pitchUp, 'Pull up to take off'], [k.collectiveUp, 'Throttle'], [k.gearToggle, 'Gear']];
    else if (kind === 'jet' && s.autohoverEngaged) hint = [[k.autohoverToggle, 'Cancel autoland'], ['Stick', 'Take over']];
    else if (kind === 'jet' && (LOADOUTS[s.aircraft.id]?.bombs?.length ?? 0) > 1) hint = [[`${k.collectiveUp}/${k.collectiveDown}`, 'Throttle'], [k.autohoverToggle, 'Autoland'], [k.dropBomb, 'Release'], [k.switchAmmo, 'Bomb type'], [k.cameraNext, 'Camera']];
    else if (kind === 'jet') hint = [[`${k.collectiveUp}/${k.collectiveDown}`, 'Throttle'], [k.gearToggle, 'Gear'], [k.autohoverToggle, 'Autoland'], [k.dropBomb, 'Bomb'], [k.cameraNext, 'Camera']];
    else if (s.engine === 'off' && s.tel.rotorRpm < 0.05) hint = [[k.engineToggle, 'Start engine'], [k.toggleControls, 'Controls']];
    else if (s.engine === 'starting') hint = [['', 'Rotor spooling up, wait for the green']];
    else if (s.tel.onGround && s.tel.rotorRpm >= TUNING.engine.greenMin) hint = [[k.collectiveUp, 'Hold to lift off'], [k.autohoverToggle, 'Autohover']];
    else if (!s.mouseLook) hint = [['Click', 'Look around'], [k.cameraNext, 'Camera'], [k.toggleControls, 'Controls']];
    else hint = [[k.freeLook, 'Centre view'], [k.cameraNext, 'Camera'], [k.toggleControls, 'Controls']];
    if (TOUCH) hint = touchHint(s, kind);
    const hs = JSON.stringify(hint);
    if (hs !== this.lastHint) {
      this.lastHint = hs;
      this.hintAge = 0;
      const parts: HTMLElement[] = [];
      hint.forEach(([key, text], i) => {
        if (i > 0) parts.push(el('span', { class: 'sep' }, '·'));
        if (key) parts.push(el('kbd', {}, key));
        parts.push(el('span', {}, text));
      });
      this.hint.replaceChildren(...parts);
    }
  }

  /** The time and weather card: a sun/moon dial, the clock, and the weather with its wind. */
  private updateSky(s: HudState, clock: string, windText: string): void {
    this.drawDial(s.hour, s.daylight);
    const night = s.daylight < 0.3;
    const label = s.weatherLeaving ? `${s.weatherLeaving} → ${s.weather}` : s.weather;
    const key = `${clock}|${label}|${windText}|${s.nightVision}`;
    if (key !== this.lastSky) {
      this.lastSky = key;
      this.skyClock.textContent = clock;
      this.skyPhase.textContent = dayPhase(s.hour);
      this.wxLabel.textContent = label;
      this.wxSub.textContent = windText;
      this.nvg.classList.toggle('on', s.nightVision);
      this.sky.classList.toggle('changing', s.weatherLeaving !== null);
    }
    const icon = `${s.weatherId}|${night}`;
    if (icon !== this.lastIcon) {
      this.lastIcon = icon;
      const glyph = (ICONS[s.weatherId] ?? ICONS.fair)(night);
      this.wxIcon.innerHTML = `<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${glyph}</svg>`;
    }
  }

  /** Sky dial: the sun rises on the left at 06:00, peaks at noon and sets on the right; the moon rides opposite. */
  private drawDial(hour: number, daylight: number): void {
    const c = this.dial, S = 38, cx = S / 2, cy = S / 2, r = S / 2 - 2;
    c.clearRect(0, 0, S, S);
    c.save();
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.clip();
    // Sky above the horizon, from deep night to day blue; ground below.
    const d = Math.max(0, Math.min(1, daylight));
    const dusk = Math.max(0, 1 - Math.abs(daylight - 0.35) / 0.25);
    c.fillStyle = `rgb(${Math.round(14 + 70 * d + 120 * dusk)}, ${Math.round(20 + 120 * d + 40 * dusk)}, ${Math.round(40 + 170 * d)})`;
    c.fillRect(0, 0, S, cy);
    c.fillStyle = 'rgba(255,255,255,0.06)';
    c.fillRect(0, cy, S, S - cy);
    c.restore();
    c.strokeStyle = 'rgba(255,255,255,0.22)';
    c.lineWidth = 1;
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.stroke();
    c.beginPath();
    c.moveTo(cx - r, cy);
    c.lineTo(cx + r, cy);
    c.stroke();
    const a = (Math.PI * (hour - 6)) / 12;
    const track = r - 6;
    const body = (ang: number, col: string, rad: number) => {
      const x = cx - Math.cos(ang) * track, y = cy - Math.sin(ang) * track;
      if (y > cy + rad) return;
      c.fillStyle = col;
      c.beginPath();
      c.arc(x, y, rad, 0, Math.PI * 2);
      c.fill();
    };
    body(a + Math.PI, 'rgba(226,232,246,0.92)', 3);
    body(a, INK.gold, 4);
  }

  private updatePills(s: HudState): void {
    const items: [string, string][] = s.destroyed ? [] : [...(s.combat ?? [])];
    if (s.autolandStatus) items.push(['autohover', s.autolandStatus]);
    else if (s.autohoverEngaged) items.push([s.autohoverActive ? 'autohover' : 'autohover standby', s.autohoverActive ? 'Autohover' : 'Autohover standby']);
    const w = s.tel.warnings;
    let n = 0;
    for (const [bit, text, sev] of WARNINGS) {
      if (w & bit && n < 3 && !s.destroyed) {
        items.push([sev, text]);
        n++;
      }
    }
    if (s.engine === 'starting' && !(w & Warn.LowerCollective)) items.push(['info', `Engine start · NR ${Math.round(s.tel.rotorRpm * 100)}%`]);
    const v = s.vehicle;
    if (isHeli(s.aircraft)) {
      if (s.brake && s.tel.onGround && s.aircraft.gear.type === 'wheels' && s.engine === 'running') items.push(['info', 'Wheel brake']);
    } else if (v && !s.destroyed) {
      if (v.water) items.push(v.water === 'afloat' ? ['info', 'Swimming'] : ['warning', 'Deep water · turn back']);
      if (v.fbwOff) items.push(['warning', 'FBW OFF']);
      if (v.stall) items.push(['warning blink', 'Stall']);
      if (v.gearDown === false && s.tel.radarAlt < 60 && s.tel.verticalSpeed < -2 && s.tel.airspeed < 110) items.push(['warning', 'Gear up']);
      if (v.gearDown && s.tel.airspeed > 160) items.push(['caution', 'Gear down']);
      if ((v.airbrake ?? 0) > 0.5) items.push(['info', 'Airbrake']);
      if (v.afterburner) items.push(['info', 'Afterburner']);
      if (s.brake && s.tel.onGround) items.push(['info', 'Parking brake']);
      if (s.tel.fuelFraction < 0.1) items.push(['caution', 'Low fuel']);
    }
    const key = items.map((i) => i.join(':')).join('|');
    if (key !== this.lastPills) {
      this.lastPills = key;
      this.pills.replaceChildren(...items.map(([cls, text]) => el('div', { class: `pill ${cls}` }, text)));
    }
  }

  /** Rotor, torque, collective and fuel; or a jet's throttle, G and angle of attack; or a ground vehicle's drive and turret. */
  private drawGauges(s: HudState): void {
    const c = this.gauges, W = GAUGE_W, H = GAUGE_H, t = s.tel, v = s.vehicle ?? { throttle: 0 };
    c.clearRect(0, 0, W, H);
    const top = 6, h = 78, at = (i: number) => 24 + i * 52;
    const low = t.fuelFraction < 0.12, blink = this.blink < 0.5;
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    const kind = kindOf(s.aircraft);
    if (kind === 'heli') {
      const E = TUNING.engine, nr = t.rotorRpm, max = 1.15;
      const green = nr >= E.greenMin && nr <= E.greenMax;
      gauge(c, at(0), top, h, {
        label: 'ROTOR', value: pct(nr), to: nr / max,
        color: green ? INK.ok : nr > E.greenMax ? INK.danger : s.engine === 'starting' ? INK.gold : nr > 0.05 ? INK.warn : INK.faint,
        bands: [[E.greenMin / max, E.greenMax / max, INK.ok], [E.greenMax / max, 1, INK.danger]],
      });
      // Torque is information only: there is no limit to exceed.
      gauge(c, at(1), top, h, { label: 'TORQUE', value: pct(t.torque), to: t.torque / 1.3, color: INK.text, marks: [1 / 1.3] });
      gauge(c, at(2), top, h, { label: 'COLL', value: pct(t.collective), to: t.collective, color: INK.gold });
    } else if (kind === 'jet') {
      const g = t.gLoad, aoa = ((v.aoa ?? 0) * 180) / Math.PI, gz = (x: number) => (x + 3) / 13, az = (x: number) => (x + 10) / 50;
      gauge(c, at(0), top, h, { label: 'THROTTLE', value: v.afterburner ? 'BURNER' : pct(v.throttle), to: v.throttle, color: INK.gold, marks: [0.95] });
      gauge(c, at(1), top, h, { label: 'G', value: g.toFixed(1), from: gz(0), to: gz(g), color: g > 8 ? INK.danger : g > 6 ? INK.warn : INK.text, marks: [gz(1)] });
      gauge(c, at(2), top, h, { label: 'AOA', value: `${Math.round(aoa)}°`, from: az(0), to: az(aoa), color: v.stall ? INK.danger : aoa > 20 ? INK.warn : INK.text });
    } else {
      gauge(c, at(0), top, h, { label: 'DRIVE', value: v.throttle < -0.05 ? 'REV' : pct(Math.abs(v.throttle)), from: 0.5, to: 0.5 + v.throttle / 2, color: INK.gold, marks: [0.5] });
      gauge(c, at(1), top, h, { label: 'RPM', value: pct(t.rotorRpm), to: t.rotorRpm, color: INK.text });
    }
    const fuelAt = kind === 'ground' ? 2 : 3;
    gauge(c, at(fuelAt), top, h, { label: 'FUEL KG', value: String(Math.round(t.fuel)), to: t.fuelFraction, color: low ? (blink ? INK.danger : INK.warn) : INK.text, bands: [[0, 0.12, INK.danger]] });
    if (kind === 'ground') this.drawTurret(c, at(3), top + h / 2, top + h, v);
    const state = s.destroyed ? 'DESTROYED' : s.engine === 'running' ? 'ENGINE RUNNING' : s.engine === 'starting' ? 'ENGINE START' : s.engine === 'failed' ? 'ENGINE FAILED' : 'ENGINE OFF';
    condition(c, H - 7, W, state, s.destroyed || s.engine === 'failed' ? INK.danger : s.engine === 'starting' ? INK.gold : INK.dim, t.health, blink);
  }

  /** The hull from above with the turret over it; the gun's reload as a ring closing. */
  private drawTurret(c: CanvasRenderingContext2D, cx: number, cy: number, base: number, v: NonNullable<HudState['vehicle']>): void {
    c.save();
    c.translate(cx, cy);
    c.fillStyle = INK.track;
    c.beginPath();
    c.roundRect(-9, -15, 18, 30, 3);
    c.fill();
    c.rotate(v.turretYaw ?? 0);
    c.fillStyle = INK.text;
    c.beginPath();
    c.arc(0, 0, 6, 0, Math.PI * 2);
    c.fill();
    c.fillRect(-1.2, -20, 2.4, 16);
    c.restore();
    const rl = v.reload ?? 0;
    c.lineWidth = 3;
    c.strokeStyle = INK.track;
    c.beginPath();
    c.arc(cx, cy, 24, 0, Math.PI * 2);
    c.stroke();
    c.lineWidth = 2;
    c.strokeStyle = rl > 0 ? INK.gold : INK.ok;
    c.beginPath();
    c.arc(cx, cy, 24, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - rl));
    c.stroke();
    text(c, rl > 0 ? 'LOADING' : v.shellsLeft ?? 'READY', cx, base + 13, 11, rl > 0 ? INK.gold : INK.text, 'center', 650);
    text(c, v.shell ?? 'GUN', cx, base + 27, 9, INK.dim, 'center', 700);
  }
}
