import type { VehicleKind } from '../data/vehicles';
import { chasesPlayer, compoundHealth, type Combat, type CombatEvent, type CompoundState } from '../game/combat';
import type { SupplyEvent, SupplyStatus } from '../game/resupply';
import type { Refusal, TransportEvent, TransportStatus } from '../game/transport';
import type { RescueCall } from '../game/rescue';
import { HOLD, ROPE, SQUAD, TRANSPORT } from '../data/squads';
import { el } from './menu';

/** Screen position of a world point: pixels, and whether it is in front of the camera. */
export type Projector = (x: number, y: number, z: number) => { x: number; y: number; front: boolean };

export interface CombatHudFrame {
  combat: Combat;
  events: CombatEvent[];
  project: Projector;
  /** Reticle position as normalised device x and y. */
  aimNdcX: number;
  aimNdcY: number;
  /** Camera forward on the ground plane (unit x, z), for threat bearings. */
  camFx: number;
  camFz: number;
  /** Aircraft position, for ranges. */
  x: number;
  y: number;
  z: number;
  flash: number;
  alive: boolean;
  keys: Record<string, string>;
  supply: SupplyStatus;
  supplyEvents: SupplyEvent[];
  /** Squads aboard and what the crew could do here, and what happened to them this frame. */
  troops: TransportStatus;
  troopEvents: TransportEvent[];
  /** Enemy squads in view, nearest first. */
  foes: readonly { q: { x: number; y: number; z: number }; dist: number }[];
  /** A squad waiting to be fetched, or on its way home aboard. */
  rescue: RescueCall | null;
  /** The compound close by that a squad is taking, and how many are held. */
  taking: CompoundState | null;
  held: number;
  /** The kind of vehicle, for how to reach a supply point. */
  kind: VehicleKind;
}

/** How each kind of vehicle gets itself served: far off, in the zone but moving, done, and the out-of-ammo hint. */
const SUPPLY_TEXT: Record<VehicleKind, { reach: string; hold: string; ready: string; hint: string }> = {
  heli: { reach: 'Land on the green cross to resupply', hold: 'Set down and hold to resupply', ready: 'Fully supplied · ready to fly', hint: 'land at a green supply point to rearm' },
  jet: { reach: 'Land and stop on the green arming pad', hold: 'Brake to a stop to resupply', ready: 'Fully supplied · ready for take-off', hint: 'land on a runway and stop on its arming pad' },
  ground: { reach: 'Drive onto the green apron to resupply', hold: 'Stop on the apron to resupply', ready: 'Fully supplied · ready to roll', hint: 'drive to a motor pool or fuel point to rearm' },
  foot: { reach: 'Walk to the crates for ammunition', hold: 'Stand still to take ammunition', ready: 'Fully supplied', hint: 'walk to a supply point or ground your side holds' },
};

/** Why soldiers cannot get in or out, and what to do about it. */
const REFUSED: Record<Refusal, (over: number) => string> = {
  seats: () => 'No seats for soldiers in this vehicle',
  full: () => 'No seats left',
  land: () => 'Land first',
  stop: () => 'Come to a stop first',
  hover: () => 'Hold a steady hover for the ropes',
  high: () => `Too high for the ropes · come down to ${ROPE.max} m`,
  heavy: (over) => `Too heavy by ${over} kg · carry less fuel or cargo`,
  none: () => `No squad within ${TRANSPORT.reach} m`,
  ground: () => 'No open ground here for soldiers',
  way: () => 'They cannot get to you here',
  enemy: () => 'Not in the enemy base',
  taken: () => 'Another pilot has that squad',
};

const people = (n: number) => `${n} soldier${n === 1 ? '' : 's'}`;

const SVG = 'http://www.w3.org/2000/svg';
const MARKERS = 8;
/** Enemy squads marked at once, nearest first. */
const FOES = 5;
/** Inbound missiles marked at once, nearest first. */
const MISSILE_MARKS = 4;
/** Bombs in the air marked at once. */
const FALL_MARKS = 4;
const TICKS = 8;

