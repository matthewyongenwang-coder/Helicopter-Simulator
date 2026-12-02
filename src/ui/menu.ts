import { AIRCRAFT, AIRCRAFT_ORDER } from '../data/aircraft';
import { LOADOUTS } from '../data/weapons';
import { GRAPHICS, type QualityName } from '../data/graphics';
import { WEATHER, WEATHER_ORDER } from '../data/weather';
import type { Settings } from '../game/settings';
import { ROOM_LIMIT, type LobbyInfo } from '../net/protocol';
import { renderThumbnails } from '../render/thumbnails';
import { deriveAircraft } from '../sim/derive';
import { seedToString } from '../world/rng';
import type { Helipad } from '../world/structures';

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
  settings: Settings;
  /** Helipads near the start area, nearest first. */
  helipads(): Helipad[];
  /** Park the chosen aircraft at the chosen place so it shows behind the menu. */
  preview(aircraft: string, pad: Helipad | null): void;
  fly(aircraft: string, pad: Helipad | null): void;
  /** Close the menu and carry on with the flight in progress. */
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
  /** A multiplayer relay is configured for this build. */
  netAvailable: boolean;
  /** Join the room for this world seed, or leave it. */
  goOnline(): void;
  goOffline(): void;
  /** Copy a link that opens this world, online. */
  copyInvite(): void;
  /** The callsign changed (reconnect if online, so others see it). */
  setCallsign(name: string): void;
  /** This world's room code (its seed). */
  room: string;
  /** Rooms with pilots in them, from the relay. */
  listLobbies(): Promise<LobbyInfo[]>;
  /** Fly in another pilot's room (reloads on its seed, online). */
  joinRoom(room: string): void;
}

/** Seconds between lobby list refreshes while the menu is open. */
const LOBBY_POLL = 5;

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
} as const;
type IconName = keyof typeof ICON_PATHS;

