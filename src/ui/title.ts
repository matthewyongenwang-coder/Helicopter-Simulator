import { GAME_MODES, MODE_ORDER, parseMatchRoom, parseOpenRoom, type GameModeId } from '../data/modes';
import { TOUCH } from '../game/device';
import type { Settings } from '../game/settings';
import { ROOM_LIMIT, type LobbyInfo } from '../net/protocol';
import { el } from './menu';

export interface TitleHost {
  settings: Settings;
  saveSettings(): void;
  /** A multiplayer relay is configured for this build. */
  netAvailable: boolean;
  /** Into the open world, alone. */
  singleplayer(): void;
  /** Into the open world, with others let in (reloads into its room). */
  shareWorld(pvp: boolean): void;
  /** The settings page of the deploy menu. */
  openSettings(): void;
  openControls(): void;
  /** Matches and shared worlds with players in them. */
  listLobbies(): Promise<LobbyInfo[]>;
  /** Join a match or a shared world (reloads into it). */
  joinRoom(room: string): void;
  /** Open a new match of this mode on a fresh map. */
  createMatch(mode: GameModeId): void;
}

const LOBBY_POLL = 5;

/** What the PvP switch means for a shared world. */
export const PVP_RULE = {
  on: 'Everyone for themselves: players can shoot each other down.',
  off: 'Everyone is on the same side: players cannot hurt each other.',
};

/**
 * The first screen: Singleplayer, Multiplayer, Settings. Singleplayer opens a panel
 * beside the list where the world can be opened to others; Multiplayer one with the
 * matches and worlds to join, and a way to start a match.
 */
export class TitleScreen {
  isOpen = false;
  private solo = el('section', { class: 'title-panel glass', 'aria-label': 'Singleplayer', hidden: true });
  private panel = el('section', { class: 'title-panel glass', 'aria-label': 'Multiplayer', hidden: true });
  private lobbyList = el('div', { class: 'lobbies', 'aria-live': 'polite' });
  private names: HTMLInputElement[] = [];
  private lobbies: LobbyInfo[] | null = null;
  private lobbyError = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped whenever polling stops or restarts: an answer from an older poll is ignored. */
  private pollRun = 0;
  private mode: GameModeId = 'tdm';
  private spBtn: HTMLButtonElement;
  private mpBtn: HTMLButtonElement;
  private startBtn!: HTMLButtonElement;