function svg(tag: string, attrs: Record<string, string | number>): SVGElement {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

/** A soldier's head and shoulders: solid once they have a seat. */
export function soldier(seated = false): SVGElement {
  const s = svg('svg', { class: `soldier${seated ? ' in' : ''}`, viewBox: '0 0 10 14', width: 9, height: 13 });
  // Helmet with its brim, then shoulders and body.
  s.append(svg('path', { d: 'M1.9 4.6 C1.9 1.9 3.3 .8 5 .8 S8.1 1.9 8.1 4.6 Z' }), svg('path', { d: 'M1 13.2 V9.4 C1 7.4 2.5 6.4 5 6.4 S9 7.4 9 9.4 V13.2 Z' }));
  return s;
}

const km = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

/**
 * The weapons layer of the HUD: the reticle and hit marker, the missile lock
 * box, markers over compounds, a target card, the weapons panel, threat ticks
 * round the reticle, and the flashes that go with being hit or a big blast.
 */
export class CombatHud {
  private reticle = el('div', { class: 'reticle', 'aria-hidden': 'true' });
  private hitMark: SVGElement;
  private threats: HTMLElement[] = [];
  private lockBox = el('div', { class: 'lockbox', 'aria-hidden': 'true' }, el('span', {}, 'LOCK'));
  private markers: { root: HTMLElement; label: HTMLElement }[] = [];
  private missileMarks: { root: HTMLElement; label: HTMLElement; arrow: HTMLElement }[] = [];
  private card = el('div', { class: 'target-card hud-panel', 'aria-live': 'polite' });
  private cardName = el('span', { class: 'name' });
  private cardStatus = el('span', { class: 'status' });
  private cardMeta = el('div', { class: 'meta num' });
  private cardBar = el('i', {});
  private panel = el('div', { class: 'hud-weapons hud-panel' });
  private toast = el('div', { class: 'toast', role: 'status' });
  /** The bomb sight: a pipper where a bomb let go now would land, and a line to it from the nose. */
  private pipper = el('div', { class: 'bombsight', 'aria-hidden': 'true' });
  private pipperArrow = el('i', { class: 'arrow' });
  private pipperLabel = el('span', { class: 'num' });
  private fallLine: SVGElement;
  private fallSvg: SVGElement;
  /** Where each bomb already falling will strike, with its countdown. */
  private fallMarks: { root: HTMLElement; label: HTMLElement }[] = [];
  private supplyMark = el('div', { class: 'marker supply', 'aria-hidden': 'true' }, el('b', {}));
  private supplyLabel = el('span', { class: 'num' });
  private supplyCard = el('div', { class: 'supply-card hud-panel', 'aria-live': 'polite' });
  private supplyName = el('div', { class: 'name' });
  private supplyMeta = el('div', { class: 'meta' });
  private supplyBar = el('i', {});
  private lastSupply = '';
  private squadMark = el('div', { class: 'marker squad', 'aria-hidden': 'true' }, soldier());
  private squadLabel = el('span', { class: 'num' });
  private foeMarks: { root: HTMLElement; label: HTMLElement }[] = [];
  private rescueMark = el('div', { class: 'marker rescue', 'aria-hidden': 'true' }, el('b', {}, soldier()));
  private rescueLabel = el('span', { class: 'num' });
  private troopCard = el('div', { class: 'troop-card hud-panel', 'aria-live': 'polite' });
  private troopKey = el('kbd', {});
  private troopName = el('span', { class: 'name' });
  private troopMeta = el('div', { class: 'meta' });
  private troopRow = el('div', { class: 'troop-row', 'aria-hidden': 'true' });
  private lastTroops = '';
  private emptyHint = 0;
  private flash = el('div', { class: 'screen-flash', 'aria-hidden': 'true' });
  private vignette = el('div', { class: 'hit-vignette', 'aria-hidden': 'true' });
  private hitTimer = 0;
  private hurt = 0;
  private lastPanel = '';
  private lastCard = '';
  /** The compound on the card, and how much longer the card stays up without fresh attention. */
  private cardFor: CompoundState | null = null;
  private cardTimer = 0;
  /** Top-of-screen stack: the compound card above the supply card. */
  private top = el('div', { class: 'hud-topstack' });
  private hideTimers = new WeakMap<HTMLElement, number>();
  private toastTimer = 0;

  constructor(root: HTMLElement, warnings: HTMLElement) {
    const s = svg('svg', { viewBox: '-30 -30 60 60', width: 60, height: 60 });
    s.append(
      svg('circle', { class: 'ring', r: 13, 'stroke-dasharray': '16.4 4', transform: 'rotate(-58)' }),
      svg('circle', { class: 'dot', r: 1.6 }),
    );
    this.hitMark = svg('g', { class: 'hitmark' });
    for (const a of [45, 135, 225, 315]) this.hitMark.append(svg('line', { x1: 0, y1: 6, x2: 0, y2: 12, transform: `rotate(${a})` }));
    s.append(this.hitMark);
    this.reticle.append(s);
    for (let i = 0; i < TICKS; i++) {
      const t = el('i', { class: 'tick' });
      this.threats.push(t);
      this.reticle.append(t);
    }
    for (let i = 0; i < MARKERS; i++) {
      const label = el('span', { class: 'num' });
      const m = el('div', { class: 'marker', 'aria-hidden': 'true' }, el('b', {}), label);
      this.markers.push({ root: m, label });
      root.append(m);
    }
    for (let i = 0; i < MISSILE_MARKS; i++) {
      const label = el('span', { class: 'num' });
      const arrow = el('i', {});
      const m = el('div', { class: 'marker missile', 'aria-hidden': 'true' }, el('b', {}, arrow), label);
      this.missileMarks.push({ root: m, label, arrow });
      root.append(m);
    }
    const ps = svg('svg', { viewBox: '-20 -20 40 40', width: 40, height: 40 });
    // A dark halo under the bright marks, so the pipper reads over the jet and bright ground alike.
    for (const cls of ['halo', 'mark']) {
      const g = svg('g', { class: cls });
      g.append(svg('circle', { class: 'ring', r: 11 }), svg('circle', { class: 'dot', r: 1.8 }));
      for (const a of [0, 90, 180, 270]) g.append(svg('line', { x1: 0, y1: -11, x2: 0, y2: -16, transform: `rotate(${a})` }));
      ps.append(g);
    }
    this.pipper.append(ps, this.pipperArrow, this.pipperLabel);
    this.fallSvg = svg('svg', { class: 'fall-line', 'aria-hidden': 'true' });
    this.fallLine = svg('line', {});
    this.fallSvg.append(this.fallLine);
    for (let i = 0; i < FALL_MARKS; i++) {
      const label = el('span', { class: 'num' });
      const m = el('div', { class: 'marker bombfall', 'aria-hidden': 'true' }, el('b', {}), label);
      this.fallMarks.push({ root: m, label });
      root.append(m);
    }
    root.append(this.fallSvg, this.pipper);
    this.card.append(el('div', { class: 'head' }, this.cardName, this.cardStatus), this.cardMeta, el('div', { class: 'bar' }, this.cardBar));
    this.supplyMark.append(this.supplyLabel);
    this.supplyCard.append(this.supplyName, this.supplyMeta, el('div', { class: 'bar' }, this.supplyBar));
    this.card.style.display = this.supplyCard.style.display = 'none';
    this.squadMark.append(this.squadLabel);
    for (let i = 0; i < FOES; i++) {
      const label = el('span', { class: 'num' });
      const m = el('div', { class: 'marker squad foe', 'aria-hidden': 'true' }, soldier(), label);
      m.style.display = 'none';
      this.foeMarks.push({ root: m, label });
      root.append(m);
    }
    this.rescueMark.append(this.rescueLabel);
    this.rescueMark.style.display = 'none';
    for (let i = 0; i < SQUAD.size; i++) this.troopRow.append(soldier());
    this.troopCard.style.display = 'none';
    this.troopCard.append(el('div', { class: 'head' }, this.troopKey, this.troopName, this.troopRow), this.troopMeta);
    this.top.append(this.troopCard, this.card, this.supplyCard, warnings);
    root.append(this.flash, this.vignette, this.reticle, this.lockBox, this.supplyMark, this.squadMark, this.rescueMark, this.top, this.panel, this.toast);
  }

  /** Show a short message in the middle of the screen. */
  say(text: string, kind: 'ok' | 'info' | 'warn' = 'info'): void {
    this.toast.textContent = text;
    this.toast.className = `toast ${kind}`;
    // Restart the entrance even when the same message repeats.
    void this.toast.offsetWidth;
    this.toast.classList.add('on');
    this.toastTimer = 2.6;
  }

  update(f: CombatHudFrame, dt: number): void {
    const c = f.combat;
    for (const e of f.events) {
      if (e.type === 'hitConfirm') {
        this.hitTimer = e.kill ? 0.3 : 0.14;
        this.hitMark.classList.toggle('kill', e.kill);
      } else if (e.type === 'playerHit') this.hurt = Math.min(1, this.hurt + (e.missile ? 1 : 0.35 + e.amount * 8));
      else if (e.type === 'compoundDestroyed') {
        this.say(`${e.compound.site.name} destroyed`, 'ok');
        // Keep its card up a few seconds to show that it is down.
        this.cardFor = e.compound;
        this.cardTimer = 4;
      }
      else if (e.type === 'soldierDown') {
        if (e.last && e.byPlayer) this.say('Enemy squad wiped out', 'ok');
        else if (e.last && e.team === c.side) this.say('Friendly squad lost', 'warn');
      }
      else if (e.type === 'bombSelect') this.say(`${e.name} · ${e.left} left`, 'info');
      else if (e.type === 'bombHit') {
        if (e.kills > 1) this.say(`Direct hit · ${e.kills} targets destroyed`, 'ok');
        else if (e.kills === 1) this.say(`Direct hit · ${e.killed} destroyed`, 'ok');
        else if (e.troops) this.say(`Direct hit · ${e.troops} soldier${e.troops > 1 ? 's' : ''} down`, 'ok');
        else if (e.hit) this.say('Bomb hit · target damaged', 'ok');
        else if (e.miss !== null) this.say(`Bomb missed · ${e.miss} m off target`, 'warn');
        else this.say('Bomb down · nothing in the blast', 'info');
      }
      else if (e.type === 'compoundRespawned') {
        if (e.compound.dist < 9000) this.say(`${e.compound.site.name} reoccupied`, 'warn');
      }
      else if (e.type === 'areaLock') {
        if (e.on) this.say(`Area locked · flying the orbit · ${f.keys.autohoverToggle} to break off`, 'ok');
        else if (e.none) this.say('No lock · put the sight on the ground, airborne', 'warn');
        else this.say('Orbit broken off · sensor released', 'info');
      }
      else if (e.type === 'empty') {
        const msg = e.weapon === 'grenades' ? 'No more of those grenades' : e.weapon === 'gun' ? 'Gun empty' : e.weapon === 'bombs' ? 'No bombs left' : e.weapon === 'missile' ? (c.loadout.missile ? 'No missiles left' : 'No missiles on this vehicle') : 'No flares left';
        // Point the way to a reload, once in a while.
        const hint = this.emptyHint <= 0 && e.weapon !== 'grenades' && (e.weapon !== 'missile' || !!c.loadout.missile);
        if (hint) this.emptyHint = 20;
        this.say(hint ? `${msg} · ${SUPPLY_TEXT[f.kind].hint}` : msg, 'warn');
      }
    }
    this.emptyHint -= dt;
    for (const e of f.supplyEvents) {
      if (e.type === 'started') this.say(`Resupplying at ${e.site.name}`, 'info');
      else this.say('Fully resupplied', 'ok');
    }
    for (const e of f.troopEvents) {
      if (e.type === 'boarded') this.say(`Squad aboard · ${people(e.men)}`, 'ok');
      else if (e.type === 'landed') this.say(`Squad on the ground · ${people(e.men)}`, 'ok');
      else if (e.type === 'healed') this.say(`${e.crew ? 'Ground crew' : 'Medic'} · ${e.men} of ${SQUAD.size} back on their feet`, 'ok');
      else if (e.type === 'attacking') this.say(`Squad attacking ${e.name}`, 'ok');
      else if (e.type === 'cutOff') this.say(`Squad cannot reach ${e.name} on foot`, 'warn');
      else if (e.type === 'cut') this.say(`Ropes let go · ${people(e.left)} still aboard`, 'warn');
      else if (e.type === 'marching') this.say(`Squad heading for ${e.name}`, 'ok');
      else if (e.type === 'securing') this.say(`Squad moving in to hold ${e.name}`, 'ok');
      else if (e.type === 'captured') this.say(`${e.name} captured · it stays down while a squad holds it`, 'ok');
      else if (e.type === 'abandoned') this.say(`Nobody left holding ${e.name} · the enemy will be back`, 'warn');
      else if (e.type === 'stranded') this.say(`Squad stranded ${km(e.dist)} away · look for orange smoke`, 'info');
      else if (e.type === 'rescued') this.say(`${people(e.men)} picked up · take them to a supply point`, 'ok');
      else if (e.type === 'delivered') this.say(`Rescue complete · ${people(e.men)} brought in`, 'ok');
      else if (e.type === 'strandedLost') this.say('The stranded squad was lost', 'warn');
      else if (e.type === 'lost') this.say(`${people(e.men)} lost aboard`, 'warn');
      else if (e.type === 'broken') this.say(e.way === 'in' ? 'Left without the squad' : 'The last of them jumped out', e.way === 'in' ? 'warn' : 'info');
      else if (e.type === 'refused') this.say(REFUSED[e.why](e.over), 'warn');
    }
    this.hitTimer -= dt;
    this.hitMark.classList.toggle('on', this.hitTimer > 0);
    this.hurt *= Math.exp(-dt * 2.2);
    this.vignette.style.opacity = this.hurt.toFixed(3);
    this.flash.style.opacity = Math.min(0.85, f.flash).toFixed(3);
    this.toastTimer -= dt;
    if (this.toastTimer <= 0) this.toast.classList.remove('on');

    // Reticle: where the sight line points; red over a compound.
    this.reticle.style.top = `${((1 - f.aimNdcY) / 2) * 100}%`;
    this.reticle.style.left = `${((1 + f.aimNdcX) / 2) * 100}%`;
    this.reticle.classList.toggle('on-target', !!c.aim.compound);
    this.reticle.classList.toggle('dead', !f.alive);

    // Threat ticks round the reticle: compounds shooting, and missiles inbound (flashing).
    const rx = -f.camFz, rz = f.camFx;
    const dirs: [number, boolean][] = c.threats.map((b) => [b, false]);
    for (const m of c.missiles) if (chasesPlayer(m)) dirs.push([Math.atan2(m.x - f.x, m.z - f.z), true]);
    this.threats.forEach((t, i) => {
      const d = dirs[i];
      t.style.display = d ? '' : 'none';
      if (!d) return;
      const dx = Math.sin(d[0]), dz = Math.cos(d[0]);
      const a = Math.atan2(dx * rx + dz * rz, dx * f.camFx + dz * f.camFz);
      t.style.transform = `rotate(${a}rad) translateY(-30px)`;
      t.classList.toggle('missile', d[1]);
    });

    this.updateLock(f);
    this.updateMarkers(f);
    this.updateMissileMarks(f);
    this.updateBombSight(f);
    this.updateCard(f, dt);
    this.updatePanel(f);
    this.updateSupply(f);
    this.updateTroops(f);
    this.updateRescue(f);
    this.foeMarks.forEach((m, i) => {
      const e = f.alive ? f.foes[i] : undefined, p = e && f.project(e.q.x, e.q.y + 3.2, e.q.z);
      const on = !!p && p.front && p.x > 0 && p.x < window.innerWidth && p.y > 0 && p.y < window.innerHeight;
      m.root.style.display = on ? '' : 'none';
      if (!on) return;
      m.root.style.transform = `translate(${p.x}px, ${p.y}px)`;
      m.label.textContent = km(e!.dist);
    });
  }

  /** Where the stranded squad is: always on screen, at the edge when it is out of view, until you are beside it. */
  private updateRescue(f: CombatHudFrame): void {
    const R = f.rescue, d = R ? Math.hypot(R.x - f.x, R.z - f.z) : 0;
    const on = !!R && !R.aboard && f.alive && d > TRANSPORT.reach;
    this.rescueMark.style.display = on ? '' : 'none';
    if (!on) return;
    const W = window.innerWidth, H = window.innerHeight, pad = 34, p = f.project(R.x, R.y + 9, R.z);
    let x = p.x, y = p.y;
    const off = !p.front || x < pad || x > W - pad || y < pad || y > H - pad;
    if (off) {
      const s = p.front ? 1 : -1, dx = (x - W / 2) * s, dy = (y - H / 2) * s;
      const k = Math.min((W / 2 - pad) / Math.max(1e-3, Math.abs(dx)), (H / 2 - pad) / Math.max(1e-3, Math.abs(dy)));
      x = W / 2 + dx * k;
      // Clear of the instruments and the hint line along the bottom.
      y = Math.min(H - 70, H / 2 + dy * k);
      // And below the map in the corner.
      if (x > W - 260 && y < 268) y = 268;
    }
    this.rescueMark.style.transform = `translate(${x}px, ${y}px)`;
    this.rescueMark.classList.toggle('edge', off);
    this.rescueLabel.textContent = km(d);
  }

  /** The nearest squad to pick up, what the key would do here, and the soldiers going through the door. */
  private updateTroops(f: CombatHudFrame): void {
    const S = f.troops, N = S.near, room = S.aboard.length < S.seats;
    const p = N && !N.stranded && room && !S.moving && f.alive && N.dist > TRANSPORT.reach && N.dist < 3000 ? f.project(N.x, N.y + 3.2, N.z) : null;
    const seen = !!p && p.front && p.x > 0 && p.x < window.innerWidth && p.y > 0 && p.y < window.innerHeight;
    this.squadMark.style.display = seen ? '' : 'none';
    if (seen) {
      this.squadMark.style.transform = `translate(${p.x}px, ${p.y}px)`;
      this.squadLabel.textContent = km(N!.dist);
    }

    let name = '', meta = '', key = '', full = 0, of = 0, low = false;
    const M = S.moving, k = f.keys.troops;
    if (!f.alive || !S.seats) name = '';
    else if (M) {
      name = M.rope ? 'Squad on the ropes' : M.way === 'in' ? 'Squad getting in' : 'Squad getting out';
      meta = M.rope ? 'Hold the hover' : f.kind === 'ground' ? 'Stay still' : 'Stay on the ground';
      full = M.way === 'in' ? M.done : M.of - M.done;
      of = M.of;
    } else if (S.press) {
      key = k;
      name = S.press === 'in' ? `Pick up ${N!.stranded ? 'stranded ' : ''}squad` : S.rope ? 'Send squad down the ropes' : 'Drop off squad';
      full = S.press === 'in' ? 0 : S.aboard[0];
      of = S.press === 'in' ? N!.men : S.aboard[0];
      meta = S.hold === 'out' ? `Hold ${k} to drop off the squad aboard` : S.hold === 'in' ? `Hold ${k} to pick up the squad outside`
        : S.press === 'in' ? people(of) + (f.kind === 'ground' ? '' : ` · ${of * SQUAD.soldierMass} kg`) : S.rope ? `${people(of)} · ${Math.max(1, Math.round(S.height))} m down` : `${people(of)} aboard`;
    } else if (S.why && S.why !== 'full') {
      name = S.aboard.length ? 'Squad aboard' : 'Squad waiting';
      meta = S.why === 'hover' ? 'Hover steady to send them down ropes, or land' : S.why === 'high' ? `Come down to ${ROPE.max} m for the ropes, or land` : REFUSED[S.why](S.over);
      low = S.why !== 'hover' && S.why !== 'high';
      full = S.aboard[0] ?? 0;
      of = S.aboard[0] ?? N?.men ?? 0;
    } else if (N && room && N.dist < TRANSPORT.hail && (f.kind === 'ground' || f.y - N.y < TRANSPORT.hailAlt)) {
      name = N.stranded ? 'Stranded squad' : 'Friendly squad';
      meta = N.dist <= TRANSPORT.reach ? (f.kind === 'ground' ? 'Stop here to pick them up' : 'Land here to pick them up')
        : `${f.kind === 'ground' ? 'Stop' : 'Land'} within ${TRANSPORT.reach} m to pick them up · ${Math.round(N.dist)} m`;
      of = N.men;
    }
    this.shown(this.troopCard, !!name);
    const now = `${name}|${meta}|${key}|${full}|${of}|${low}`;
    // On its way out the card keeps what it last said.
    if (!name || now === this.lastTroops) return;
    this.lastTroops = now;
    this.troopKey.textContent = key;
    this.troopKey.style.display = key ? '' : 'none';
    this.troopName.textContent = name;
    this.troopMeta.textContent = meta;
    this.troopMeta.classList.toggle('low', low);
    [...this.troopRow.children].forEach((c, i) => c.setAttribute('class', `soldier${i < full ? ' in' : ''}${i >= of ? ' gone' : ''}`));
  }

  /** The nearest supply point: a green marker until you are there, then the crew's progress. */
  private updateSupply(f: CombatHudFrame): void {
    const S = f.supply, site = S.site;
    const show = !!site && f.alive;
    const near = show && S.dist < 160;
    if (!show || near) this.supplyMark.style.display = 'none';
    else {
      const W = window.innerWidth, H = window.innerHeight, pad = 28;
      const p = f.project(site.x, site.y + 14, site.z);
      let x = p.x, y = p.y;
      const off = !p.front || x < pad || x > W - pad || y < pad || y > H - pad;
      if (off) {
        let dx = x - W / 2, dy = y - H / 2;
        if (!p.front) {
          dx = -dx;
          dy = -dy;
        }
        const k = Math.min((W / 2 - pad) / Math.max(1e-3, Math.abs(dx)), (H / 2 - pad) / Math.max(1e-3, Math.abs(dy)));
        x = W / 2 + dx * k;
        // Clear of the instruments and the hint line along the bottom.
        y = Math.min(H - 64, H / 2 + dy * k);
      }
      this.supplyMark.style.display = '';
      this.supplyMark.style.transform = `translate(${x}px, ${y}px)`;
      this.supplyMark.classList.toggle('edge', off);
      this.supplyLabel.textContent = km(S.dist);
    }

    if (!near) {
      this.shown(this.supplyCard, false);
      return;
    }
    const busy = [S.repairing && 'Repairing', S.refuelling && 'Refuelling', S.rearming && 'Rearming'].filter(Boolean).join(' · ');
    const T = SUPPLY_TEXT[f.kind];
    const meta = S.serving ? busy || T.ready : S.inZone ? T.hold : T.reach;
    const pct = S.serving ? S.progress : 0;
    this.shown(this.supplyCard, true);
    const key = `${site.id}|${meta}|${Math.round(pct * 100)}`;
    if (key === this.lastSupply) return;
    this.lastSupply = key;
    this.supplyName.textContent = site.name;
    this.supplyMeta.textContent = meta;
    this.supplyBar.style.width = `${pct * 100}%`;
    this.supplyCard.classList.toggle('serving', S.serving);
  }

  private updateLock(f: CombatHudFrame): void {
    const L = f.combat.lock;
    const p = L.part, q = L.pilot;
    const s = !f.alive ? null : q ? f.project(q.x, q.y, q.z) : p ? f.project(p.cx, p.cy, p.cz) : null;
    if ((!p && !q) || !s || !s.front) {
      this.lockBox.style.display = 'none';
      return;
    }
    this.lockBox.style.display = '';
    // The box closes in on the target as the seeker settles.
    const size = 26 + 40 * (1 - L.progress);
    this.lockBox.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -50%)`;
    this.lockBox.style.width = this.lockBox.style.height = `${size}px`;
    this.lockBox.classList.toggle('locked', L.locked);
  }

  private updateMarkers(f: CombatHudFrame): void {
    const W = window.innerWidth, H = window.innerHeight, pad = 28;
    const list = f.combat.active.filter((c) => !c.destroyed).sort((a, b) => a.dist - b.dist);
    this.markers.forEach((m, i) => {
      const c = list[i];
      if (!c || !f.alive) {
        m.root.style.display = 'none';
        return;
      }
      const s = f.project(c.site.x, c.site.y + 22, c.site.z);
      let x = s.x, y = s.y;
      const off = !s.front || x < pad || x > W - pad || y < pad || y > H - pad;
      if (off) {
        // Pin to the screen edge in the compound's direction.
        let dx = x - W / 2, dy = y - H / 2;
        if (!s.front) {
          dx = -dx;
          dy = -dy;
        }
        const k = Math.min((W / 2 - pad) / Math.max(1e-3, Math.abs(dx)), (H / 2 - pad) / Math.max(1e-3, Math.abs(dy)));
        x = W / 2 + dx * k;
        // Clear of the instruments and the hint line along the bottom.
        y = Math.min(H - 64, H / 2 + dy * k);
      }
      m.root.style.display = '';
      m.root.style.transform = `translate(${x}px, ${y}px)`;
      m.root.classList.toggle('edge', off);
      m.root.classList.toggle('hot', c.engaged);
      m.label.textContent = km(c.dist);
    });
  }

  /**
   * A red ring over every missile chasing the aircraft, with its range. Off
   * screen it rides the edge with an arrow pointing the way it is coming from.
   * A missile pulled off by a flare drops its marker: that is the cue it missed.
   */
  private updateMissileMarks(f: CombatHudFrame): void {
    const W = window.innerWidth, H = window.innerHeight, pad = 40;
    const list = f.alive
      ? f.combat.missiles
          .filter(chasesPlayer)
          .map((m) => ({ m, d: Math.hypot(m.x - f.x, m.y - f.y, m.z - f.z) }))
          .sort((a, b) => a.d - b.d)
      : [];
    this.missileMarks.forEach((mk, i) => {
      const e = list[i];
      if (!e) {
        mk.root.style.display = 'none';
        return;
      }
      const s = f.project(e.m.x, e.m.y, e.m.z);
      let x = s.x, y = s.y;
      const off = !s.front || x < pad || x > W - pad || y < pad || y > H - pad;
      let dx = x - W / 2, dy = y - H / 2;
      if (off) {
        if (!s.front) {
          dx = -dx;
          dy = -dy;
        }
        const k = Math.min((W / 2 - pad) / Math.max(1e-3, Math.abs(dx)), (H / 2 - pad) / Math.max(1e-3, Math.abs(dy)));
        x = W / 2 + dx * k;
        // Clear of the instruments and the hint line along the bottom.
        y = Math.min(H - 64, H / 2 + dy * k);
        mk.arrow.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
      }
      mk.root.style.display = '';
      mk.root.style.transform = `translate(${x}px, ${y}px)`;
      mk.root.classList.toggle('edge', off);
      mk.root.classList.toggle('close', e.d < 600);
      mk.label.textContent = km(e.d);
    });
  }

  /**
   * The bomb sight. The pipper sits on the ground where a bomb released now would burst,
   * with the fall time under it; it turns red and names the target when one is inside the
   * blast, which is the moment to let go. A faint line runs to it from the reticle so it is
   * easy to find and to steer onto a target. Off screen it rides the edge, pointing the way.
   * Bombs already falling keep a small marker on their strike point, counting down.
   */
  private updateBombSight(f: CombatHudFrame): void {
    const S = f.combat.bombSight;
    const W = window.innerWidth, H = window.innerHeight, pad = 40;
    const s = S.on && f.alive ? f.project(S.x, S.y, S.z) : null;
    // Where the pipper is drawn, so a falling bomb's mark on the same spot can give way to it.
    let px = -1e4, py = -1e4;
    if (!s) {
      this.pipper.style.display = this.fallSvg.style.display = 'none';
    } else {
      let x = s.x, y = s.y;
      const off = !s.front || x < pad || x > W - pad || y < pad || y > H - pad;
      if (off) {
        let dx = x - W / 2, dy = y - H / 2;
        if (!s.front) {
          dx = -dx;
          dy = -dy;
        }
        const k = Math.min((W / 2 - pad) / Math.max(1e-3, Math.abs(dx)), (H / 2 - pad) / Math.max(1e-3, Math.abs(dy)));
        x = W / 2 + dx * k;
        // Clear of the instruments and the hint line along the bottom.
        y = Math.min(H - 64, H / 2 + dy * k);
        this.pipperArrow.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
      }
      px = x;
      py = y;
      const hot = !!S.target && !off;
      this.pipper.style.display = '';
      this.pipper.style.transform = `translate(${x}px, ${y}px)`;
      this.pipper.classList.toggle('edge', off);
      this.pipper.classList.toggle('hot', hot);
      const t = `${S.t.toFixed(1)} s`;
      this.pipperLabel.textContent = hot ? `Release · ${S.target}` : t;
      // Reticle to pipper.
      const rx = ((1 + f.aimNdcX) / 2) * W, ry = ((1 - f.aimNdcY) / 2) * H;
      const len = Math.hypot(x - rx, y - ry);
      this.fallSvg.style.display = len > 48 ? '' : 'none';
      if (len > 48) {
        // Stop short of both marks so the line never crosses them.
        const ux = (x - rx) / len, uy = (y - ry) / len;
        this.fallLine.setAttribute('x1', (rx + ux * 32).toFixed(1));
        this.fallLine.setAttribute('y1', (ry + uy * 32).toFixed(1));
        this.fallLine.setAttribute('x2', (x - ux * 22).toFixed(1));
        this.fallLine.setAttribute('y2', (y - uy * 22).toFixed(1));
        this.fallSvg.classList.toggle('hot', hot);
      }
    }

    const now = f.combat.time;
    let n = 0;
    if (f.alive) {
      for (const b of f.combat.bullets) {
        if (n >= FALL_MARKS) break;
        const F = b.fall;
        if (!F || b.remote) continue;
        const p = f.project(F.x, F.y, F.z);
        if (!p.front || p.x < 0 || p.x > W || p.y < 0 || p.y > H) continue;
        // Flying straight on, a bomb stays under the aircraft and its mark sits on the pipper.
        if (Math.hypot(p.x - px, p.y - py) < 40) continue;
        const m = this.fallMarks[n++];
        m.root.style.display = '';
        m.root.style.transform = `translate(${p.x}px, ${p.y}px)`;
        m.label.textContent = `${Math.max(0, F.at - now).toFixed(1)} s`;
      }
    }
    for (; n < FALL_MARKS; n++) this.fallMarks[n].root.style.display = 'none';
  }

  /**
   * The compound card at the top of the screen: up while the reticle is on a
   * compound or a missile is locked to one, for a moment after, and for a few
   * seconds once it falls. "Raiding" while it stands, "Destroyed" once it is down. Close to one
   * that a friendly squad is taking, it counts them in: "Capturing", then "Captured".
   */
  private updateCard(f: CombatHudFrame, dt: number): void {
    const C = f.combat;
    const live = C.aim.compound ?? (C.lock.locked ? C.lock.compound : null);
    if (live && !live.destroyed && f.alive) {
      if (this.cardFor !== live && !(this.cardFor?.destroyed && this.cardTimer > 2.5)) this.cardFor = live;
      if (this.cardFor === live) this.cardTimer = Math.max(this.cardTimer, 1.5);
    }
    else if (f.taking && f.alive && (!this.cardFor || this.cardFor.destroyed)) {
      this.cardFor = f.taking;
      this.cardTimer = 3;
    }
    this.cardTimer -= dt;
    const c = this.cardFor;
    if (!c || this.cardTimer <= 0 || !f.alive) {
      this.shown(this.card, false);
      if (this.cardTimer <= 0) this.cardFor = null;
      return;
    }
    const down = c.destroyed, ours = c.held ? 'Captured' : c.taking > 0 ? 'Capturing' : '';
    const part = down ? null : C.aim.compound === c ? C.aim.part : C.lock.compound === c ? C.lock.part : null;
    const health = compoundHealth(c);
    const d = Math.hypot(c.site.x - f.x, c.site.z - f.z);
    this.shown(this.card, true);
    const key = `${c.site.id}|${down}|${ours}|${Math.round(c.taking * 100)}|${part?.type.name}|${Math.round(health * 100)}|${Math.round(d / 50)}`;
    if (key === this.lastCard) return;
    this.lastCard = key;
    this.cardName.textContent = c.site.name;
    this.cardStatus.textContent = ours || (down ? 'Destroyed' : 'Raiding');
    this.card.classList.toggle('down', down && !ours);
    this.card.classList.toggle('ours', !!ours);
    this.cardMeta.textContent = c.held ? `Held by your squad · ${km(d)}` : ours ? `Yard clear · ${Math.ceil((1 - c.taking) * HOLD.take)} s to go · ${km(d)}` : down ? `Defences down · ${km(d)}` : `${part ? `${part.type.name} · ` : ''}${km(d)}`;
    this.cardBar.style.width = `${(ours ? c.taking : health) * 100}%`;
    this.cardBar.className = health > 0.5 ? '' : health > 0.2 ? 'mid' : 'low';
  }

  /** Fade a top card in or out; a hidden card leaves the stack so the other moves up. */
  private shown(node: HTMLElement, on: boolean): void {
    const pending = this.hideTimers.get(node);
    if (on) {
      if (pending) {
        clearTimeout(pending);
        this.hideTimers.delete(node);
      }
      if (node.style.display === 'none') {
        node.style.display = '';
        void node.offsetWidth;
      }
      node.classList.add('on');
    } else if (node.classList.contains('on')) {
      node.classList.remove('on');
      this.hideTimers.set(node, window.setTimeout(() => {
        node.style.display = 'none';
        this.hideTimers.delete(node);
      }, 200));
    }
  }

  private updatePanel(f: CombatHudFrame): void {
    const c = f.combat, L = c.loadout, k = f.keys;
    let falling = 0;
    if (L.bombs) for (const b of c.bullets) if (b.fall && !b.remote) falling++;
    const T = f.troops;
    const key = `${f.held}|${T.seats}|${T.aboard.join(',')}|${k.troops}|${c.batteryAmmo.join(',')}|${c.gunSel}|${c.battery.bears}|${c.chaffLeft}|${falling}|${c.bombType}|${c.bombsTotal}|${c.gunAmmo}|${c.missilesLeft}|${c.flaresLeft}|${c.destroyedCount}|${c.lock.locked}|${k.fireGun}|${k.fireMissile}|${k.flares}|${c.shellsLeft.join(',')}|${c.shell}|${c.reloading > 0}|${c.bombsLeft}|${L.gun?.name}|${c.rocketsLeft}|${c.heavyLeft}|${c.artyQueue?.kind}|${!!c.artyTarget}`;
    if (key === this.lastPanel) return;
    this.lastPanel = key;
    const rows: HTMLElement[] = [];
    const row = (label: string, value: HTMLElement | string, hint: string, low: boolean) =>
      el('div', { class: `wrow${low ? ' low' : ''}` }, el('span', { class: 'label' }, label), typeof value === 'string' ? el('b', { class: 'num' }, value) : value, el('kbd', {}, hint));
    if (L.cannon) {
      // Each shell type with its count; the loaded one is marked, with the reload state.
      L.cannon.shells.forEach((q, i) => {
        const loaded = i === c.shell;
        const label = loaded ? `${q.name} · ${c.reloading > 0 ? 'loading' : 'ready'}` : q.name;
        rows.push(row(label, String(c.shellsLeft[i]), loaded ? `Click · ${k.fireGun}` : k.switchAmmo, c.shellsLeft[i] === 0));
      });
    }
    if (L.battery) {
      // The gunship's guns, the selected one marked with whether it bears on the sight.
      L.battery.forEach((g, i) => {
        const sel = i === c.gunSel, left = c.batteryAmmo[i] ?? 0;
        const label = sel ? `${g.name} · ${c.battery.bears ? 'in arc' : 'no arc'}` : g.name;
        rows.push(row(label, String(left), sel ? `Click · ${k.fireGun}` : k.switchAmmo, left < g.ammo * 0.15));
      });
      rows.push(row('Lock area', '', `Right click · ${k.fireMissile}`, false));
    }
    if (L.gun) rows.push(row(L.cannon ? 'Coax MG' : L.gun.name, String(c.gunAmmo), L.cannon ? `Right click · ${k.fireMissile}` : `Click · ${k.fireGun}`, c.gunAmmo < L.gun.ammo * 0.15));
    if (L.bombs && L.bombs.length > 1) {
      // A bomb bay: the type selected and how many of it are left, then the rest of the load.
      const B = c.bomb!, stick = B.stick ?? 1;
      rows.push(row(falling ? `${B.name} · ${falling} falling` : B.name, String(c.bombsLeft), stick > 1 ? `${k.dropBomb} · ${stick}` : k.dropBomb, c.bombsLeft === 0));
      const rest = L.bombs.map((b, i) => (i === c.bombType ? '' : `${b.short} ${c.bombStock[i]}`)).filter(Boolean).join(' · ');
      rows.push(row('Next type', el('b', { class: 'num small' }, rest), k.switchAmmo, false));
    } else if (L.bombs) rows.push(row(falling ? `Bombs · ${falling} falling` : 'Bombs', String(c.bombsLeft), k.dropBomb, c.bombsLeft === 0));
    if (L.missile) {
      // A big rack gets slimmer pips so the row keeps its width.
      const pips = el('b', { class: L.missile.rails.length > 12 ? 'pips dense' : 'pips' });
      for (let i = 0; i < L.missile.rails.length; i++) pips.append(el('i', { class: i < c.missilesLeft ? 'full' : '' }));
      const shown = L.missile.infinite ? el('b', { class: 'num endless', 'aria-label': 'Endless' }, '∞') : pips;
      const name = L.missile.guidance === 'saclos' ? 'TOW · wire' : L.missile.guidance === 'air' ? 'AAM' : 'Missile';
      rows.push(row(c.lock.locked ? `${name} · Lock` : name, shown, L.gun ? `Right click · ${k.fireMissile}` : `Click · ${k.fireMissile}`, c.missilesLeft === 0));
    }
    if (L.artillery) {
      const A = L.artillery;
      const pips = el('b', { class: 'pips' });
      for (let i = 0; i < A.rocket.count; i++) pips.append(el('i', { class: i < c.rocketsLeft ? 'full' : '' }));
      rows.push(row(c.artyQueue?.kind === 'rocket' ? 'Rockets · firing' : 'Guided rockets', pips, `Map · ${k.fireGun}`, c.rocketsLeft === 0));
      rows.push(row(c.artyQueue?.kind === 'heavy' ? 'Heavy missile · firing' : 'Heavy missile', String(c.heavyLeft), `Map · ${k.fireMissile}`, c.heavyLeft === 0));
      rows.push(el('div', { class: 'note' }, c.artyTarget ? 'Target picked · open the map to fire' : 'Open the map to pick a target'));
    }
    if (L.flares > 0) rows.push(row(L.autoDispense ? 'Flares · auto' : 'Flares', String(c.flaresLeft), k.flares, c.flaresLeft < L.salvo * 2));
    if (L.chaff) rows.push(row('Chaff', String(c.chaffLeft), k.flares, c.chaffLeft < (L.chaffSalvo ?? 0) * 2));
    if (T.seats) {
      // One figure a soldier; a big cabin counts whole squads instead.
      const men = T.aboard.reduce((a, b) => a + b, 0), figures = el('b', { class: 'troop-row' });
      if (T.seats === 1) for (let i = 0; i < SQUAD.size; i++) figures.append(soldier(i < men));
      rows.push(row(T.seats > 1 ? men ? `Squads aboard · ${people(men)}` : 'Squads aboard' : 'Squad aboard', T.seats > 1 ? `${T.aboard.length}/${T.seats}` : figures, k.troops, false));
    }
    if (!L.gun && !L.missile && !L.cannon && !L.artillery && !L.battery && !L.bombs?.length) rows.push(el('div', { class: 'note' }, 'Unarmed · flares only'));
    if (c.destroyedCount > 0) rows.push(el('div', { class: 'note' }, `Compounds destroyed · ${c.destroyedCount}${f.held ? ` · held · ${f.held}` : ''}`));
    this.panel.replaceChildren(...rows);
  }
}