function icon(name: IconName, cls = 'ico'): HTMLSpanElement {
  const s = el('span', { class: cls, 'aria-hidden': 'true' });
  s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name]}</svg>`;
  return s;
}

// ---- Aircraft figures ----------------------------------------------------------------

const derivedCache = new Map<string, ReturnType<typeof deriveAircraft>>();
const derived = (id: string) => {
  let d = derivedCache.get(id);
  if (!d) derivedCache.set(id, (d = deriveAircraft(AIRCRAFT[id])));
  return d;
};

/** Hit points: damage taken scales with fragility, so toughness is its inverse (100 = standard). */
const health = (id: string) => Math.round(100 / AIRCRAFT[id].damage.fragility);

/** Bars in the details panel, each scaled against the best aircraft in the fleet. */
const STATS: { label: string; get: (id: string) => number; show: (v: number) => string }[] = [
  { label: 'Speed', get: (id) => AIRCRAFT[id].perf.topSpeedKts, show: (v) => `${fmt(v)} kt` },
  { label: 'Climb', get: (id) => derived(id).computed.maxClimb, show: (v) => `${fmt(v, 1)} m/s` },
  { label: 'Agility', get: (id) => AIRCRAFT[id].handling.rollRate, show: (v) => `${fmt(v)}°/s roll` },
  { label: 'Range', get: (id) => derived(id).computed.range, show: (v) => `${fmt(Math.round(v / 10) * 10)} km` },
  { label: 'Lift', get: (id) => AIRCRAFT[id].mass.maxTakeoff - AIRCRAFT[id].mass.empty, show: (v) => `${fmt(v)} kg` },
];
const statMax = (i: number) => Math.max(...AIRCRAFT_ORDER.map((id) => STATS[i].get(id)));
const HEALTH_MAX = Math.max(...AIRCRAFT_ORDER.map(health));

// ---- Pages ---------------------------------------------------------------------------

type PageId = 'deploy' | 'hangar' | 'online' | 'settings';
const PAGES: { id: PageId; label: string; sub: string; icon: IconName }[] = [
  { id: 'deploy', label: 'Deploy', sub: 'Where to start and what to carry.', icon: 'deploy' },
  { id: 'hangar', label: 'Hangar', sub: 'Point at an aircraft to see its details. Click to choose it.', icon: 'hangar' },
  { id: 'online', label: 'Online', sub: 'Fly the same world with other pilots.', icon: 'online' },
  { id: 'settings', label: 'Settings', sub: 'World, picture, sound and keys.', icon: 'settings' },
];

/** The spawn menu: a rail of pages (deploy, hangar, online, settings) and a Fly button. */
export class Menu {
  isOpen = false;
  private aircraft: string;
  private pad: Helipad | null = null;
  private pads: Helipad[] = [];
  private page: PageId = 'deploy';
  private navButtons = new Map<PageId, HTMLButtonElement>();
  private pageEls = new Map<PageId, HTMLElement>();
  private cards = el('div', { class: 'cards', role: 'listbox', 'aria-label': 'Aircraft' });
  private details = el('aside', { class: 'details', 'aria-live': 'polite', 'aria-label': 'Aircraft details' });
  /** Aircraft whose details are on show (the last one pointed at). */
  private shown: string | null = null;
  private chosen = el('button', { class: 'chosen', 'aria-label': 'Change aircraft', onclick: () => this.setPage('hangar') });
  private listPads = el('div', { class: 'rows', role: 'listbox', 'aria-label': 'Start location' });
  private summary = el('div', { class: 'summary' });
  private thumbs: Record<string, string> = {};
  private thumbsQueued = false;
  private payloadVal: (() => void) | null = null;
  private flyBtn = el('button', { class: 'btn primary wide fly', onclick: () => this.host.fly(this.aircraft, this.pad) }, 'Fly');
  private resumeBtn = el('button', { class: 'btn wide', onclick: () => this.host.resume() }, 'Resume flight');
  /** A flight is in progress behind the menu; picking anything else replaces it. */
  private resumable = false;
  private netStatus = el('p', { class: 'net-status', 'aria-live': 'polite' });
  private netBtn = el('button', { class: 'btn primary', onclick: () => (this.netOnline ? this.host.goOffline() : this.host.goOnline()) }, 'Play online');
  private inviteBtn = el('button', { class: 'btn', onclick: () => this.host.copyInvite() }, 'Copy invite link');
  private netOnline = false;
  private lobbyList = el('div', { class: 'lobbies', 'aria-label': 'Open lobbies', 'aria-live': 'polite' });
  private lobbies: LobbyInfo[] | null = null;
  private lobbyError = false;
  private lobbyTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private root: HTMLElement, private host: MenuHost) {
    this.aircraft = Object.hasOwn(AIRCRAFT, host.settings.aircraft) ? host.settings.aircraft : 'medium';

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
      el('div', { class: 'brand' }, icon('hangar', 'brand-mark'), el('div', {}, el('div', { class: 'brand-name' }, 'Helicopter'), el('div', { class: 'brand-sub' }, 'Simulator'))),
      nav,
      el('div', { class: 'rail-foot' }, this.summary, el('div', { class: 'go' }, this.resumeBtn, this.flyBtn)),
    );

    const pages = el('main', { class: 'pages' });
    const bodies: Record<PageId, HTMLElement> = {
      deploy: this.deployPage(),
      hangar: el('div', { class: 'hangar' }, this.cards, this.details),
      online: this.onlinePage(),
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
    return el('div', { class: 'deploy' },
      el('div', { class: 'panel' }, el('div', { class: 'panel-title' }, 'Aircraft'), this.chosen),
      el('div', { class: 'panel grow' }, el('div', { class: 'panel-title' }, 'Start location'), this.listPads),
      el('div', { class: 'panel' }, el('div', { class: 'panel-title' }, 'Load'), fuel.node, payload.node),
    );
  }

  private onlinePage(): HTMLElement {
    const host = this.host, s = host.settings;
    if (!host.netAvailable) {
      return el('div', { class: 'online' }, el('div', { class: 'panel' }, el('p', { class: 'net-status' }, 'Multiplayer needs a relay server. See README, "Multiplayer".')));
    }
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
    this.setNet('Pilots on the same world seed fly together.', false);
    this.renderLobbies();
    return el('div', { class: 'online' },
      el('div', { class: 'panel' },
        el('div', { class: 'panel-title' }, 'Your callsign'),
        el('div', { class: 'seed callsign' }, name),
        this.netStatus,
        el('div', { class: 'net-row' }, this.netBtn, this.inviteBtn),
      ),
      el('div', { class: 'panel grow' }, el('div', { class: 'panel-title' }, 'Open lobbies'), this.lobbyList),
    );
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
        el('div', { class: 'field stack' },
          el('span', { class: 'field-name' }, 'World seed'),
          el('div', { class: 'seed' }, seedInput, el('button', { class: 'btn', onclick: () => host.reseed(seedInput.value) }, 'Load'), el('button', { class: 'btn', onclick: () => host.reseed(null) }, 'New')),
        ),
      ),
      el('div', { class: 'panel' },
        el('div', { class: 'panel-title' }, 'Picture and sound'),
        row('Graphics', quality),
        volume.node,
      ),
      el('div', { class: 'panel' },
        el('div', { class: 'panel-title' }, 'Controls'),
        row('Key bindings', el('button', { class: 'btn', onclick: () => host.openControls() }, 'Edit keys')),
      ),
    );
  }

  // ---- Multiplayer ---------------------------------------------------------------------

  /** Connection line on the Online page, and which button shows. */
  setNet(text: string, online: boolean): void {
    const wasOnline = this.netOnline;
    if (this.netStatus.textContent !== text) this.netStatus.textContent = text;
    this.netStatus.classList.toggle('on', online);
    this.netOnline = online;
    this.netBtn.textContent = online ? 'Go offline' : 'Play online';
    this.netBtn.className = online ? 'btn' : 'btn primary';
    this.inviteBtn.style.display = online ? '' : 'none';
    this.navButtons.get('online')?.classList.toggle('live', online);
    if (online !== wasOnline) this.renderLobbies();
  }

  /** Fetch the lobby list now, then every few seconds while the menu stays open. */
  private pollLobbies(): void {
    if (this.lobbyTimer) clearTimeout(this.lobbyTimer);
    this.lobbyTimer = null;
    if (!this.isOpen || !this.host.netAvailable) return;
    this.host.listLobbies().then(
      (list) => {
        this.lobbies = list;
        this.lobbyError = false;
      },
      () => (this.lobbyError = true),
    ).finally(() => {
      if (!this.isOpen) return;
      this.renderLobbies();
      this.lobbyTimer = setTimeout(() => this.pollLobbies(), LOBBY_POLL * 1000);
    });
  }

  private renderLobbies(): void {
    if (!this.host.netAvailable) return;
    const here = this.host.room;
    const note = (text: string) => el('p', { class: 'net-status' }, text);
    if (!this.lobbies) {
      this.lobbyList.replaceChildren(note(this.lobbyError ? 'Can’t reach the lobby list.' : 'Looking for pilots…'));
      return;
    }
    // While offline this world's own room is listed like any other; online, it is the one you are in.
    const rows = this.lobbies.map((l) => {
      const mine = l.room === here && this.netOnline;
      const full = l.pilots >= ROOM_LIMIT && !mine;
      const btn = mine
        ? el('span', { class: 'lobby-here' }, 'You’re here')
        : el('button', {
          class: 'btn small',
          'aria-label': `Join room ${l.room}`,
          onclick: () => (l.room === here ? this.host.goOnline() : this.host.joinRoom(l.room)),
        }, full ? 'Full' : 'Join');
      if (full) (btn as HTMLButtonElement).disabled = true;
      return el('div', { class: `lobby${mine ? ' mine' : ''}` },
        el('div', { class: 'lobby-text' },
          el('span', { class: 'lobby-room num' }, l.room, el('span', { class: 'lobby-count' }, ` · ${l.pilots}/${ROOM_LIMIT}`)),
          el('span', { class: 'lobby-names' }, l.names.join(', ')),
        ),
        btn,
      );
    });
    this.lobbyList.replaceChildren(...(rows.length ? rows : [note('No one is flying online right now. Press Play online to open this world to others.')]));
    if (this.lobbyError) this.lobbyList.append(note('Can’t reach the lobby list; showing the last one.'));
  }

  // ---- Open and close ------------------------------------------------------------------

  /** Payload in kg for a slider position: the fraction of the room left under max takeoff weight. */
  payloadKg(fraction: number): number {
    const d = AIRCRAFT[this.aircraft], s = this.host.settings;
    const room = d.mass.maxTakeoff - d.mass.empty - d.mass.crew - d.fuel.capacity * s.fuel;
    return Math.max(0, Math.round((room * fraction) / 10) * 10);
  }

  /** Open the menu. With `resumable`, the flight in progress stays until something else is picked. */
  open(resumable = false): void {
    this.isOpen = true;
    this.pads = this.host.helipads().slice(0, 14);
    if (!this.pad || !this.pads.includes(this.pad)) this.pad = this.pads.find((p) => p.kind === 'ground' && p.rank === 3) ?? this.pads[0] ?? null;
    this.renderPads();
    this.renderSummary();
    this.setPage('deploy');
    this.root.classList.add('open');
    this.pollLobbies();
    this.setResumable(resumable);
    if (!resumable) this.host.preview(this.aircraft, this.pad);
    (resumable ? this.resumeBtn : this.flyBtn).focus({ preventScroll: true });
    this.queueThumbs();
  }

  /** Render the card pictures once, just after the menu first shows, so opening is not held up. */
  private queueThumbs(): void {
    if (this.thumbsQueued) return;
    this.thumbsQueued = true;
    setTimeout(() => {
      this.thumbs = renderThumbnails(AIRCRAFT_ORDER);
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
    this.flyBtn.textContent = r ? 'New flight' : 'Fly';
  }

  /** Show the current choice behind the menu (this ends any flight in progress). */
  private showPreview(): void {
    if (this.resumable) this.setResumable(false);
    this.host.preview(this.aircraft, this.pad);
  }

  close(): void {
    this.isOpen = false;
    this.root.classList.remove('open');
    if (this.lobbyTimer) clearTimeout(this.lobbyTimer);
    this.lobbyTimer = null;
  }

  // ---- Aircraft ------------------------------------------------------------------------

  private pick(aircraft: string): void {
    this.aircraft = aircraft;
    this.host.settings.aircraft = aircraft;
    this.host.saveSettings();
    for (const c of this.cards.children) c.setAttribute('aria-selected', String((c as HTMLElement).dataset.id === aircraft));
    this.renderChosen();
    this.renderSummary();
    this.payloadVal?.();
    this.shown = null;
    this.showDetails(aircraft);
    this.showPreview();
  }

  private renderCards(): void {
    this.cards.replaceChildren(
      ...AIRCRAFT_ORDER.map((id) => {
        const d = AIRCRAFT[id], l = LOADOUTS[id];
        const card = el('button', { class: 'card', role: 'option', 'data-id': id, 'aria-selected': String(id === this.aircraft), onclick: () => this.pick(id) },
          this.thumb(id, 'thumb'),
          el('span', { class: 'card-text' },
            el('span', { class: 'card-name' }, d.name),
            el('span', { class: 'card-role' }, d.role),
          ),
          el('span', { class: 'card-tags', 'aria-hidden': 'true' },
            ...(l?.gun ? [icon('gun', 'tag')] : []),
            ...(l?.missile ? [icon('missile', 'tag')] : []),
          ),
        );
        card.addEventListener('pointerenter', () => this.showDetails(id));
        card.addEventListener('focus', () => this.showDetails(id));
        return card;
      }),
    );
  }

  /** The details panel to the right of the cards. */
  private showDetails(id: string): void {
    if (this.shown === id) return;
    this.shown = id;
    const d = AIRCRAFT[id], l = LOADOUTS[id];
    const tile = (ic: IconName, label: string, value: string, sub: string, off = false) =>
      el('div', { class: `arm${off ? ' off' : ''}` }, icon(ic), el('span', { class: 'arm-label' }, label), el('span', { class: 'arm-value num' }, value), el('span', { class: 'arm-sub' }, sub));
    const hp = health(id);
    const bar = (label: string, frac: number, text: string) =>
      el('div', { class: 'bar' },
        el('span', { class: 'bar-label' }, label),
        el('span', { class: 'bar-track' }, el('span', { class: 'bar-fill', style: `--f:${Math.max(0.06, frac).toFixed(3)}` })),
        el('span', { class: 'bar-value num' }, text),
      );
    const facts: [string, string][] = [
      ['Max takeoff', `${fmt(d.mass.maxTakeoff)} kg`],
      ['Engines', `${d.engine.count} × ${fmt(d.engine.powerKW / d.engine.count)} kW`],
      ['Rotor', `${fmt(d.rotor.diameter, 1)} m, ${d.rotor.blades} blades`],
      ['Fuel', `${fmt(d.fuel.capacity)} kg`],
      ['Gear', d.gear.type === 'skids' ? 'Skids' : 'Wheels'],
    ];
    const selected = id === this.aircraft;
    this.details.replaceChildren(
      el('div', { class: 'det-scroll' },
        this.thumb(id, 'det-thumb'),
        el('div', { class: 'det-head' },
          el('h3', {}, d.name),
          el('span', { class: 'det-sub' }, `${d.designation} · ${d.role}`),
        ),
        el('p', { class: 'det-blurb' }, d.blurb),
        el('div', { class: 'arms' },
          tile('health', 'Health', `${hp}`, 'HP'),
          tile('gun', 'Gun', l?.gun ? l.gun.name : 'None', l?.gun ? `${fmt(l.gun.ammo)} rounds` : 'Unarmed', !l?.gun),
          tile('missile', 'Missiles', l?.missile ? String(l.missile.rails.length) : 'None', l?.missile ? 'Lock-on' : 'Unarmed', !l?.missile),
          tile('flare', 'Flares', String(l?.flares ?? 0), `${l?.salvo ?? 0} per release`),
        ),
        el('div', { class: 'bars' },
          bar('Health', hp / HEALTH_MAX, `${hp} HP`),
          ...STATS.map((s, i) => bar(s.label, s.get(id) / statMax(i), s.show(s.get(id)))),
        ),
        el('dl', { class: 'facts' }, ...facts.flatMap(([k, v]) => [el('dt', {}, k), el('dd', { class: 'num' }, v)])),
      ),
      el('div', { class: 'det-foot' },
        selected
          ? el('div', { class: 'det-chosen' }, 'Selected')
          : el('button', { class: 'btn choose wide', onclick: () => this.pick(id) }, `Choose ${d.name}`),
      ),
    );
    // Restart the cross-fade so each new aircraft visibly arrives.
    this.details.classList.remove('swap');
    void this.details.offsetWidth;
    this.details.classList.add('swap');
  }

  /** The aircraft card on the Deploy page. */
  private renderChosen(): void {
    const d = AIRCRAFT[this.aircraft];
    this.chosen.replaceChildren(
      this.thumb(this.aircraft, 'thumb'),
      el('span', { class: 'card-text' }, el('span', { class: 'card-name' }, d.name), el('span', { class: 'card-role' }, d.role)),
      el('span', { class: 'chosen-change' }, 'Change'),
    );
  }

  private renderSummary(): void {
    const d = AIRCRAFT[this.aircraft];
    this.summary.replaceChildren(
      el('span', { class: 'summary-label' }, 'Ready'),
      el('span', { class: 'summary-name' }, d.name),
      el('span', { class: 'summary-pad' }, this.pad ? this.pad.name : 'Free flight'),
    );
  }

  private renderPads(): void {
    const row = (pad: Helipad | null, name: string, meta: string) =>
      el('button', {
        class: 'row', role: 'option', 'aria-selected': String(pad === this.pad),
        onclick: () => {
          this.pad = pad;
          this.renderPads();
          this.renderSummary();
          this.showPreview();
        },
      }, el('span', { class: 'name' }, name), el('span', { class: 'meta num' }, meta));
    const first = this.pads[0];
    this.listPads.replaceChildren(
      ...this.pads.map((p) => {
        const km = first ? Math.hypot(p.x - first.x, p.z - first.z) / 1000 : 0;
        return row(p, p.name, p.kind === 'roof' ? `Roof · ${fmt(km, 1)} km` : `${fmt(km, 1)} km`);
      }),
      row(null, 'Free flight', 'Airborne, 300 m'),
    );
  }
}
