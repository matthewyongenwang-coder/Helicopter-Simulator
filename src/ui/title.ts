import { GAME_MODES, MODE_ORDER, parseMatchRoom, type GameModeId } from '../data/modes';
import type { Settings } from '../game/settings';
import { ROOM_LIMIT, type LobbyInfo } from '../net/protocol';
import { el } from './menu';

export interface TitleHost {
  settings: Settings;
  saveSettings(): void;
  /** A multiplayer relay is configured for this build. */
  netAvailable: boolean;
  /** Into the open world. */
  singleplayer(): void;
  /** The settings page of the deploy menu. */
  openSettings(): void;
  openControls(): void;
  /** Match rooms with players in them. */
  listLobbies(): Promise<LobbyInfo[]>;
  /** Join a match room (reloads into the arena). */
  joinMatch(room: string): void;
  /** Open a new match of this mode on a fresh map. */
  createMatch(mode: GameModeId): void;
}

const LOBBY_POLL = 5;

/**
 * The first screen: Singleplayer, Multiplayer, Settings. Multiplayer opens a
 * panel beside the list with the open matches and a way to start one.
 */
export class TitleScreen {
  isOpen = false;
  private panel = el('section', { class: 'title-panel glass', 'aria-label': 'Multiplayer', hidden: true });
  private lobbyList = el('div', { class: 'lobbies', 'aria-live': 'polite' });
  private lobbies: LobbyInfo[] | null = null;
  private lobbyError = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped whenever polling stops or restarts: an answer from an older poll is ignored. */
  private pollRun = 0;
  private mode: GameModeId = 'tdm';
  private mpBtn: HTMLButtonElement;

  constructor(private root: HTMLElement, private host: TitleHost) {
    const item = (label: string, sub: string, onclick: () => void, cls = '') =>
      el('button', { class: `title-item ${cls}`, onclick }, el('span', { class: 'title-item-name' }, label), el('span', { class: 'title-item-sub' }, sub));
    this.mpBtn = item('Multiplayer', 'Two teams on a bounded battlefield. Pick a mode, join a match.', () => this.toggleMultiplayer(), 'mp');
    this.mpBtn.setAttribute('aria-expanded', 'false');
    const list = el('nav', { class: 'title-list', 'aria-label': 'Main menu' },
      item('Singleplayer', 'Endless world. Fly, drive or fight enemy outposts on foot.', () => host.singleplayer(), 'sp'),
      this.mpBtn,
      item('Settings', 'World, picture, sound.', () => host.openSettings()),
      item('Controls', 'How to play, and every key.', () => host.openControls()),
    );
    const brand = el('header', { class: 'title-brand' },
      el('h1', {}, 'Combined Arms'),
      el('p', {}, 'Helicopters, jets, armour and infantry'),
    );
    this.buildPanel();
    root.append(el('div', { class: 'title-shade', 'aria-hidden': 'true' }), el('div', { class: 'title-col' }, brand, list), this.panel);
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.panel.hidden) {
        e.stopPropagation();
        this.toggleMultiplayer(false);
      }
    });
  }

  private buildPanel(): void {
    const h = this.host, s = h.settings;
    if (!h.netAvailable) {
      this.panel.append(el('h2', {}, 'Multiplayer'), el('p', { class: 'net-status' }, 'Multiplayer needs a relay server. See README, "Multiplayer".'));
      return;
    }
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
      } else name.value = s.callsign;
    });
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
    const code = el('input', { placeholder: 'TDM-37M2-QX9', spellcheck: false, 'aria-label': 'Match code', maxlength: 24 });
    const joinCode = () => {
      const room = code.value.trim().toUpperCase();
      if (parseMatchRoom(room)) h.joinMatch(room);
      else {
        code.setCustomValidity('Not a match code');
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
      el('div', { class: 'field stack' }, el('span', { class: 'field-name' }, 'Callsign'), el('div', { class: 'seed callsign' }, name)),
      el('div', { class: 'panel-title' }, 'Open matches'),
      this.lobbyList,
      el('div', { class: 'panel-title' }, 'New match'),
      modes,
      blurb,
      el('button', { class: 'btn primary wide', onclick: () => h.createMatch(this.mode) }, 'Create match'),
      el('div', { class: 'panel-title' }, 'Join by code'),
      el('div', { class: 'seed' }, code, el('button', { class: 'btn', onclick: joinCode }, 'Join')),
    );
  }

  private toggleMultiplayer(on: boolean = this.panel.hidden === true): void {
    this.panel.hidden = !on;
    this.mpBtn.setAttribute('aria-expanded', String(on));
    this.root.classList.toggle('mp', on);
    if (on) this.poll();
    else this.stopPoll();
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
      this.lobbyList.replaceChildren(note(this.lobbyError ? 'Can’t reach the match list.' : 'Looking for matches…'));
      return;
    }
    const rows = this.lobbies.flatMap((l) => {
      const m = parseMatchRoom(l.room);
      if (!m) return [];
      const full = l.pilots >= ROOM_LIMIT;
      const btn = el('button', { class: 'btn small', 'aria-label': `Join ${l.room}`, onclick: () => this.host.joinMatch(l.room) }, full ? 'Full' : 'Join');
      btn.disabled = full;
      return [el('div', { class: 'lobby' },
        el('div', { class: 'lobby-text' },
          el('span', { class: 'lobby-room' }, GAME_MODES[m.mode].name, el('span', { class: 'lobby-count num' }, ` · ${l.pilots}/${ROOM_LIMIT}`)),
          el('span', { class: 'lobby-names' }, `${m.seed} · ${l.names.join(', ')}`),
        ),
        btn,
      )];
    });
    this.lobbyList.replaceChildren(...(rows.length ? rows : [note('No matches running. Create one and share its code.')]));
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
