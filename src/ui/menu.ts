import { isAdminPassword, isNukePassword } from '../data/admin';
import { canTransform, isAdminVehicle, isFoot, isGround, isHeli, isJet, kindOf, VEHICLE_GROUPS, VEHICLE_ORDER, VEHICLES, type HeliData, type VehicleKind } from '../data/vehicles';
import { isTube, ON_FOOT } from '../data/arms';
import { OSPREY_GROUND, OSPREY_JET } from '../data/osprey';
import { bombCount, LOADOUTS, nukeLoadout } from '../data/weapons';
import { NUKE } from '../data/nuke';
import { perksOf } from '../data/perks';
import { GRAPHICS, type QualityName } from '../data/graphics';
import { WEATHER, WEATHER_ORDER } from '../data/weather';
import type { StartPoint } from '../game/game';
import { TOUCH } from '../game/device';
import type { Settings } from '../game/settings';
import { renderNuke, renderThumbnails } from '../render/thumbnails';
import { deriveAircraft } from '../sim/derive';
import { seedToString } from '../world/rng';

/** Tiny DOM builder: el('div', { class: 'x' }, child, 'text'). */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | ((e: Event) => void)> = {},
  ...children: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') n.addEventListener(k.replace(/^on/, ''), v);
    else if (k === 'class') n.className = String(v);
    else n.setAttribute(k, String(v));
  }
  for (const c of children) if (c != null) n.append(c);
  return n;
}

export interface MenuHost {
  seed: number;
  /** Singleplayer (the open world, alone), the open world with others let in, or a multiplayer match. */
  session: 'single' | 'open' | 'multi';
  /** There are squads of soldiers to carry in this session. */
  squads: boolean;
  /** What this is, for the page about it, e.g. "Team Deathmatch · TDM-37M2-QX9". */
  matchName?: string;
  /** A line on its rules. */
  rule?: string;
  /** The other players in an open world, and how each is doing. */
  players?(): { name: string; meta: string }[];
  /** Back to the title screen (leaves the match or the world shared with others). */
  mainMenu(): void;
  settings: Settings;
  /** Where this kind of vehicle can start (helipads, runways, motor pools…), the default marked. */
  starts(kind: VehicleKind): StartPoint[];
  /** Park the chosen vehicle at the chosen place so it shows behind the menu. */
  preview(vehicle: string, start: StartPoint | null): void;
  fly(vehicle: string, start: StartPoint | null): void;
  /** Close the menu and carry on with the run in progress. */
  resume(): void;
  /** Reload with a new seed; null picks a random one. */
  reseed(seed: string | null): void;
  setQuality(q: QualityName): void;
  openControls(): void;
  saveSettings(): void;
  setWeather(id: string): void;
  /** Start hour, or −1 for the default morning start. */
  setHour(hour: number): void;
  setVolume(v: number): void;
  /** Phones and tablets: steer aircraft by tilting. False when the device would not let its motion be read. */
  setTilt(on: boolean): Promise<boolean>;
  /** Copy a link that brings someone here. */
  copyInvite(): void;
  /** The callsign changed (reconnect if online, so others see it). */
  setCallsign(name: string): void;
  /** The room code of this match or world. */
  room: string;
  /** Multiplayer: the two teams, which one this player is on, and switching. */
  teams?: { counts(): [number, number]; current(): 0 | 1; pick(t: 0 | 1): void };
}


const TIMES: [string, number][] = [
  ['Morning', -1],
  ['Dawn', 6.2],
  ['Noon', 12],
  ['Afternoon', 15.5],
  ['Dusk', 18.6],
  ['Night', 22.5],
];

const fmt = (v: number, digits = 0) => v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });

// ---- Icons ---------------------------------------------------------------------------

const ICON_PATHS = {
  deploy: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="1.6"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
  hangar: '<path d="M3 5.5h18M12 5.5V9"/><path d="M5 13a4 4 0 0 1 4-4h5a5 5 0 0 1 0 10h-4a5 5 0 0 1-5-5z"/><path d="M19 14h3M9 19l-1.5 2.5M15 19l1.5 2.5"/>',
  online: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 3.9 5.6 3.9 9s-1.3 6.4-3.9 9c-2.6-2.6-3.9-5.6-3.9-9S9.4 5.6 12 3z"/>',
  settings: '<path d="M4 7h9M18 7h2M4 17h3M12 17h8"/><circle cx="15.5" cy="7" r="2.3"/><circle cx="9.5" cy="17" r="2.3"/>',
  health: '<path d="M12 3l8 3v6c0 4.6-3.4 8-8 9-4.6-1-8-4.4-8-9V6z"/><path d="M12 9v6M9 12h6"/>',
  gun: '<path d="M3 10h13l3 2-3 2H3z"/><path d="M7 14v3h3v-3M19 12h2"/>',
  missile: '<path d="M5 10.5h10l5 1.5-5 1.5H5z"/><path d="M5 10.5 3 7.5M5 13.5l-2 3M8 10.5 7 8.5M8 13.5l-1 2"/>',
  flare: '<circle cx="12" cy="12" r="2.4"/><path d="M12 3v3.5M12 17.5V21M3 12h3.5M17.5 12H21M5.6 5.6l2.5 2.5M15.9 15.9l2.5 2.5M5.6 18.4l2.5-2.5M15.9 8.1l2.5-2.5"/>',
  lock: '<rect x="5.5" y="11" width="13" height="9" rx="1.5"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>',
} as const;
type IconName = keyof typeof ICON_PATHS;

