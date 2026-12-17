import { FlagState, TEAM_COLORS, TEAM_NAMES, type Match, type Team } from '../game/match';
import type { Zone } from '../world/arena';
import { el } from './menu';

export interface MatchHudFrame {
  match: Match;
  team: Team;
  /** Seconds spent outside the battlefield, and how long is allowed. */
  outside: number;
  outLimit: number;
  /** World point → screen pixels. */
  project: (x: number, y: number, z: number) => { x: number; y: number; front: boolean };
  ground: (x: number, z: number) => number;
  carrierAt: (id: number) => { x: number; y: number; z: number } | null;
  myId: number;
}

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * The match on screen: the two teams' scores and the clock at the top, the
 * objectives under it (zones, flags), markers over them in the world, a warning
 * when you stray outside the battlefield, and the result at the end of a round.
 */
export class MatchHud {
  private root = el('div', { class: 'match-hud', role: 'status' });
  private score = [el('b', { class: 'num' }), el('b', { class: 'num' })];
  private clock = el('div', { class: 'mh-clock num' });
  private mode = el('div', { class: 'mh-mode' });
  private objectives = el('div', { class: 'mh-obj' });
  private markers: HTMLElement[] = [];
  private warn = el('div', { class: 'mh-warn', 'aria-live': 'assertive' });
  private end = el('div', { class: 'mh-end glass', role: 'alert' });
  private lastObj = '';

  constructor(private parent: HTMLElement) {
    const side = (t: Team) => el('div', { class: `mh-side t${t}` }, el('span', {}, TEAM_NAMES[t]), this.score[t]);
    this.root.append(
      el('div', { class: 'mh-bar glass' }, side(0), el('div', { class: 'mh-mid' }, this.mode, this.clock), side(1)),
      this.objectives,
    );
    this.warn.style.display = 'none';
    this.end.style.display = 'none';
    parent.append(this.root, this.warn, this.end);
  }

  set visible(v: boolean) {
    this.root.style.display = v ? '' : 'none';
    if (!v) {
      this.warn.style.display = 'none';
      this.end.style.display = 'none';
      for (const m of this.markers) m.style.display = 'none';
    }
  }

  update(f: MatchHudFrame): void {
    const m = f.match, s = m.state;
    const limit = m.def.scoreLimit;
    for (const t of [0, 1] as Team[]) {
      this.score[t].textContent = `${Math.floor(s.scores[t])}`;
      this.score[t].parentElement!.classList.toggle('mine', t === f.team);
    }
    this.mode.textContent = `${m.def.name} · to ${limit}`;
    this.clock.textContent = s.ended ? 'Round over' : fmtTime(s.timeLeft);

    // Objectives: zone chips or flag states.
    const zones = m.zoneList();
    const obj = m.mode === 'ctf'
      ? s.flags.map((fl, t) => `${t}:${fl.state}:${fl.carrier === f.myId ? 1 : 0}`).join('|')
      : zones.map((_, i) => `${s.owners[i]}:${Math.round(s.zones[i] * 20)}`).join('|');
    if (obj !== this.lastObj) {
      this.lastObj = obj;
      if (m.mode === 'ctf') {
        this.objectives.replaceChildren(...s.flags.map((fl, t) => el('span', { class: `mh-chip t${t}` },
          `${TEAM_NAMES[t]} flag · ${fl.state === FlagState.Home ? 'at base' : fl.state === FlagState.Dropped ? 'dropped' : fl.carrier === f.myId ? 'YOU HAVE IT' : 'taken'}`)));
      } else {
        this.objectives.replaceChildren(...zones.map((z, i) => {
          const own = s.owners[i], p = s.zones[i];
          const chip = el('span', { class: `mh-chip zone ${own >= 0 ? `t${own}` : ''}` }, z.id.length === 1 ? z.id : 'Hill');
          chip.style.setProperty('--p', `${Math.round(Math.abs(p) * 100)}%`);
          chip.style.setProperty('--c', p < 0 ? TEAM_COLORS[0] : TEAM_COLORS[1]);
          return chip;
        }));
      }
    }

    // Markers over the objectives in the world.
    const points: { x: number; y: number; z: number; label: string; color: string }[] = [];
    zones.forEach((z: Zone, i) => points.push({ x: z.x, y: f.ground(z.x, z.z) + 14, z: z.z, label: z.id.length === 1 ? z.id : 'Hill', color: s.owners[i] >= 0 ? TEAM_COLORS[s.owners[i]] : '#e8e4da' }));
    if (m.mode === 'ctf') {
      s.flags.forEach((fl, t) => {
        const c = fl.state === FlagState.Carried ? f.carrierAt(fl.carrier) : null;
        const x = c?.x ?? fl.x, z = c?.z ?? fl.z, y = (c?.y ?? f.ground(fl.x, fl.z)) + 14;
        points.push({ x, y, z, label: t === f.team ? 'Our flag' : 'Enemy flag', color: TEAM_COLORS[t] });
      });
    }
    while (this.markers.length < points.length) {
      const mk = el('div', { class: 'mh-marker', 'aria-hidden': 'true' });
      // Not inside the score bar: its centring transform would make it the markers' frame
      // (fixed positions measured from its corner), so they sat off their objectives and
      // shifted whenever its width changed.
      this.parent.append(mk);
      this.markers.push(mk);
    }
    this.markers.forEach((mk, i) => {
      const p = points[i];
      if (!p) {
        mk.style.display = 'none';
        return;
      }
      const sp = f.project(p.x, p.y, p.z);
      if (!sp.front) {
        mk.style.display = 'none';
        return;
      }
      mk.style.display = '';
      mk.style.transform = `translate(${sp.x}px, ${sp.y}px) translate(-50%, -50%)`;
      mk.style.setProperty('--c', p.color);
      if (mk.textContent !== p.label) mk.textContent = p.label;
    });

    // Leaving the battlefield.
    if (f.outside > 0 && !s.ended) {
      this.warn.style.display = '';
      this.warn.textContent = `Return to the battlefield · ${Math.max(0, Math.ceil(f.outLimit - f.outside))}`;
    } else this.warn.style.display = 'none';

    // The result.
    if (s.ended) {
      this.end.style.display = '';
      const text = s.winner < 0 ? 'Draw' : s.winner === f.team ? 'Victory' : 'Defeat';
      const sub = s.winner < 0 ? 'Level on points.' : `${TEAM_NAMES[s.winner as Team]} team wins ${Math.floor(s.scores[s.winner as Team])} – ${Math.floor(s.scores[1 - (s.winner as number)])}.`;
      this.end.replaceChildren(el('h2', {}, text), el('p', {}, sub), el('p', { class: 'mh-next num' }, `Next round in ${Math.ceil(s.restartIn)} s`));
      this.end.classList.toggle('win', s.winner === f.team);
    } else this.end.style.display = 'none';
  }
}