  constructor(private root: HTMLElement, private host: TitleHost) {
    const item = (label: string, sub: string, onclick: () => void, cls = '') =>
      el('button', { class: `title-item ${cls}`, onclick }, el('span', { class: 'title-item-name' }, label), el('span', { class: 'title-item-sub' }, sub));
    this.spBtn = item('Singleplayer', 'Endless world. Fly, drive or fight enemy outposts on foot, alone or with others let in.', () => this.show(this.solo.hidden ? 'solo' : null), 'sp');
    this.mpBtn = item('Multiplayer', 'Two teams on a bounded battlefield, or someone else’s world.', () => this.show(this.panel.hidden ? 'multi' : null), 'mp');
    for (const b of [this.spBtn, this.mpBtn]) b.setAttribute('aria-expanded', 'false');
    const list = el('nav', { class: 'title-list', 'aria-label': 'Main menu' },
      this.spBtn,
      this.mpBtn,
      item('Settings', 'World, picture, sound.', () => host.openSettings()),
      item('Controls', TOUCH ? 'How to play with your thumbs.' : 'How to play, and every key.', () => host.openControls()),
    );
    const brand = el('header', { class: 'title-brand' },
      el('h1', {}, 'Combined Arms'),
      el('p', {}, 'Helicopters, jets, armour and infantry'),
    );
    this.buildSolo();
    this.buildPanel();
    root.append(el('div', { class: 'title-shade', 'aria-hidden': 'true' }), el('div', { class: 'title-col' }, brand, list), this.solo, this.panel);
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !(this.panel.hidden && this.solo.hidden)) {
        e.stopPropagation();
        const from = this.solo.hidden ? this.mpBtn : this.spBtn;
        this.show(null);
        from.focus({ preventScroll: true });
      }
    });
  }

  /** The name others see. The same setting shows in both panels. */
  private callsign(): HTMLElement {
    const h = this.host, s = h.settings;
    const name = el('input', { value: s.callsign, spellcheck: false, 'aria-label': 'Callsign', maxlength: 16 });
    name.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') name.blur();
    });
    name.addEventListener('change', () => {
      const v = name.value.trim().slice(0, 16);
      if (v) {
        s.callsign = v;
        h.saveSettings();
      }
      for (const n of this.names) n.value = s.callsign;
    });
    this.names.push(name);
    return el('div', { class: 'field stack' }, el('span', { class: 'field-name' }, 'Callsign'), el('div', { class: 'seed callsign' }, name));
  }

  /** Singleplayer: straight in, or first open the world to others. */
  private buildSolo(): void {
    const h = this.host, s = h.settings;
    /** A switch with its name and what it means now. */
    const toggle = (label: string, get: () => boolean, set: (v: boolean) => void, says: () => string) => {
      const note = el('span', { class: 'switch-note' });
      const b = el('button', { class: 'switch-row', role: 'switch', onclick: () => {
        set(!get());
        h.saveSettings();
        render();
      } }, el('span', { class: 'switch-text' }, el('span', { class: 'switch-name' }, label), note), el('span', { class: 'switch', 'aria-hidden': 'true' }));
      return { b, render: () => {
        b.setAttribute('aria-checked', String(get()));
        note.textContent = says();
      } };
    };
    const share = toggle('Let others join', () => s.shareWorld, (v) => (s.shareWorld = v), () => (s.shareWorld ? 'Your world is on the Multiplayer list for anyone to join, and you get a link to send.' : 'You have the world to yourself.'));
    const pvp = toggle('PvP', () => s.pvp, (v) => (s.pvp = v), () => (s.pvp ? PVP_RULE.on : PVP_RULE.off));
    const inner = el('div', { class: 'reveal-in' }, pvp.b, this.callsign()), more = el('div', { class: 'reveal' }, inner);
    this.startBtn = el('button', { class: 'btn primary wide', onclick: () => (s.shareWorld && h.netAvailable ? h.shareWorld(s.pvp) : h.singleplayer()) });
    const render = () => {
      const on = s.shareWorld && h.netAvailable;
      share.render();
      pvp.render();
      more.classList.toggle('on', on);
      inner.inert = !on;
      this.startBtn.textContent = on ? 'Start shared world' : 'Start';
    };
    render();
    this.solo.append(
      el('h2', {}, 'Singleplayer'),
      ...(h.netAvailable ? [share.b, more] : [el('p', { class: 'net-status' }, 'Letting others join needs a relay server. See README, "Multiplayer".')]),
      this.startBtn,
    );
  }

  private buildPanel(): void {
    const h = this.host;
    if (!h.netAvailable) {
      this.panel.append(el('h2', {}, 'Multiplayer'), el('p', { class: 'net-status' }, 'Multiplayer needs a relay server. See README, "Multiplayer".'));
      return;
    }
    const modes = el('div', { class: 'mode-grid', role: 'radiogroup', 'aria-label': 'Game mode' });
    const blurb = el('p', { class: 'mode-blurb' });
    // A radio group: one tab stop, arrow keys move the choice, focus stays on the chosen mode.
    const choose = (id: GameModeId, focus: boolean) => {
      this.mode = id;
      renderModes();
      if (focus) (modes.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus();
    };
    const renderModes = () => {
      modes.replaceChildren(...MODE_ORDER.map((id) => el('button', {
        class: 'mode', role: 'radio', 'aria-checked': String(id === this.mode), tabindex: id === this.mode ? 0 : -1,
        onclick: () => choose(id, true),
      }, GAME_MODES[id].name)));
      blurb.textContent = GAME_MODES[this.mode].blurb;
    };
    modes.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      e.stopPropagation();
      const i = MODE_ORDER.indexOf(this.mode);
      choose(MODE_ORDER[(i + step + MODE_ORDER.length) % MODE_ORDER.length], true);
    });
    renderModes();
    const code = el('input', { placeholder: 'TDM-37M2-QX9', spellcheck: false, 'aria-label': 'Code of a match or world', maxlength: 24 });
    const joinCode = () => {
      const room = code.value.trim().toUpperCase();
      if (parseMatchRoom(room) ?? parseOpenRoom(room)) h.joinRoom(room);
      else {
        code.setCustomValidity('Not the code of a match or world');
        code.reportValidity();
      }
    };
    code.addEventListener('input', () => code.setCustomValidity(''));
    code.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') joinCode();
    });
    this.panel.append(
      el('h2', {}, 'Multiplayer'),
      this.callsign(),
      el('div', { class: 'panel-title' }, 'Join a match or world'),
      this.lobbyList,
      el('div', { class: 'panel-title' }, 'New match'),
      modes,
      blurb,
      el('button', { class: 'btn primary wide', onclick: () => h.createMatch(this.mode) }, 'Create match'),
      el('div', { class: 'panel-title' }, 'Join by code'),
      el('div', { class: 'seed' }, code, el('button', { class: 'btn', onclick: joinCode }, 'Join')),
    );
  }

  /** Open one of the panels, or neither. */
  private show(which: 'solo' | 'multi' | null): void {
    this.solo.hidden = which !== 'solo';
    this.panel.hidden = which !== 'multi';
    this.spBtn.setAttribute('aria-expanded', String(which === 'solo'));
    this.mpBtn.setAttribute('aria-expanded', String(which === 'multi'));
    this.root.classList.toggle('wide', !!which);
    // On a phone the panel opens under the list, out of sight.
    if (TOUCH && which) (which === 'solo' ? this.solo : this.panel).scrollIntoView({ block: 'start' });
    if (which === 'multi') this.poll();
    else this.stopPoll();
    // Return twice is all it takes to be in the world as before.
    if (which === 'solo') this.startBtn.focus({ preventScroll: true });
  }

  private stopPoll(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pollRun++;
  }

  private poll(): void {
    this.stopPoll();
    if (!this.isOpen || this.panel.hidden || !this.host.netAvailable) return;
    const run = this.pollRun;
    this.host.listLobbies().then((l) => {
      if (run !== this.pollRun) return;
      this.lobbies = l;
      this.lobbyError = false;
    }, () => {
      if (run === this.pollRun) this.lobbyError = true;
    }).finally(() => {
      // A poll overtaken by a newer one (the panel closed and opened again) changes nothing.
      if (run !== this.pollRun) return;
      this.renderLobbies();
      if (this.isOpen && !this.panel.hidden) this.timer = setTimeout(() => this.poll(), LOBBY_POLL * 1000);
    });
  }

  private renderLobbies(): void {
    const note = (t: string) => el('p', { class: 'net-status' }, t);
    if (!this.lobbies) {
      this.lobbyList.replaceChildren(note(this.lobbyError ? 'Can’t reach the list.' : 'Looking for matches and worlds…'));
      return;
    }
    const rows = this.lobbies.flatMap((l) => {
      const m = parseMatchRoom(l.room), w = parseOpenRoom(l.room), at = m ?? w;
      if (!at) return [];
      const what = m ? GAME_MODES[m.mode].name : 'Shared world';
      const full = l.pilots >= ROOM_LIMIT;
      const btn = el('button', { class: 'btn small', 'aria-label': `Join ${l.room}`, onclick: () => this.host.joinRoom(l.room) }, full ? 'Full' : 'Join');
      btn.disabled = full;
      return [el('div', { class: 'lobby' },
        el('div', { class: 'lobby-text' },
          el('span', { class: 'lobby-room' }, what, w ? el('span', { class: `lobby-rule${w.pvp ? ' pvp' : ''}` }, w.pvp ? 'PvP' : 'Co-op') : null, el('span', { class: 'lobby-count num' }, ` · ${l.pilots}/${ROOM_LIMIT}`)),
          el('span', { class: 'lobby-names' }, `${at.seed} · ${l.names.join(', ')}`),
        ),
        btn,
      )];
    });
    this.lobbyList.replaceChildren(...(rows.length ? rows : [note('Nothing to join yet. Create a match below, or let others into your own world under Singleplayer.')]));
  }

  open(): void {
    this.isOpen = true;
    this.root.classList.add('open');
    if (!this.panel.hidden) this.poll();
    (this.root.querySelector('.title-item') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  close(): void {
    this.isOpen = false;
    this.root.classList.remove('open');
    this.stopPoll();
  }
}