function icon(name: IconName, cls = 'ico'): HTMLSpanElement {
  const s = el('span', { class: cls, 'aria-hidden': 'true' });
  s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name]}</svg>`;
  return s;
}

// ---- Aircraft figures ----------------------------------------------------------------

const heli = (id: string) => VEHICLES[id] as HeliData;
const derivedCache = new Map<string, ReturnType<typeof deriveAircraft>>();
const derived = (id: string) => {
  let d = derivedCache.get(id);
  if (!d) derivedCache.set(id, (d = deriveAircraft(heli(id))));
  return d;
};

/** Hit points: damage taken scales with fragility, so toughness is its inverse (100 = standard). */
const health = (id: string) => Math.round(100 / (isFoot(VEHICLES[id]) ? ON_FOOT.frail : VEHICLES[id].damage.fragility));

/** The squads of soldiers a vehicle has seats for, as a fact for the details panel. */
const carries = (squads = 0): [string, string][] => (squads ? [['Carries', `${squads} squad${squads > 1 ? 's' : ''} of soldiers`]] : []);

/** Bars in the details panel, each scaled against the best aircraft in the fleet. */
type Stat = { label: string; get: (id: string) => number; show: (v: number) => string };
const STATS: Stat[] = [
  { label: 'Speed', get: (id) => heli(id).perf.topSpeedKts, show: (v) => `${fmt(v)} kt` },
  { label: 'Climb', get: (id) => derived(id).computed.maxClimb, show: (v) => `${fmt(v, 1)} m/s` },
  { label: 'Agility', get: (id) => heli(id).handling.rollRate, show: (v) => `${fmt(v)}°/s roll` },
  { label: 'Range', get: (id) => derived(id).computed.range, show: (v) => `${fmt(Math.round(v / 10) * 10)} km` },
  { label: 'Lift', get: (id) => heli(id).mass.maxTakeoff - heli(id).mass.empty, show: (v) => `${fmt(v)} kg` },
];
const jet = (id: string) => VEHICLES[id] as import('../data/vehicles').JetData;
const gnd = (id: string) => VEHICLES[id] as import('../data/vehicles').GroundData;
const JET_STATS: Stat[] = [
  { label: 'Speed', get: (id) => jet(id).perf.topSpeedKmh, show: (v) => `${fmt(v)} km/h` },
  { label: 'Thrust', get: (id) => (jet(id).engine.abKN * 1000) / ((jet(id).mass.empty + jet(id).fuel.capacity * 0.5) * 9.81), show: (v) => `${fmt(v, 2)} T/W` },
  { label: 'Agility', get: (id) => jet(id).handling.rollRate, show: (v) => `${fmt(v)}°/s roll` },
  { label: 'Fuel', get: (id) => jet(id).fuel.capacity, show: (v) => `${fmt(v)} kg` },
];
const GROUND_STATS: Stat[] = [
  { label: 'Speed', get: (id) => gnd(id).perf.topSpeedKmh, show: (v) => `${fmt(v)} km/h` },
  { label: 'Power', get: (id) => gnd(id).engine.powerKW / (gnd(id).mass.empty / 1000), show: (v) => `${fmt(v, 1)} kW/t` },
  { label: 'Armour', get: (id) => gnd(id).armor.front, show: (v) => `${fmt(v)} mm front` },
  { label: 'Turret', get: (id) => gnd(id).turret.traverse, show: (v) => `${fmt(v)}°/s` },
];
const man = (id: string) => VEHICLES[id] as import('../data/soldiers').SoldierData;
const FOOT_STATS: Stat[] = [
  { label: 'Walk', get: (id) => man(id).move.walk * 3.6, show: (v) => `${fmt(v)} km/h` },
  { label: 'Sprint', get: (id) => man(id).move.sprint * 3.6, show: (v) => `${fmt(v)} km/h` },
];
const statsOf = (kind: VehicleKind) => (kind === 'foot' ? FOOT_STATS : kind === 'jet' ? JET_STATS : kind === 'ground' ? GROUND_STATS : STATS);
const groupOf = (kind: VehicleKind) => VEHICLE_GROUPS.find((g) => g.kind === kind)!.ids;
const statMax = (kind: VehicleKind, i: number) => Math.max(...groupOf(kind).map((id) => statsOf(kind)[i].get(id)));
/** The admin vehicle is off the scale, so it does not set it. */
const HEALTH_MAX = Math.max(...VEHICLE_ORDER.filter((id) => !isAdminVehicle(id)).map(health));

/** Per kind of vehicle: where it starts and where it is resupplied, for the details and the Deploy page. */
const KIND_COPY: Record<VehicleKind, { start: string; supply: string; team: string }> = {
  heli: { start: 'Helipad, or in the air', supply: 'Green-cross supply fields and the helipad you started from. Land and hold still.', team: 'Team helipad' },
  jet: { start: 'Air base runway, or in the air', supply: 'The green arming pad at either end of any runway. Land and stop on it.', team: 'Team runway' },
  ground: { start: 'Motor pool, or the nearest road', supply: 'Motor pools and roadside fuel points. Drive onto the apron and stop.', team: 'Team motor pool' },
  foot: { start: 'Ground your side holds, a helipad or a motor pool', supply: 'Any supply point, or ground your side holds. Stand still by it.', team: 'Team base' },
};

// ---- Pages ---------------------------------------------------------------------------

type PageId = 'deploy' | 'hangar' | 'online' | 'settings';
const ALL_PAGES: { id: PageId; label: string; sub: string; icon: IconName }[] = [
  { id: 'deploy', label: 'Deploy', sub: 'Where to start and what to carry.', icon: 'deploy' },
  { id: 'hangar', label: 'Hangar', sub: TOUCH ? 'Tap a vehicle to choose it.' : 'Point at a vehicle to see its details. Click to choose it.', icon: 'hangar' },
  { id: 'online', label: 'Match', sub: 'Who is here, and the code to bring others in.', icon: 'online' },
  { id: 'settings', label: 'Settings', sub: TOUCH ? 'World, picture, sound and controls.' : 'World, picture, sound and keys.', icon: 'settings' },
];
const LEAVE = { single: 'Main menu', open: 'Leave world', multi: 'Leave match' } as const;
/** Pages for this session: alone there is no page about the others, and in an open world it is about its players. */
let PAGES = ALL_PAGES;

/** The spawn menu: a rail of pages (deploy, hangar, online, settings) and a Fly button. */
export class Menu {
  isOpen = false;
  private aircraft: string;
  private start: StartPoint | null = null;
  private starts: StartPoint[] = [];
  /** The kind of vehicle the start list was made for. */
  private startsFor: VehicleKind | null = null;
  private supplyNote = el('p', { class: 'supply-note' });
  private page: PageId = 'deploy';
  private navButtons = new Map<PageId, HTMLButtonElement>();
  private pageEls = new Map<PageId, HTMLElement>();
  private cards = el('div', { class: 'cards', role: 'listbox', 'aria-label': 'Vehicles' });
  private payloadNode: HTMLElement | null = null;
  /** Fuel and payload: nothing to set on foot. */
  private loadPanel = el('div', { class: 'panel' });
  private details = el('aside', { class: 'details', 'aria-live': 'polite', 'aria-label': 'Vehicle details' });
  /** Vehicle whose details are on show (the last one pointed at). */
  private shown: string | null = null;
  private chosen = el('button', { class: 'chosen', 'aria-label': 'Change vehicle', onclick: () => this.setPage('hangar') });
  private listPads = el('div', { class: 'rows', role: 'listbox', 'aria-label': 'Start location' });
  private summary = el('div', { class: 'summary' });
  private thumbs: Record<string, string> = {};
  private thumbsQueued = false;
  private payloadVal: (() => void) | null = null;
  private flyBtn = el('button', { class: 'btn primary wide fly', onclick: () => this.host.fly(this.aircraft, this.start) }, 'Deploy');
  private resumeBtn = el('button', { class: 'btn wide', onclick: () => this.host.resume() }, 'Resume');
  /** A run is in progress behind the menu; picking anything else replaces it. */
  private resumable = false;
  private netStatus = el('p', { class: 'net-status', 'aria-live': 'polite' });
  private inviteBtn = el('button', { class: 'btn', onclick: () => this.host.copyInvite() }, 'Copy invite link');

  constructor(private root: HTMLElement, private host: MenuHost) {
    PAGES = host.session === 'single' ? ALL_PAGES.filter((p) => p.id !== 'online') : ALL_PAGES.map((p) => (p.id === 'online' && host.session === 'open' ? { ...p, label: 'Players' } : p));
    this.aircraft = Object.hasOwn(VEHICLES, host.settings.aircraft) ? host.settings.aircraft : 'medium';

    const nav = el('div', { class: 'nav', role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': 'Menu pages' });
    for (const p of PAGES) {
      const b = el('button', { class: 'nav-item', role: 'tab', id: `tab-${p.id}`, 'aria-controls': `page-${p.id}`, onclick: () => this.setPage(p.id) },
        icon(p.icon), el('span', {}, p.label));
      this.navButtons.set(p.id, b);
      nav.append(b);
    }
    nav.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      e.stopPropagation();
      const i = PAGES.findIndex((p) => p.id === this.page);
      const next = PAGES[(i + (e.key === 'ArrowDown' ? 1 : PAGES.length - 1)) % PAGES.length].id;
      this.setPage(next);
      this.navButtons.get(next)?.focus();
    });

    const rail = el('nav', { class: 'rail', 'aria-label': 'Menu' },
      el('div', { class: 'brand' }, icon('hangar', 'brand-mark'), el('div', {}, el('div', { class: 'brand-name' }, 'Combined Arms'), el('div', { class: 'brand-sub' }, host.session === 'multi' ? 'Multiplayer' : host.session === 'open' ? 'Shared world' : 'Singleplayer'))),
      nav,
      el('div', { class: 'rail-foot' }, this.summary, el('div', { class: 'go' }, this.resumeBtn, this.flyBtn),
        el('button', { class: 'link-btn', onclick: () => host.mainMenu() }, LEAVE[host.session])),
    );

    const pages = el('main', { class: 'pages' });
    const bodies: Record<PageId, HTMLElement> = {
      deploy: this.deployPage(),
      hangar: el('div', { class: 'hangar' }, this.cards, this.details),
      online: host.session === 'single' ? el('div') : this.onlinePage(),
      settings: this.settingsPage(),
    };
    for (const p of PAGES) {
      const section = el('section', { class: `page page-${p.id}`, id: `page-${p.id}`, role: 'tabpanel', 'aria-labelledby': `tab-${p.id}` },
        el('header', { class: 'page-head' }, el('h2', {}, p.label), el('p', {}, p.sub)),
        bodies[p.id],
      );
      this.pageEls.set(p.id, section);
      pages.append(section);
    }

    root.append(el('div', { class: 'backdrop', 'aria-hidden': 'true' }), rail, pages);
    this.renderCards();
    this.renderChosen();
    this.setPage('deploy');
  }

  // ---- Pages ---------------------------------------------------------------------------

  private setPage(id: PageId): void {
    this.page = id;
    this.root.dataset.page = id;
    for (const [pid, b] of this.navButtons) {
      const on = pid === id;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    for (const [pid, s] of this.pageEls) s.hidden = pid !== id;
    if (id === 'settings') {
      // Rebuilt each time, so changes made from the title screen's Settings sheet show here too.
      this.pageEls.get('settings')?.lastElementChild?.replaceWith(this.settingsPage());
    }
    if (id === 'hangar') {
      this.shown = null;
      this.showDetails(this.aircraft);
    }
  }

  private range(label: string, get: () => number, set: (v: number) => void, show: (v: number) => string) {
    const val = el('span', { class: 'val num' }, show(get()));
    const input = el('input', { type: 'range', min: 0, max: 100, value: Math.round(get() * 100), 'aria-label': label });
    input.addEventListener('input', () => {
      set(Number(input.value) / 100);
      val.textContent = show(get());
      this.host.saveSettings();
    });
    input.addEventListener('keydown', (e) => e.stopPropagation());
    const refresh = () => (val.textContent = show(get()));
    return { node: el('label', { class: 'field' }, el('span', { class: 'field-name' }, label), input, val), refresh };
  }

  private deployPage(): HTMLElement {
    const s = this.host.settings;
    const fuel = this.range('Fuel', () => s.fuel, (v) => {
      s.fuel = Math.max(0.1, v);
      this.payloadVal?.();
    }, (v) => `${Math.round(v * 100)} %`);
    const payload = this.range('Payload', () => s.payload, (v) => (s.payload = v), (v) => `${fmt(this.payloadKg(v))} kg`);
    this.payloadVal = payload.refresh;
    this.payloadNode = payload.node;
    this.loadPanel.replaceChildren(el('div', { class: 'panel-title' }, 'Load'), fuel.node, payload.node);
    return el('div', { class: 'deploy' },
      el('div', { class: 'panel' }, el('div', { class: 'panel-title' }, 'Vehicle'), this.chosen),
      el('div', { class: 'panel grow' }, el('div', { class: 'panel-title' }, 'Start location'), this.listPads, this.supplyNote),
      this.loadPanel,
    );
  }

  private onlinePage(): HTMLElement {
    const host = this.host, s = host.settings;
    const name = el('input', { value: s.callsign, spellcheck: false, 'aria-label': 'Callsign', maxlength: 16 });
    const commit = () => {
      const v = name.value.trim().slice(0, 16);
      if (!v || v === s.callsign) {
        name.value = s.callsign;
        return;
      }
      s.callsign = v;
      host.saveSettings();
      host.setCallsign(v);
    };
    name.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') name.blur();
    });
    name.addEventListener('change', commit);
    this.setNet('Connecting…', false);
    const teams = host.teams;
    const teamPanel = teams ? el('div', { class: 'panel' }, el('div', { class: 'panel-title' }, 'Team'), this.teamRow) : null;
    const open = host.session === 'open';
    return el('div', { class: 'online' },
      teamPanel,
      el('div', { class: 'panel' },
        el('div', { class: 'panel-title' }, open ? 'World' : 'Match'),
        el('p', { class: 'match-name' }, host.matchName ?? host.room),
        host.rule ? el('p', { class: 'match-rule' }, host.rule) : null,
        this.netStatus,
        el('div', { class: 'net-row' }, this.inviteBtn, el('button', { class: 'btn', onclick: () => host.mainMenu() }, LEAVE[host.session])),
      ),
      el('div', { class: 'panel' },
        el('div', { class: 'panel-title' }, 'Your callsign'),
        el('div', { class: 'seed callsign' }, name),
      ),
      open ? el('div', { class: 'panel' }, el('div', { class: 'panel-title' }, 'Here with you'), this.playerList) : null,
    );
  }

  /** A fresh copy of the Settings page, for the title screen's own Settings sheet. */
  settingsPanel(): HTMLElement {
    return this.settingsPage();
  }

  private settingsPage(): HTMLElement {
    const host = this.host, s = host.settings;
    const select = (label: string, options: [string, string][], value: string, onChange: (v: string) => void) => {
      const sel = el('select', { 'aria-label': label });
      for (const [v, text] of options) {
        const o = el('option', { value: v }, text);
        if (v === value) o.selected = true;
        sel.append(o);
      }
      sel.addEventListener('change', () => onChange(sel.value));
      sel.addEventListener('keydown', (e) => e.stopPropagation());
      return sel;
    };
    const row = (label: string, control: Node) => el('div', { class: 'field' }, el('span', { class: 'field-name' }, label), control);

    const quality = el('div', { class: 'seg', role: 'group', 'aria-label': 'Graphics quality' });
    for (const q of Object.keys(GRAPHICS) as QualityName[]) {
      quality.append(
        el('button', {
          'aria-pressed': String(s.quality === q),
          onclick: () => {
            s.quality = q;
            host.setQuality(q);
            for (const b of quality.children) b.setAttribute('aria-pressed', String(b.textContent === GRAPHICS[q].label));
          },
        }, GRAPHICS[q].label),
      );
    }

    const seedInput = el('input', { value: seedToString(host.seed), spellcheck: false, 'aria-label': 'World seed', maxlength: 24 });
    seedInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') host.reseed(seedInput.value);
    });

    const volume = this.range('Volume', () => s.volume, (v) => {
      s.volume = v;
      host.setVolume(v);
    }, (v) => `${Math.round(v * 100)} %`);

    return el('div', { class: 'settings' },
      el('div', { class: 'panel' },
        el('div', { class: 'panel-title' }, 'World'),
        row('Weather', select('Weather', [['auto', 'Changing'], ...WEATHER_ORDER.map((id): [string, string] => [id, WEATHER[id].label])], s.weather, (v) => {
          s.weather = v;
          host.setWeather(v);
          host.saveSettings();
        })),
        row('Time of day', select('Time of day', TIMES.map(([l, h]): [string, string] => [String(h), l]), String(TIMES.some(([, h]) => h === s.hour) ? s.hour : -1), (v) => {
          s.hour = Number(v);
          host.setHour(s.hour);
          host.saveSettings();
        })),
        // Where others are, the world stays the one they are in.
        host.session !== 'single' ? null : el('div', { class: 'field stack' },
          el('span', { class: 'field-name' }, 'World seed'),
          el('div', { class: 'seed' }, seedInput, el('button', { class: 'btn', onclick: () => host.reseed(seedInput.value) }, 'Load'), el('button', { class: 'btn', onclick: () => host.reseed(null) }, 'New')),
        ),
      ),
      el('div', { class: 'panel' },
        el('div', { class: 'panel-title' }, 'Picture and sound'),
        row('Graphics', quality),
        GRAPHICS[s.quality].postfx ? row('Motion blur', select('Motion blur',
          [['on', 'On'], ['off', 'Off']], s.motionBlur ? 'on' : 'off', (v) => {
            s.motionBlur = v === 'on';
            host.saveSettings();
          })) : null,
        volume.node,
      ),
      el('div', { class: 'panel' },
        el('div', { class: 'panel-title' }, 'Controls'),
        ...(TOUCH ? this.touchSettings(row) : [row('Key bindings', el('button', { class: 'btn', onclick: () => host.openControls() }, 'Edit keys'))]),
      ),
    );
  }

  /** Phones and tablets: joystick or tilt for aircraft, and how to play. */
  private touchSettings(row: (label: string, control: HTMLElement) => HTMLElement): HTMLElement[] {
    const host = this.host, note = el('p', { class: 'net-status', role: 'status' });
    const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Fly with' });
    const show = () => {
      for (const b of seg.children) b.setAttribute('aria-pressed', String((b.textContent === 'Tilt') === host.settings.tilt));
      note.textContent = host.settings.tilt ? 'Helicopters and jets lean the way you tilt. Hold the device as you like and press Level to start from there.' : '';
    };
    // Straight from the tap: an iPhone asks for its motion sensors only then.
    const pick = (on: boolean) => void host.setTilt(on).then((ok) => {
      show();
      if (!ok) note.textContent = 'This device did not let the game read its motion, so the joystick stays. On an iPhone or iPad, close this page, open it again and allow it.';
    });
    seg.append(el('button', { onclick: () => pick(false) }, 'Joystick'), el('button', { onclick: () => pick(true) }, 'Tilt'));
    show();
    return [row('Fly with', seg), note, row('How to play', el('button', { class: 'btn', onclick: () => host.openControls() }, 'Show'))];
  }

  // ---- Multiplayer ---------------------------------------------------------------------

  private teamRow = el('div', { class: 'team-row' });
  private lastTeams = '';

  /** The team buttons: who is on each side, and which one this player is on. */
  private renderTeams(): void {
    const t = this.host.teams;
    if (!t) return;
    const [w, e] = t.counts(), cur = t.current();
    const key = `${w}|${e}|${cur}`;
    if (key === this.lastTeams) return;
    this.lastTeams = key;
    const btn = (team: 0 | 1, name: string, n: number) =>
      el('button', { class: `team-btn t${team}`, 'aria-pressed': String(cur === team), onclick: () => {
        t.pick(team);
        this.lastTeams = '';
        this.renderTeams();
      } }, el('span', { class: 'team-name' }, name), el('span', { class: 'team-count num' }, `${n} player${n === 1 ? '' : 's'}`));
    this.teamRow.replaceChildren(btn(0, 'West', w), btn(1, 'East', e));
  }

  private playerList = el('div', { class: 'player-list' });
  private lastPlayers: string | null = null;

  /** An open world: who else is in it. */
  private renderPlayers(): void {
    const list = this.host.players?.();
    if (!list) return;
    const key = JSON.stringify(list);
    if (key === this.lastPlayers) return;
    this.lastPlayers = key;
    this.playerList.replaceChildren(...(list.length
      ? list.map((p) => el('div', { class: 'player' }, el('span', { class: 'name' }, p.name), el('span', { class: 'meta num' }, p.meta)))
      : [el('p', { class: 'net-status' }, 'Nobody else yet. Send someone the link, or wait: this world is on the Multiplayer list.')]));
  }

  /** Connection line on the page about the others, and which button shows. */
  setNet(text: string, online: boolean): void {
    this.renderTeams();
    this.renderPlayers();
    if (this.netStatus.textContent !== text) this.netStatus.textContent = text;
    this.netStatus.classList.toggle('on', online);
    this.inviteBtn.style.display = online ? '' : 'none';
    this.navButtons.get('online')?.classList.toggle('live', online);
  }

  // ---- Open and close ------------------------------------------------------------------

  /** Payload in kg for a slider position: the fraction of the room left under max takeoff weight. */
  payloadKg(fraction: number): number {
    const d = VEHICLES[this.aircraft], s = this.host.settings;
    const room = d.mass.maxTakeoff - d.mass.empty - d.mass.crew - d.fuel.capacity * s.fuel;
    return Math.max(0, Math.round((room * fraction) / 10) * 10);
  }

  /** Open the menu. With `resumable`, the run in progress stays until something else is picked. */
  open(resumable = false): void {
    this.isOpen = true;
    this.loadStarts();
    this.renderSummary();
    this.setPage('deploy');
    this.root.classList.add('open');
    this.setResumable(resumable);
    if (!resumable) this.host.preview(this.aircraft, this.start);
    (resumable ? this.resumeBtn : this.flyBtn).focus({ preventScroll: true });
    this.queueThumbs();
  }

  /** Render the card pictures once, just after the menu first shows, so opening is not held up. */
  private queueThumbs(): void {
    if (this.thumbsQueued) return;
    this.thumbsQueued = true;
    setTimeout(() => {
      this.thumbs = renderThumbnails(VEHICLE_ORDER);
      for (const img of this.root.querySelectorAll<HTMLImageElement>('img[data-thumb]')) this.fillThumb(img);
    }, 60);
  }

  private thumb(id: string, cls: string): HTMLElement {
    const img = el('img', { alt: '', 'data-thumb': id, draggable: 'false' });
    const box = el('div', { class: cls }, img);
    this.fillThumb(img);
    return box;
  }

  private fillThumb(img: HTMLImageElement): void {
    const src = this.thumbs[img.dataset.thumb ?? ''];
    if (src) {
      img.src = src;
      img.parentElement?.classList.add('ready');
    }
  }

  private setResumable(r: boolean): void {
    this.resumable = r;
    this.resumeBtn.style.display = r ? '' : 'none';
    this.resumeBtn.className = r ? 'btn primary wide' : 'btn wide';
    this.flyBtn.className = r ? 'btn wide fly' : 'btn primary wide fly';
    this.flyBtn.textContent = r ? 'Redeploy' : 'Deploy';
  }

  /** Jump to a page (the title screen's Settings opens the menu here). */
  show(page: PageId): void {
    if (PAGES.some((p) => p.id === page)) this.setPage(page);
  }

  /** Show the current choice behind the menu (this ends any flight in progress). */
  private showPreview(): void {
    if (this.resumable) this.setResumable(false);
    this.host.preview(this.aircraft, this.start);
  }

  close(): void {
    this.isOpen = false;
    this.root.classList.remove('open');
  }

  // ---- Aircraft ------------------------------------------------------------------------

  /** The admin vehicle, before its password has been given. */
  private locked(id: string): boolean {
    return isAdminVehicle(id) && !this.host.settings.admin;
  }

  /** Asks for the admin password where the Choose button would be. The right one unlocks the vehicle and picks it. */
  private passwordForm(id: string): HTMLElement {
    const input = el('input', { type: 'password', id: 'admin-password', autocomplete: 'off', spellcheck: false, maxlength: 40, 'aria-describedby': 'admin-password-error' });
    const error = el('p', { role: 'alert', id: 'admin-password-error' });
    input.addEventListener('keydown', (e) => e.stopPropagation());
    input.addEventListener('input', () => (error.textContent = ''));
    return el('form', { class: 'det-lock', onsubmit: (e) => {
      e.preventDefault();
      if (!isAdminPassword(input.value)) {
        error.textContent = input.value ? 'Wrong password' : 'Type the password first';
        input.select();
        return;
      }
      this.host.settings.admin = true;
      this.renderCards();
      this.pick(id);
    } },
      el('label', { for: 'admin-password' }, 'Admin password'),
      el('div', { class: 'seed' }, input, el('button', { class: 'btn', type: 'submit' }, 'Unlock')),
      error,
    );
  }

  // ---- The nuclear bomb ----------------------------------------------------------------

  /** Is the B-52 to carry it? */
  private armed(id: string): boolean {
    const s = this.host.settings;
    return id === 'b52' && s.nuke && s.nukeLoaded;
  }

  private nukePicture = '';

  /** Load or unload it, and show the difference: the page, and the aircraft in the hangar behind it. */
  private loadNuke(on: boolean): void {
    this.host.settings.nukeLoaded = on;
    this.shown = null;
    this.showDetails('b52', true);
    if (this.aircraft === 'b52') this.showPreview();
  }

  /** The B-52's special weapon: a password first, then a picture of it and a button that puts it aboard. */
  private specialWeapon(): HTMLElement {
    const s = this.host.settings;
    if (!s.nuke) {
      const input = el('input', { type: 'password', id: 'nuke-password', autocomplete: 'off', spellcheck: false, maxlength: 40, 'aria-describedby': 'nuke-password-error' });
      const error = el('p', { role: 'alert', id: 'nuke-password-error' });
      input.addEventListener('keydown', (e) => e.stopPropagation());
      input.addEventListener('input', () => (error.textContent = ''));
      return el('section', { class: 'special', 'aria-label': 'Special weapon' },
        el('div', { class: 'special-head' }, el('div', {}, el('h4', {}, 'Special weapon'), el('p', {}, 'Locked. The admin password opens it.')), icon('lock', 'tag')),
        el('form', { class: 'det-lock', onsubmit: (e) => {
          e.preventDefault();
          if (!isNukePassword(input.value)) {
            error.textContent = input.value ? 'Wrong password' : 'Type the password first';
            input.select();
            return;
          }
          s.nuke = true;
          this.loadNuke(true);
          this.details.querySelector<HTMLElement>('.special .btn')?.focus({ preventScroll: true });
        } },
          el('label', { for: 'nuke-password' }, 'Special weapon password'),
          el('div', { class: 'seed' }, input, el('button', { class: 'btn', type: 'submit' }, 'Unlock')),
          error,
        ),
      );
    }
    this.nukePicture ||= renderNuke();
    const on = s.nukeLoaded, km = (m: number) => fmt(m / 1000, m % 1000 ? 1 : 0);
    return el('section', { class: `special${on ? ' on' : ''}`, 'aria-label': 'Special weapon' },
      ...(this.nukePicture ? [el('img', { class: 'special-pic', src: this.nukePicture, alt: 'The B53 bomb: a fat drab-green case with four fins', draggable: 'false' })] : []),
      el('div', { class: 'special-head' },
        el('div', {}, el('h4', {}, 'B53 nuclear bomb'), el('p', {}, on ? 'In the bay' : 'Takes the place of the Mk 84s and the MOP')),
        el('button', { class: on ? 'btn' : 'btn choose', 'aria-pressed': String(on), onclick: () => this.loadNuke(!on) }, on ? 'Unload' : 'Load'),
      ),
      el('dl', { class: 'facts' }, ...([
        ['Yield', `${NUKE.yieldMt} megatons`],
        ['Destroys everything to', `${km(NUKE.kill)} km`],
        ['Shock felt to', `${km(NUKE.reach)} km`],
      ] as [string, string][]).flatMap(([k, v]) => [el('dt', {}, k), el('dd', { class: 'num' }, v)])),
      el('p', { class: 'special-note' }, 'It falls by parachute for most of a minute. Turn away at once and keep going: the blast does not spare your side.'),
    );
  }

  private pick(aircraft: string): void {
    if (this.locked(aircraft)) {
      this.showDetails(aircraft);
      this.details.querySelector<HTMLInputElement>('#admin-password')?.focus();
      return;
    }
    this.aircraft = aircraft;
    this.host.settings.aircraft = aircraft;
    this.host.saveSettings();
    // Another kind of vehicle starts somewhere else: a helicopter on a pad, a jet on a runway…
    if (kindOf(VEHICLES[aircraft]) !== this.startsFor) this.loadStarts();
    for (const c of this.cards.children) c.setAttribute('aria-selected', String((c as HTMLElement).dataset.id === aircraft));
    this.renderChosen();
    this.renderSummary();
    this.setResumable(this.resumable);
    this.payloadVal?.();
    this.shown = null;
    this.showDetails(aircraft);
    this.showPreview();
  }

  private renderCards(): void {
    this.cards.replaceChildren(
      ...VEHICLE_GROUPS.flatMap((grp) => [el('div', { class: 'card-group', role: 'presentation' }, grp.label), ...grp.ids.map((id) => {
        const d = VEHICLES[id], l = LOADOUTS[id];
        const card = el('button', { class: 'card', role: 'option', 'data-id': id, 'aria-selected': String(id === this.aircraft), onclick: () => this.pick(id) },
          this.thumb(id, 'thumb'),
          el('span', { class: 'card-text' },
            el('span', { class: 'card-name' }, d.name),
            el('span', { class: 'card-role' }, d.role),
          ),
          el('span', { class: 'card-tags', 'aria-hidden': 'true' },
            ...(this.locked(id) ? [icon('lock', 'tag')] : [
              ...(l?.gun || l?.cannon ? [icon('gun', 'tag')] : []),
              ...(l?.missile ? [icon('missile', 'tag')] : []),
            ]),
          ),
        );
        card.addEventListener('pointerenter', () => {
          // Passing over a card must not take the password field away mid-word.
          if (!this.details.querySelector('.det-lock:focus-within')) this.showDetails(id);
        });
        card.addEventListener('focus', () => this.showDetails(id));
        return card;
      })]),
    );
  }

  /** The details panel to the right of the cards. */
  private showDetails(id: string, still = false): void {
    if (this.shown === id) return;
    this.shown = id;
    const d = VEHICLES[id], l = this.armed(id) ? nukeLoadout(LOADOUTS[id]) : LOADOUTS[id], kind = kindOf(d);
    const scrolled = still ? this.details.querySelector('.det-scroll')?.scrollTop ?? 0 : 0;
    const tile = (ic: IconName, label: string, value: string, sub: string, off = false) =>
      el('div', { class: `arm${off ? ' off' : ''}` }, icon(ic), el('span', { class: 'arm-label' }, label), el('span', { class: 'arm-value num' }, value), el('span', { class: 'arm-sub' }, sub));
    const hp = health(id);
    const bar = (label: string, frac: number, text: string) =>
      el('div', { class: 'bar' },
        el('span', { class: 'bar-label' }, label),
        el('span', { class: 'bar-track' }, el('span', { class: 'bar-fill', style: `--f:${Math.min(1, Math.max(0.06, frac)).toFixed(3)}` })),
        el('span', { class: 'bar-value num' }, text),
      );
    const facts: [string, string][] = isHeli(d)
      ? [
        ['Max takeoff', `${fmt(d.mass.maxTakeoff)} kg`],
        ['Engines', `${d.engine.count} × ${fmt(d.engine.powerKW / d.engine.count)} kW`],
        ['Rotor', d.rotor.pair ? `2 × ${fmt(d.rotor.pair.diameter, 1)} m, ${d.rotor.blades / 2} blades each` : `${fmt(d.rotor.diameter, 1)} m, ${d.rotor.blades} blades`],
        ['Fuel', `${fmt(d.fuel.capacity)} kg`],
        ['Gear', d.gear.type === 'skids' ? 'Skids' : 'Wheels'],
        ...(this.host.squads ? carries(d.squads) : []),
        ...(canTransform(id) ? [
          ['As a jet', `${fmt(OSPREY_JET.perf.topSpeedKmh)} km/h`],
          ['On the ground', `${fmt(OSPREY_GROUND.perf.topSpeedKmh)} km/h, ${OSPREY_GROUND.armor.front} mm front`],
        ] as [string, string][] : []),
      ]
      : isJet(d)
        ? [
          ['Empty weight', `${fmt(d.mass.empty)} kg`],
          ['Thrust', `${fmt(d.engine.dryKN)} kN${d.engine.abKN > d.engine.dryKN ? `, ${fmt(d.engine.abKN)} kN reheat` : ''}`],
          ['Wing', `${fmt(d.wing.area, 1)} m², ${fmt(d.wing.span, 1)} m span`],
          ['Limits', `${d.handling.gLimit} g, ${d.wing.aoaLimit}° alpha${d.handling.vectoring ? ', thrust vectoring' : ''}`],
        ]
        : isGround(d)
          ? [
            ['Weight', `${fmt(d.mass.empty / 1000, 1)} t`],
            ['Engine', `${fmt(d.engine.powerKW)} kW`],
            ['Armour', `${d.armor.front} / ${d.armor.side} / ${d.armor.rear} mm`],
            ['Drive', d.tracked ? 'Tracks' : 'Wheels'],
            ['Crew', `${Math.round(d.mass.crew / 90)}`],
            ...(this.host.squads ? carries(d.squads) : []),
          ]
          : isFoot(d)
            ? [
              ['Grenades', l?.grenades ? `${l.grenades[0]} frag, ${l.grenades[1]} smoke` : 'None'],
              ['Speed', `${fmt(d.move.sprint * 3.6)} km/h at a sprint`],
              ['Vehicles', 'Get in and out of any that stands still'],
            ]
            : [];
    const main = l?.cannon ? `${l.cannon.name}` : l?.gun ? l.gun.name : 'None';
    const mainSub = l?.cannon ? l.cannon.shells.map((q) => `${q.ammo} ${q.short}`).join(' · ') : l?.gun ? `${fmt(l.gun.ammo)} rounds` : 'Unarmed';
    const missileSub = l?.missile ? (l.missile.guidance === 'saclos' ? 'Wire-guided' : l.missile.guidance === 'drone' ? 'Flown by camera' : l.missile.guidance === 'air' ? 'Air targets' : 'Lock-on') : 'Unarmed';
    const selected = id === this.aircraft;
    // A bomber with no gun or missiles: its bomb load and decoys instead.
    const bomber = !!l?.bombs && l.bombs.length > 1 && !l.gun && !l.cannon && !l.missile;
    const heaviest = l?.bombs?.reduce((a, b) => (b.damage > a.damage ? b : a));
    this.details.replaceChildren(
      el('div', { class: 'det-scroll' },
        this.thumb(id, 'det-thumb'),
        el('div', { class: 'det-head' },
          el('h3', {}, d.name),
          el('span', { class: 'det-sub' }, `${d.designation} · ${d.role}`),
        ),
        el('p', { class: 'det-blurb' }, d.blurb),
        ...(id === 'b52' ? [this.specialWeapon()] : []),
        el('section', { class: 'perks', 'aria-label': 'Perks' },
          el('h4', { class: 'perks-title' }, 'Perks'),
          el('ul', { class: 'perk-list' }, ...perksOf(id).map((pk) =>
            el('li', { class: 'perk' }, el('span', { class: 'perk-name' }, pk.name), el('span', { class: 'perk-text' }, pk.text)))),
        ),
        l?.arms
          ? el('div', { class: 'arms' },
            tile('health', 'Health', `${hp}`, 'HP'),
            ...l.arms.map((a) => tile(isTube(a.look) ? 'missile' : 'gun', a.short, String(a.mag + a.spare), !isTube(a.look) ? `rounds, ${a.mag} a magazine` : a.missile ? 'locks on to aircraft' : 'against armour')),
          )
          : bomber
          ? el('div', { class: 'arms' },
            tile('health', 'Health', `${hp}`, 'HP'),
            tile('missile', 'Bombs', String(bombCount(l)), `${l.bombs!.length} types`),
            tile('missile', 'Heaviest', heaviest!.short, heaviest!.name),
            tile('flare', 'Flares', String(l.flares), `${l.salvo} per release`),
          )
          : el('div', { class: 'arms' },
            tile('health', 'Health', `${hp}`, 'HP'),
            tile('gun', l?.cannon ? 'Main gun' : 'Gun', main, mainSub, !l?.gun && !l?.cannon),
            tile('missile', 'Missiles', l?.missile ? (l.missile.infinite ? '∞' : String(l.missile.rails.length)) : 'None', missileSub, !l?.missile),
            l?.bombs ? tile('missile', 'Bombs', String(bombCount(l)), l.bombs.length > 1 ? `${l.bombs.length} types` : l.bombs[0].name) : tile('flare', 'Flares', String(l?.flares ?? 0), l?.flares ? `${l.salvo} per release` : 'None', !l?.flares),
          ),
        el('div', { class: 'bars' },
          bar('Health', hp / HEALTH_MAX, `${hp} HP`),
          ...statsOf(kind).map((s, i) => bar(s.label, s.get(id) / statMax(kind, i), s.show(s.get(id)))),
        ),
        el('dl', { class: 'facts' }, ...[...facts, ['Starts', KIND_COPY[kind].start] as [string, string]].flatMap(([k, v]) => [el('dt', {}, k), el('dd', { class: 'num' }, v)])),
      ),
      el('div', { class: 'det-foot' },
        this.locked(id)
          ? this.passwordForm(id)
          : selected
          ? el('div', { class: 'det-chosen' }, 'Selected')
          : el('button', { class: 'btn choose wide', onclick: () => this.pick(id) }, `Choose ${d.name}`),
      ),
    );
    if (still) {
      this.details.querySelector('.det-scroll')!.scrollTop = scrolled;
      return;
    }
    // Restart the cross-fade so each new aircraft visibly arrives.
    this.details.classList.remove('swap');
    void this.details.offsetWidth;
    this.details.classList.add('swap');
  }

  /** The aircraft card on the Deploy page. */
  private renderChosen(): void {
    const d = VEHICLES[this.aircraft];
    this.chosen.replaceChildren(
      this.thumb(this.aircraft, 'thumb'),
      el('span', { class: 'card-text' }, el('span', { class: 'card-name' }, d.name), el('span', { class: 'card-role' }, d.role)),
      el('span', { class: 'chosen-change' }, 'Change'),
    );
  }

  private renderSummary(): void {
    const d = VEHICLES[this.aircraft];
    // Payload is a helicopter thing (cargo and passengers).
    if (this.payloadNode) this.payloadNode.style.display = isHeli(d) ? '' : 'none';
    this.loadPanel.style.display = isFoot(d) ? 'none' : '';
    this.summary.replaceChildren(
      el('span', { class: 'summary-label' }, 'Ready'),
      el('span', { class: 'summary-name' }, d.name),
      el('span', { class: 'summary-pad' }, this.host.session === 'multi'
        // A match starts every vehicle at the team's base.
        ? isFoot(d) ? this.start?.name ?? KIND_COPY.foot.team : KIND_COPY[kindOf(d)].team
        : this.start?.name ?? 'No start found'),
    );
  }

  /** The start list for the chosen vehicle's kind, keeping the choice if it is still offered. */
  private loadStarts(): void {
    const kind = kindOf(VEHICLES[this.aircraft]);
    const keep = this.startsFor === kind ? this.start : null;
    this.startsFor = kind;
    this.starts = this.host.starts(kind).slice(0, 15);
    this.start = (keep && this.starts.find((s) => (keep.by ? s.by === keep.by : s.name === keep.name && s.x === keep.x && s.z === keep.z))) ?? this.starts.find((s) => s.preferred) ?? this.starts[0] ?? null;
    this.supplyNote.textContent = `Resupply: ${KIND_COPY[kind].supply}`;
    this.renderPads();
  }

  /** The start list again, after the team (and so the base) or the players to start beside changed. */
  refreshPads(): void {
    if (!this.isOpen) return;
    // Keyboard focus on the list stays on the list: on the same start if it is still offered,
    // otherwise on the new default.
    const active = document.activeElement;
    const hadFocus = !!active && this.listPads.contains(active);
    const focusedName = hadFocus ? active.querySelector('.name')?.textContent ?? null : null;
    if (this.host.session === 'multi') this.startsFor = null;
    this.loadStarts();
    this.renderSummary();
    this.lastTeams = '';
    this.renderTeams();
    if (hadFocus) {
      const rows = [...this.listPads.querySelectorAll<HTMLElement>('.row')];
      const same = rows.find((r) => r.querySelector('.name')?.textContent === focusedName);
      (same ?? rows.find((r) => r.getAttribute('aria-selected') === 'true') ?? rows[0])?.focus({ preventScroll: true });
    }
  }

  private renderPads(): void {
    this.listPads.replaceChildren(...this.starts.map((p) =>
      el('button', {
        class: 'row', role: 'option', 'aria-selected': String(p === this.start),
        onclick: () => {
          this.start = p;
          this.renderPads();
          this.renderSummary();
          this.showPreview();
        },
      }, el('span', { class: 'name' }, p.name), el('span', { class: 'meta num' }, p.meta)),
    ));
  }
}
