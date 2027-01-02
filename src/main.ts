import { NUKE, shockTime } from './data/nuke';
import { NukeHud } from './ui/nukeHud';
import { FlightAudio, OWN_BLAST } from './audio/audio';
import { BlastLog, type Blast } from './audio/blasts';
import { isAdminVehicle, kindOf, VEHICLES } from './data/vehicles';
import type { Action } from './data/controls';
import type { QualityName } from './data/graphics';
import { DAY_CYCLE, WEATHER } from './data/weather';
import * as THREE from 'three';
import { Owner } from './game/combat';
import { Game, type SpawnLoad } from './game/game';
import { keyLabel, loadSettings, saveSettings } from './game/settings';
import { CombatHud } from './ui/combatHud';
import { FootHud } from './ui/footHud';
import { SurfaceKind } from './sim/types';
import { SensorOverlay } from './ui/sensorOverlay';
import { DroneOverlay } from './ui/droneOverlay';
import { SENSOR_LABEL } from './render/thermal';
import { Hud } from './ui/hud';
import { el, Menu } from './ui/menu';
import { ControlsOverlay, SettingsOverlay } from './ui/overlays';
import { FireMap } from './ui/fireMap';
import { Minimap } from './ui/minimap';
import './ui/styles.css';
import './ui/touch.css';
import { TOUCH } from './game/device';
import { askMotion, screenTurned, Tilt, tiltStick } from './game/tilt';
import { flies, TOUCH_NAMES, type TouchButton } from './data/touch';
import { TouchControls } from './ui/touch';
import { randomSeed, seedFromString, seedToString } from './world/rng';
import { Multiplayer, type Peer } from './game/multiplayer';
import { NetClient } from './net/netClient';
import { cleanName, cleanRoom, isLobbyInfo, ROOM_LIMIT, type LobbyInfo } from './net/protocol';
import { GAME_MODES, matchRoom, openRoom, parseMatchRoom, parseOpenRoom, type GameModeId } from './data/modes';
import { PVP_RULE, TitleScreen } from './ui/title';
import { Match, TEAM_COLORS, type Team } from './game/match';
import { MatchHud } from './ui/matchHud';
import { MatchView } from './render/matchView';
import { SquadMatch } from './game/squadMatch';
import { present } from './game/squads';
import { squadLine } from './data/squadLines';
import { Chat } from './ui/chat';
import { PilotTags } from './ui/pilotTags';
import { DOOR_DELAY, DOOR_TRAVEL } from './render/hangar';
import { Jet } from './sim/jet';
import { GroundVehicle } from './sim/ground';
import { Helicopter } from './sim/helicopter';
import { KTS } from './sim/math';

const params = new URLSearchParams(location.search);
const settings = loadSettings();
// A session is singleplayer (the open world), a singleplayer world others may join
// (`?mp=COOP-37M2-QX9`, or `PVP-…`) or a multiplayer match (`?mp=TDM-37M2-QX9`).
// The old `?online=1` link joins team deathmatch on its seed.
const mpParam = params.get('mp');
const legacyOnline = params.get('online') === '1' && params.get('seed');
// An old link's seed can be any text: turned into the code it stands for, it names a match room.
const match = mpParam ? parseMatchRoom(cleanRoom(mpParam)) : legacyOnline ? parseMatchRoom(`TDM-${seedToString(seedFromString(params.get('seed')!))}`) : null;
const shared = mpParam && !match ? parseOpenRoom(cleanRoom(mpParam)) : null;
const session: 'single' | 'open' | 'multi' = match ? 'multi' : shared ? 'open' : 'single';
const seedParam = (match ?? shared)?.seed ?? params.get('seed');
const seed = seedParam ? seedFromString(seedParam) : randomSeed();
const q = params.get('quality');
if (q === 'low' || q === 'medium' || q === 'high') settings.quality = q;
// Own keys only: `?aircraft=constructor` must not pick up an inherited property.
const acParam = params.get('aircraft');
if (acParam && Object.hasOwn(VEHICLES, acParam) && !isAdminVehicle(acParam)) settings.aircraft = acParam;
const wxParam = params.get('weather');
if (wxParam && (wxParam === 'auto' || Object.hasOwn(WEATHER, wxParam))) settings.weather = wxParam;
const hourParam = Number(params.get('hour') ?? NaN);
if (params.get('hour') && Number.isFinite(hourParam) && hourParam >= 0 && hourParam <= 24) settings.hour = hourParam;
const autostart = params.get('autostart') === '1';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const debug = document.getElementById('hud') as HTMLElement;
const ui = document.getElementById('ui') as HTMLElement;
const menuRoot = document.getElementById('menu') as HTMLElement;
const titleRoot = document.getElementById('title') as HTMLElement;
const overlays = document.getElementById('overlays') as HTMLElement;
const loading = el('div', { class: 'loading glass' }, 'Generating world…');
document.body.append(loading);

const game = new Game({
  map: session === 'multi' ? 'arena' : 'open',
  open: shared ? { pvp: shared.pvp } : undefined,
  canvas,
  hud: debug,
  seed,
  quality: settings.quality,
  aircraft: settings.aircraft,
  bindings: settings.bindings,
  weather: settings.weather,
  hour: settings.hour,
});
game.engine.motionBlur = settings.motionBlur;
// A match on the battlefield: its mode from the room code.
if (match && game.world.arena) {
  game.startMatch(new Match(match.mode, game.world.arena));
}
const seedText = seedToString(seed);
/** The room code of this match or shared world. */
const roomCode = match ? matchRoom(match.mode, seedText) : shared ? openRoom({ pvp: shared.pvp, seed: seedText }) : '';

// ---- Audio --------------------------------------------------------------------
const audio = new FlightAudio();
audio.setVolume(settings.volume);
audio.setAircraft(game.aircraft, game.visual);
const unlock = () => audio.unlock();
// (On a phone only the end of a tap counts as one.)
for (const t of ['pointerdown', 'pointerup', 'click']) window.addEventListener(t, unlock);
window.addEventListener('keydown', unlock);
document.addEventListener('visibilitychange', () => audio.setMuted(document.hidden));
game.weather.onStrike = (d) => audio.thunder(d);
let lastImpacts = 0;
let wasDestroyed = false;
game.onSpawn = () => {
  audio.setAircraft(game.aircraft, game.visual);
  lastImpacts = game.sim.body.tel.impactCount;
  wasDestroyed = false;
  // Two thumbs have enough to do: on a phone a helicopter holds itself still when the joystick is let go.
  const b = game.sim.body;
  if (TOUCH && b instanceof Helicopter && !b.autohover.engaged) b.autohover.toggle();
};

game.onReshape = () => audio.setAircraft(game.aircraft, game.visual, true);
game.onShapeAsk = (_form, refused) => {
  if (!refused) return;
  combatHud.say(refused, 'warn');
  audio.tone(260, 0.05, 0.1, 'square');
};

/**
 * Reload on a given seed, keeping any other query parameters. With others here the map is fixed
 * by the room code: there `sameMatch` reloads into the same room (for new graphics), and nothing else does.
 */
function reload(seedStr: string, sameMatch = false): void {
  const p = new URLSearchParams(location.search);
  if (session !== 'single') {
    if (!sameMatch) return;
    // The saved quality applies, not one fixed in the link.
    p.delete('quality');
    p.delete('autostart');
    location.search = p.toString();
    return;
  }
  p.set('seed', seedStr);
  p.delete('autostart');
  location.search = p.toString();
}

const loadOf = (id: string): SpawnLoad => {
  const d = VEHICLES[id];
  const room = d.mass.maxTakeoff - d.mass.empty - d.mass.crew - d.fuel.capacity * settings.fuel;
  return { fuelFraction: settings.fuel, payload: Math.max(0, room * settings.payload) };
};

/** First key bound to each action, for on-screen hints. */
const keyLabels = (): Record<string, string> => {
  const out: Record<string, string> = {};
  if (TOUCH) {
    for (const a of Object.keys(settings.bindings) as Action[]) out[a] = TOUCH_NAMES[a] ?? '';
    if (game.kind === 'jet') out.autohoverToggle = 'Land';
    return out;
  }
  for (const [a, codes] of Object.entries(settings.bindings)) out[a] = codes.length ? keyLabel(codes[0]) : '—';
  return out;
};

// ---- Multiplayer ----------------------------------------------------------------------
// The relay address comes from the build (VITE_RELAY_URL), never from the page's URL, so a
// link cannot point the game at someone else's server. In development it defaults to a
// relay running on this machine (`npm run dev` in relay/).
const relayUrl: string = import.meta.env.VITE_RELAY_URL || (import.meta.env.DEV ? `ws://${location.hostname}:8787` : '');
let mp: Multiplayer | null = null;
let netNote = '';
let netNoteTimer = 0;

function goOnline(): void {
  if (!relayUrl || mp || session === 'single') return;
  mp = new Multiplayer(game, new NetClient(relayUrl, roomCode, cleanName(settings.callsign)));
  mp.onNotice = (text, kind) => combatHud.say(text, kind);
  mp.onChat = (p, text) => {
    audio.chatter(false);
    chat.add({ kind: !game.match ? 'player' : p.team === game.team ? 'friend' : 'enemy', name: p.name, text, who: `player ${p.id}`, at: () => overPlayer(p) });
  };
  chat.add({ kind: 'note', text: `Press ${keyLabels().chat} to chat with everyone here.` });
  // Auto-balance chose a side: start from that team's base.
  // Auto-balance picks only before the first spawn (Fly settles the team), so this is the menu's.
  mp.onTeam = () => {
    game.lastPad = game.findSpawn();
    menu.refreshPads();
  };
  game.onNet = (dt) => mp?.update(dt);
}

function goOffline(): void {
  mp?.dispose();
  mp = null;
  game.onNet = null;
  hud.minimap.pilots = [];
  pilotTags.hide();
}

function copyInvite(): void {
  const url = `${location.origin}${location.pathname}?mp=${encodeURIComponent(roomCode)}`;
  const done = (ok: boolean) => {
    netNote = ok ? 'Invite link copied' : url;
    netNoteTimer = ok ? 2.5 : 20;
  };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(url).then(() => done(true), () => done(false));
  else done(false);
}

/** Matches and shared worlds with players in them, from the relay's lobby list (`ws://host` → `http://host/lobbies`). */
async function listLobbies(): Promise<LobbyInfo[]> {
  if (!relayUrl) return [];
  const res = await fetch(`${relayUrl.replace(/^ws/i, 'http').replace(/\/$/, '')}/lobbies`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Lobby list: ${res.status}`);
  const list: unknown = await res.json();
  if (!Array.isArray(list)) return [];
  return list.filter(isLobbyInfo).map((l) => ({ ...l, room: cleanRoom(l.room), names: l.names.map(cleanName) })).filter((l) => parseMatchRoom(l.room) ?? parseOpenRoom(l.room));
}

/** Into a match or a shared world: its code fixes the rules and the map, so load that. */
function joinRoom(room: string): void {
  const m = parseMatchRoom(cleanRoom(room)), w = parseOpenRoom(cleanRoom(room));
  // Canonical spelling of the seed, so everyone typing a code lands in the same room.
  const same = (seed: string) => seedToString(seedFromString(seed));
  if (m) room = matchRoom(m.mode, same(m.seed));
  else if (w) room = openRoom({ pvp: w.pvp, seed: same(w.seed) });
  else return;
  location.search = new URLSearchParams({ mp: room }).toString();
}

function createMatch(mode: GameModeId): void {
  joinRoom(matchRoom(mode, seedToString(randomSeed())));
}

/** Back to the title: out of the match or shared world (a plain singleplayer load), or just the screen in singleplayer. */
function mainMenu(): void {
  if (session !== 'single') {
    goOffline();
    location.search = '';
    return;
  }
  openTitle();
}

const away = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m away` : `${(m / 1000).toFixed(1)} km away`);

function netStatusText(): string {
  if (netNoteTimer > 0) return netNote;
  if (!mp) return relayUrl ? 'Offline' : 'Multiplayer needs a relay server.';
  switch (mp.client.status) {
    case 'online': return `Online · ${mp.count} player${mp.count === 1 ? '' : 's'}`;
    case 'full': return `This ${shared ? 'world' : 'match'} is full (${ROOM_LIMIT} players)`;
    case 'offline': return 'Offline';
    default: return 'Connecting…';
  }
}

// ---- Menu, HUD, controls ------------------------------------------------------------
let menu: Menu;
let controls: ControlsOverlay;
let settingsSheet: SettingsOverlay;

/** True from pressing Fly until the hangar door is open and the flight begins. */
let launching = false;
/** Fades out the door's sound when the door is cut short. */
let quietDoor: (() => void) | null = null;

function startFlying(): void {
  launching = false;
  game.setMode('fly');
  menu.close();
  tilt.centre(seconds());
  ui.classList.add('on');
  canvas.focus();
  captureMouse();
}

/** Fly from the menu: the hangar door rolls open first (a click or Enter skips it). */
function launch(): void {
  menu.close();
  launching = true;
  readyPhone();
  // Capture the mouse now, while the Fly click still counts as a user gesture.
  captureMouse();
  game.hangar.launch(() => {
    quietDoor = null;
    if (launching) startFlying();
  });
  // Reduced motion skips the door entirely, and with it the sound.
  if (game.hangar.launching) quietDoor = audio.hangarDoor(DOOR_DELAY, DOOR_TRAVEL);
}

/** A click or Enter during the door: cut its sound and go straight to the flight. */
function skipLaunch(): void {
  quietDoor?.();
  quietDoor = null;
  game.hangar.skip();
}

/** The hangar behind the menus: stop flying, free the mouse. */
function toBackdrop(): void {
  launching = false;
  quietDoor?.();
  quietDoor = null;
  game.hangar.reset();
  releaseMouse();
  chat.close();
  ui.classList.remove('on');
}

function openMenu(): void {
  const resumable = game.mode === 'fly' && game.flightTime > 0 && !game.sim.body.destroyed;
  toBackdrop();
  title.close();
  game.setMode('menu');
  menu.open(resumable);
}

function openTitle(): void {
  toBackdrop();
  menu.close();
  game.setMode('menu');
  title.open();
}

menu = new Menu(menuRoot, {
  seed,
  session,
  squads: !match || SquadMatch.in(match),
  matchName: match ? `${GAME_MODES[match.mode].name} · ${roomCode}` : shared ? `${shared.pvp ? 'PvP' : 'Co-op'} · ${roomCode}` : undefined,
  rule: shared ? (shared.pvp ? PVP_RULE.on : PVP_RULE.off) : undefined,
  players: () => (mp ? [...mp.peers.values()].map((p) => ({
    name: p.name,
    meta: !p.shown ? 'In the menu' : game.mode !== 'fly' ? VEHICLES[p.vehicle]?.name ?? 'Out there' : away(Math.hypot(p.x - game.sim.body.pos.x, p.z - game.sim.body.pos.z)),
  })) : []),
  mainMenu,
  settings,
  starts: (kind) => game.starts(kind),
  preview: (id, start) => {
    game.nukeLoaded = settings.nuke && settings.nukeLoaded;
    game.lastLoad = loadOf(id);
    // Behind the menu every vehicle sits in the hangar; only the choice matters here.
    game.spawn(VEHICLES[id], start ?? game.findSpawn(kindOf(VEHICLES[id])), 0, 0, loadOf(id));
    game.setMode('menu');
  },
  fly: (id, start) => {
    game.nukeLoaded = settings.nuke && settings.nukeLoaded;
    game.lastLoad = loadOf(id);
    // In a match the team decides the base: settle it before the first spawn.
    mp?.ensureTeam();
    game.deploy(VEHICLES[id], start ?? game.findSpawn(kindOf(VEHICLES[id])));
    launch();
  },
  resume: () => {
    readyPhone();
    startFlying();
  },
  reseed: (text) => reload(text && text.trim() ? text.trim() : seedToString(randomSeed())),
  setQuality: (quality: QualityName) => {
    settings.quality = quality;
    saveSettings(settings);
    // Terrain resolution and antialiasing are fixed at start-up: reload on the same seed.
    reload(seedText, true);
  },
  openControls: () => controls.open(),
  saveSettings: () => {
    game.engine.motionBlur = settings.motionBlur;
    saveSettings(settings);
  },
  setTilt: async (on) => {
    if (on && !(await startTilt())) return false;
    settings.tilt = on;
    saveSettings(settings);
    return true;
  },
  setWeather: (id) => game.weather.setMode(id, true),
  setHour: (h) => game.weather.setHour(h < 0 ? DAY_CYCLE.defaultHour : h),
  setVolume: (v) => {
    audio.setVolume(v);
    saveSettings(settings);
  },
  copyInvite: () => copyInvite(),
  room: roomCode,
  teams: session === 'multi' ? {
    counts: () => mp?.teamCounts() ?? [game.team === 0 ? 1 : 0, game.team === 1 ? 1 : 0],
    current: () => game.team,
    pick: (t: Team) => {
      if (mp) mp.setTeam(t);
      else game.team = t;
      // The next start is at the new team's base.
      game.lastPad = game.findSpawn();
      menu.refreshPads();
    },
  } : undefined,
  setCallsign: () => {
    if (!mp) return;
    // Reconnecting under the new name keeps the side already chosen.
    const picked = mp.teamPicked;
    goOffline();
    goOnline();
    if (picked && game.match) mp?.setTeam(game.team);
  },
});

const title = new TitleScreen(titleRoot, {
  settings,
  saveSettings: () => saveSettings(settings),
  netAvailable: !!relayUrl,
  singleplayer: () => openMenu(),
  shareWorld: (pvp) => joinRoom(openRoom({ pvp, seed: seedText })),
  openSettings: () => settingsSheet.open(),
  openControls: () => controls.open(),
  listLobbies,
  joinRoom,
  createMatch,
});

const hud = new Hud(ui, game.world, game.pool, (x, z, r) => game.helipads(x, z, r), {
  respawn: () => game.respawn(),
  menu: () => openMenu(),
  keys: keyLabels,
});

const combatHud = new CombatHud(ui, hud.pills);
const footHud = new FootHud(ui);
const nukeHud = new NukeHud(ui, combatHud.top);
/** Whose nuclear bomb it is. */
const nukeOwner = (by: number, mine: boolean) => {
  const p = mp?.peers.get(by);
  return { name: mine ? 'yours' : p?.name ?? 'dropped by a pilot who has left', friend: mine || (!!p && game.friend(p.team)) };
};
game.foot.say = (text, tone) => combatHud.say(text, tone);
game.drones.say = (text, tone) => combatHud.say(text, tone);
/** Where a player is (this one or another), for flags carried in capture the flag. */
const carrierAt = (id: number) => {
  if (mp && id === mp.client.id) return game.sim.body.pos;
  const p = mp?.peers.get(id);
  return p && p.shown ? p : null;
};
const matchHud = game.match ? new MatchHud(ui) : null;
/** Where the gun really points (turrets lag the sight), and the gunner's sight optics. */
const barrelMark = el('div', { class: 'barrel-mark', 'aria-hidden': 'true' });
const sightOverlay = el('div', { class: 'sight-overlay', 'aria-hidden': 'true' });
ui.append(sightOverlay, barrelMark);
/** The gunship's sensor view: its symbology over the picture. */
const sensorOverlay = new SensorOverlay(ui);
const droneOverlay = new DroneOverlay(ui);
const matchView = game.match ? new MatchView(game.engine, game.match, (x, z) => game.env.ground(x, z), carrierAt) : null;
if (game.world.arena) hud.minimap.bounds = game.world.arena.half;
const pilotTags = new PilotTags(ui);

// ---- Chat -------------------------------------------------------------------------------
const chat = new Chat(ui, {
  send: (text) => sayInChat(text),
  onOpenChange: (open) => {
    game.gunHeld = game.missileHeld = false;
    game.sim.actions.releaseAll();
    if (!open) canvas.focus();
  },
});
const chatNote = (text: string) => chat.add({ kind: 'note', text });

game.input.first = (code) => {
  if (!settings.bindings.chat.includes(code)) return false;
  if (game.mode !== 'fly' || controls.isOpen || fireMap.isOpen || settingsSheet.isOpen) return true;
  if (mp) chat.open();
  else chatNote('Chat is for multiplayer and shared worlds: nobody else is here to read it.');
  return true;
};

/** What was typed: a message for everyone, or /mute and /unmute with a name. */
function sayInChat(text: string): void {
  if (!mp) return;
  const order = /^\/(mute|unmute)\b\s*(.*)$/i.exec(text);
  if (order) {
    const who = order[2].trim().toLowerCase(), p = [...mp.peers.values()].find((o) => o.name.toLowerCase() === who);
    if (order[1].toLowerCase() === 'unmute') chatNote(mp.muted.delete(who) ? `You will see messages from ${p?.name ?? order[2].trim()} again.` : 'Nobody muted has that name.');
    else if (!p) chatNote('Nobody here has that name. Type /mute and then the name.');
    else {
      mp.muted.add(who);
      chatNote(`${p.name} is muted. /unmute ${p.name} undoes it.`);
    }
    return;
  }
  const why = mp.say(text);
  if (why) chatNote(why === 'fast' ? 'Too many messages at once. Wait a moment.' : 'Not connected: nobody got that message.');
  else chat.add({ kind: 'me', name: mp.client.name, text });
}

/** Over the head of a player who can be seen, above their name; and over a squad close by. */
function overPlayer(p: Peer): { x: number; y: number; z: number } | null {
  if (mp?.peers.get(p.id) !== p || p.destroyed || !noticed(p) || p.id === game.foot.riding) return null;
  const w = game.rig.world;
  return Math.hypot(p.x - w.x, p.y - w.y, p.z - w.z) < CHAT_RANGE ? { x: p.x, y: p.y + (p.kind === 'foot' ? 1.4 : 7), z: p.z } : null;
}
function overSquad(id: number): { x: number; y: number; z: number } | null {
  const q = game.squads.get(id), w = game.rig.world;
  const m = q && !q.ride ? q.soldiers.find((_, k) => present(q) & (1 << k)) : null;
  return m && Math.hypot(m.x - w.x, m.y - w.y, m.z - w.z) < CHAT_RANGE ? { x: m.x, y: m.y + 2.1, z: m.z } : null;
}
/** Bubbles show over speakers this close, m. */
const CHAT_RANGE = 400;
let netTimer = 0;
let startsBeside = '';
const projV = new THREE.Vector3();
const camDir = new THREE.Vector3();
/** World point → screen pixels. */
const project = (x: number, y: number, z: number) => {
  const o = game.engine.origin;
  const cam = game.engine.camera;
  // In front means negative view-space z: NDC z can't tell with the reversed depth buffer.
  projV.set(x - o.x, y, z - o.z).applyMatrix4(cam.matrixWorldInverse);
  const front = projV.z < 0;
  projV.applyMatrix4(cam.projectionMatrix);
  return { x: ((projV.x + 1) / 2) * window.innerWidth, y: ((1 - projV.y) / 2) * window.innerHeight, front };
};
let beepTimer = 0;
/** Falling bombs that have already whistled. */
const whistled = new WeakSet<object>();
let crackTimer = 0;
let impactTimer = 0;
let rifleTimer = 0;
let mapTimer = 0;
/** Blasts heard lately, so that one bang is played once. */
const blastLog = new BlastLog();
let audioClock = 0;

/** Soldiers through the door so far, for the sound of each. */
let boots = 0;

/** Sounds for this frame's shooting and blasts. */
function combatAudio(dt: number): void {
  const h = game.sim.body, c = game.combat;
  /** Where the player hears from: the vehicle, or the drone they are flying. */
  const ear = game.drones.at ?? h.pos;
  const gun = c.loadout.gun, cam = game.engine.camera;
  /** Which side of the listener a point is on, -1 (left) to 1. */
  const side = (x: number, y: number, z: number): number => {
    const m = cam.matrixWorld.elements, w = game.rig.world, dx = x - w.x, dy = y - w.y, dz = z - w.z;
    return (dx * m[0] + dy * m[1] + dz * m[2]) / Math.max(1, Math.hypot(dx, dy, dz));
  };
  crackTimer -= dt;
  impactTimer -= dt;
  rifleTimer -= dt;
  audioClock += dt;
  const blasts: Blast[] = [];
  // Our own hull being struck is heard from the inside (`playerHit`), not as a round landing nearby too.
  const struck = game.combatEvents.some((e) => e.type === 'playerHit');
  for (const e of game.combatEvents) {
    const dist = 'x' in e ? Math.hypot(e.x - ear.x, e.y - ear.y, e.z - ear.z) : 0;
    const pan = 'x' in e ? side(e.x, e.y, e.z) : 0;
    switch (e.type) {
      case 'gunFire': if (gun) audio.gunShot(gun.caliber, gun.rate); break;
      case 'missileLaunch': if (!e.enemy && !e.remote && c.hands) break; audio.missileLaunch(e.enemy || !!e.remote, dist, pan); break;
      case 'cannonFire': audio.cannonShot(e.remote ? Math.max(12, dist) : 0, pan); break;
      case 'batteryFire': audio.batteryShot(e.size, c.loadout.battery?.[e.gun]?.rate ?? 1); break;
      case 'impact':
        if (struck && !e.player && dist < 9) break;
        if (e.shell) {
          // A shell that bursts is heard as its blast; one that does not strikes with a crack and a thud.
          if (!game.combatEvents.some((b) => b.type === 'explosion' && Math.hypot(b.x - e.x, b.y - e.y, b.z - e.z) < 6)) audio.shellImpact(dist, e.hit ? 'steel' : e.wall ? 'stone' : 'dirt', pan);
        } else if (!e.water && !e.soft && impactTimer <= 0 && dist < 260) {
          audio.bulletImpact(dist, e.hit ? 'steel' : e.wall ? 'stone' : 'dirt', pan);
          impactTimer = 0.03;
        }
        break;
      case 'enemyFire':
        if (e.kind === Owner.Rifle) {
          // A whole squad firing at once is a rattle, not every round of it.
          if (rifleTimer <= 0 && e.dist < 1300) {
            audio.rifleShot(e.dist, pan);
            rifleTimer = 0.045;
          }
        } else audio.enemyShot(e.dist, e.kind === Owner.Aaa, pan); break;
      case 'rocketFire': audio.missileLaunch(true, dist, pan); break;
      case 'handFire': audio.handShot(e.arm.look); break;
      case 'reload': audio.reload(e.arm.look, e.time, e.dry); break;
      case 'draw': audio.handling(false); break;
      case 'toss': audio.grenade('throw'); break;
      case 'clink': audio.grenade('clink', dist, pan); break;
      case 'smokeOut': audio.grenade('hiss', dist, pan); break;
      case 'noLock':
        audio.handling(true);
        combatHud.say('No lock · hold the sight on an aircraft', 'warn');
        break;
      case 'flare': if (!e.remote) audio.flarePop(); break;
      case 'explosion': blasts.push(e); break;
      case 'partDestroyed': blasts.push({ x: e.x, y: e.y, z: e.z, size: e.size + 0.5 }); break;
      case 'compoundDestroyed': {
        const at = e.compound.site;
        blasts.push({ x: at.x, y: game.env.ground(at.x, at.z), z: at.z, size: 4.5 });
        break;
      }
      case 'flak': blasts.push({ x: e.x, y: e.y, z: e.z, size: 0.35 }); break;
      case 'nearMiss':
        if (crackTimer <= 0) {
          audio.crack();
          crackTimer = 0.06;
        }
        break;
      case 'playerHit':
        audio.ping(e.missile);
        if (e.missile) blasts.push({ x: ear.x, y: ear.y, z: ear.z, size: 1.3 });
        break;
      case 'hitConfirm': if (e.kill) audio.kill(); break;
      case 'locked': audio.chime([1760, 1760], 0.07, 0.06); break;
      case 'empty':
        if (c.hands) audio.handling(true);
        else audio.empty();
        break;
      default: break;
    }
  }
  for (const b of blastLog.heard(audioClock, blasts)) audio.boom(Math.hypot(b.x - ear.x, b.y - ear.y, b.z - ear.z), b.size, side(b.x, b.y, b.z));
  // The nuclear bomb is heard from where the camera is: the shock comes to it, wherever the player lies.
  audio.siren(game.mode === 'fly' && !game.paused && !!game.nukes.bomb && game.nukes.bomb.fall.age > 1.2);
  for (const e of game.nukeEvents) {
    const w = game.rig.world, off = (p: { x: number; y: number; z: number }) => Math.hypot(p.x - w.x, p.y - w.y, p.z - w.z);
    if (e.type === 'release') {
      if (e.bomb.mine) audio.nukeRelease();
    } else if (e.type === 'chute') audio.nukeChute(off(e.bomb.fall));
    else if (e.type === 'burst') audio.nukeFlash(off(e.blast), Math.max(0, shockTime(off(e.blast)) - e.blast.t));
    else if (e.type === 'shock') audio.nukeShock(e.r);
    else if (e.type === 'defused') audio.boom(off(e.bomb.fall), 2);
  }
  for (const e of game.transportEvents) {
    const line = squadLine(e);
    if (line) {
      const id = 'squad' in e ? e.squad : 0;
      audio.chatter(true);
      chat.add({ kind: 'squad', name: 'Squad', text: line, who: `squad ${id}`, at: () => overSquad(id) });
    }
    if (e.type === 'captured' || e.type === 'delivered') audio.chime([660, 880, 1320], 0.1, 0.05);
    else if (e.type === 'healed') audio.chime([990], 0.08, 0.04);
    else if (e.type === 'refused') audio.tone(260, 0.05, 0.1, 'square');
  }
  // Boots on the floor and on the way out, one soldier at a time.
  const going = game.transport.status.moving, through = going ? going.done : 0;
  if (through > boots) audio.boots(going!.rope);
  boots = through;
  for (const e of game.buildingEvents) {
    if ((e.type !== 'collapsed' && e.type !== 'sheared') || e.quiet) continue;
    const b = e.b, y = b.base;
    audio.collapse(Math.hypot(b.x - ear.x, y - ear.y, b.z - ear.z), Math.min(1, b.height / (e.type === 'collapsed' ? 45 : 80)), side(b.x, y, b.z));
  }
  const knocks = game.wreckHits;
  for (const k of knocks) audio.wreckHit(Math.hypot(k.x - game.rig.world.x, k.y - game.rig.world.y, k.z - game.rig.world.z), k.speed, k.size, side(k.x, k.y, k.z));
  knocks.length = 0;
  // Bombs coming down near the aircraft (anyone's, a bomber's own stick included) whistle over their last seconds.
  if (game.mode === 'fly' && !game.paused) {
    for (const b of c.bullets) {
      if (!b.bomb || b.bomblet || whistled.has(b)) continue;
      const g = c.surface(b.x, b.z, 40), above = b.y - g;
      if (above <= 0) continue;
      const fall = (b.vy + Math.sqrt(b.vy * b.vy + 2 * 9.81 * above)) / 9.81;
      if (fall > 3.6) continue;
      whistled.add(b);
      const d = Math.hypot(b.x + b.vx * fall - ear.x, g - ear.y, b.z + b.vz * fall - ear.z);
      audio.whistle(fall, d, b.size ?? 3);
    }
  }
  // Drones: the one being flown, or the nearest of anyone's within earshot.
  {
    const mine = game.drones.at;
    let level = 0, effort = 0.6, pan = 0, far = 0;
    if (game.mode === 'fly' && !game.paused) {
      if (mine) level = game.drones.effort > 0 ? 0.75 : 0;
      if (mine) effort = game.drones.effort;
      else for (const m of c.missiles) {
        if (!m.theirs) continue;
        const d = Math.hypot(m.x - game.rig.world.x, m.y - game.rig.world.y, m.z - game.rig.world.z), k = Math.max(0, 1 - d / 320) ** 2;
        if (k <= level) continue;
        level = k;
        effort = 0.5 + 0.4 * Math.min(1, m.speed / 40);
        pan = side(m.x, m.y, m.z);
        far = d / 320;
      }
    }
    audio.drone(level, effort, pan, far);
  }
  // Warning tones: fast for a missile in the air, slow for a radar lock.
  beepTimer -= dt;
  if (game.mode === 'fly' && !h.destroyed && !game.paused && beepTimer <= 0) {
    if (c.incoming > 0) {
      audio.tone(1250, 0.07, 0.07, 'square');
      beepTimer = 0.16;
    } else if (c.samLocking) {
      audio.tone(880, 0.12, 0.05, 'square');
      beepTimer = 0.7;
    }
  }
}

/** What the jet and ground-vehicle instruments show. */
function vehicleInstruments() {
  const b = game.sim.body, c = game.combat;
  if (b instanceof Jet) {
    return {
      throttle: b.throttle, afterburner: b.afterburner, gearDown: b.gearDown, gearPos: b.gearPos, airbrake: b.airbrakeOut,
      fbwOff: !b.fbwOn, aoa: b.alpha, mach: b.mach, stall: !b.tel.onGround && Math.abs(b.alpha) > (b.data.wing.alphaStall * Math.PI) / 180 && b.tel.airspeed > 20,
    };
  }
  if (b instanceof GroundVehicle) {
    const C = c.loadout.cannon;
    return {
      throttle: b.throttle, turretYaw: b.turretYaw,
      water: b.afloat ? 'afloat' as const : !b.data.swim && b.wet > 0.3 ? 'deep' as const : null,
      reload: C ? c.reloading / C.reload : 0,
      shell: c.loadout.missile?.guidance === 'drone' ? 'Aerial' : C ? C.shells[c.shell].name : c.loadout.artillery ? 'Rockets' : isAdminVehicle(game.aircraft.id) ? 'Miniguns' : c.loadout.gun?.name,
      shellsLeft: C ? `${c.shellsLeft[c.shell]} left` : c.loadout.artillery ? `${c.rocketsLeft} + ${c.heavyLeft}` : c.loadout.gun ? `${c.gunAmmo}` : `${c.missilesLeft} ${c.loadout.missile?.guidance === 'drone' ? 'drones' : 'msl'}`,
    };
  }
  return undefined;
}

/** Seconds more to warn that the truck is being hit while its driver flies a drone. */
let truckHit = 0;

/** Warning pills for the HUD. */
function combatPills(): [string, string][] {
  const c = game.combat, k = keyLabels();
  const out: [string, string][] = [];
  if (c.incoming > 0) out.push(['warning blink', c.loadout.autoDispense ? 'Missile · flares auto' : `Missile · ${k.flares} flares`]);
  else if (c.samLocking) out.push(['caution', 'SAM radar lock']);
  if (c.threats.length > 0 && c.incoming === 0) out.push(['caution', 'Under fire']);
  const work = game.kind === 'foot' ? (TOUCH ? game.aid.text : null) : game.workshop.text ?? game.aid.text;
  if (work) out.push(['info', work]);
  const uav = game.drones.picture;
  if (uav && truckHit > 0) out.push(['warning blink', 'Truck under attack']);
  if (uav && !uav.ending && uav.signal < 0.35) out.push(['caution', 'Weak signal · turn back']);
  if (game.radarLock) out.push(['info', 'Radar tracking']);
  return out;
}

controls = new ControlsOverlay(overlays, {
  bindings: () => settings.bindings,
  setBindings: (b: Record<Action, string[]>) => {
    settings.bindings = b;
    saveSettings(settings);
    game.setBindings(b);
  },
  capture: (fn) => (game.input.capture = fn),
  playing: () => (game.mode === 'fly' ? kindOf(game.aircraft) : null),
  osprey: () => !!settings.admin,
  onOpenChange: (open) => {
    if (open) releaseMouse();
    else if (game.mode === 'fly') captureMouse();
    game.paused = open;
    game.sim.actions.releaseAll();
  },
});

settingsSheet = new SettingsOverlay(overlays, {
  build: () => menu.settingsPanel(),
  onOpenChange: () => game.sim.actions.releaseAll(),
});

/** Rocket artillery: the whole map, to pick targets and call fire missions. */
const fireMap = new FireMap(overlays, {
  map: new Minimap(game.world, game.pool, (x, z, r) => game.helipads(x, z, r), 600),
  combat: game.combat,
  self: () => ({ x: game.sim.body.pos.x, z: game.sim.body.pos.z, heading: game.sim.body.att.heading }),
  laid: () => game.artyLaid,
  bounds: game.world.arena ? game.world.arena.half : 0,
  markers: (m) => {
    m.compounds = hud.minimap.compounds;
    m.supplies = hud.minimap.supplies;
    m.pilots = hud.minimap.pilots;
    m.objectives = hud.minimap.objectives;
    m.rescue = hud.minimap.rescue;
    m.squads = hud.minimap.squads;
    m.zero = hud.minimap.zero;
  },
  onOpenChange: (open) => {
    if (open) releaseMouse();
    else if (game.mode === 'fly') captureMouse();
    game.gunHeld = game.missileHeld = false;
  },
});
const hasArtillery = () => !!game.combat.loadout.artillery;
// The fire buttons open the map; with it open they fire (rockets, or the heavy missile).
game.onArtyMap = (kind) => (fireMap.isOpen ? fireMap.fire(kind) : fireMap.open());

game.onAction = (a) => {
  if (a === 'pause') {
    if (controls.isOpen) controls.close();
    else if (fireMap.isOpen) fireMap.close();
    else if (settingsSheet.isOpen) settingsSheet.close();
    else if (title.isOpen) return;
    else if (menu.isOpen) {
      if (game.flightTime > 0 && !game.sim.body.destroyed) startFlying();
    } else openMenu();
  } else if (a === 'toggleControls') controls.toggle();
  else if (a === 'toggleMap') {
    if (hasArtillery() && game.mode === 'fly') fireMap.toggle();
    else hud.minimap.cycleZoom();
  }
  // V is also fly-by-wire in the F-22, where it does not recentre the view.
  else if (a === 'freeLook' && !(game.sim.body instanceof Jet && game.sim.body.data.handling.fbwToggle)) game.rig.recenter();
};

/** Everyone's name shows, but an enemy on foot has to be close and in plain view. */
const noticed = (p: Peer): boolean => {
  if (!p.shown) return false;
  if (p.kind !== 'foot' || game.friend(p.team)) return true;
  const w = game.rig.world;
  return Math.hypot(p.x - w.x, p.y - w.y, p.z - w.z) < 180 && game.combat.sight(w.x, w.y, w.z, p.x, p.y + 0.5, p.z);
};

// ---- Phones and tablets -----------------------------------------------------------------

/** How the device is held, when it steers. */
const tilt = new Tilt();
const seconds = () => performance.now() / 1000;
let tiltOn = false;

/** Ask for the motion sensors (an iPhone asks the player, and only on a tap) and start reading them. */
async function startTilt(): Promise<boolean> {
  if (!(await askMotion())) return false;
  if (!tiltOn) window.addEventListener('deviceorientation', (e) => tilt.sample(e.beta, e.gamma, screenTurned(), seconds()));
  tiltOn = true;
  return true;
}

/** On the tap that starts a flight: the sensors again (a new page has to ask anew), and on Android the whole screen, held sideways. */
function readyPhone(): void {
  if (!TOUCH) return;
  if (settings.tilt && !tiltOn) void startTilt();
  // Flying by tilt touches nothing for minutes on end: the screen stays lit.
  navigator.wakeLock?.request('screen').catch(() => {});
  if (!/Android/.test(navigator.userAgent) || document.fullscreenElement) return;
  const side = screen.orientation as unknown as { lock?: (o: string) => Promise<void> };
  document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).then(() => side.lock?.('landscape')).catch(() => {});
}

const touch = TOUCH ? new TouchControls(titleRoot, {
  press: (a) => game.sim.press(a),
  look: (dx, dy) => game.rig.lookBy(dx, dy),
  chat: () => chat.open(),
  level: () => tilt.centre(seconds()),
  onLayout: (l) => {
    hud.minimap.resize(Math.round(l.map.w));
    const set = (k: string, v: number) => ui.style.setProperty(k, `${Math.round(v)}px`);
    set('--map-x', l.map.x);
    set('--map-y', l.map.y);
    set('--top', l.top);
    set('--words-x', l.words.x);
    set('--words-y', l.words.y);
    set('--words-w', l.words.w);
  },
}) : null;
if (TOUCH) {
  document.documentElement.classList.add('touch');
  // A phone settles on its new size a moment after it has turned.
  window.addEventListener('orientationchange', () => setTimeout(() => window.dispatchEvent(new Event('resize')), 350));
  // Pinching is for the map, not the page.
  for (const t of ['gesturestart', 'gesturechange']) document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
  // Put away in flight: alone, the world waits behind the menu.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && session === 'single' && game.mode === 'fly' && !game.sim.body.destroyed) openMenu();
  });
}

const percent = (v: number) => `${Math.round(v * 100)}%`;

/** The touch controls for this moment: which buttons, what they say, and what the instruments read. */
function updateTouch(dt: number): void {
  if (!touch) return;
  game.sim.actions.touch = touch.input;
  const h = game.sim.body, t = h.tel, c = game.combat, L = c.loadout, H = c.hands, drone = game.drones.on, kind = game.kind;
  const scene = { kind, loadout: L, drone, fbw: h instanceof Jet && !!h.data.handling.fbwToggle, shapes: !!game.sim.shape, chat: !!mp };
  const on = game.mode === 'fly' && !h.destroyed && !game.paused && !chat.isOpen && !controls.isOpen && !fireMap.isOpen && !settingsSheet.isOpen;
  const now = seconds(), air = flies(scene) && !drone;
  const lean = settings.tilt && air ? tilt.read(now) : null;
  // A jet that lands or circles by itself gives the controls back at the least movement: not to a tilt.
  const alone = h instanceof Jet && (h.autoland.engaged || h.orbit.engaged);
  const notes: Partial<Record<Action, string>> = {}, lit = new Set<Action>(), prompts: TouchButton[] = [];
  const readout: [string, string, boolean?][] = [], health: [string, string, boolean?] = ['Health', percent(Math.max(0, t.health)), t.health < 0.4];
  if (H && game.foot.body) {
    const b = game.foot.body, mag = H.mags[H.i], spare = H.spares[H.i];
    notes.fireGun = `${mag}`;
    notes.switchAmmo = H.arm.short;
    notes.fireMissile = `${H.bag[0]}`;
    notes.flares = `${H.bag[1]}`;
    if (b.kneeling) lit.add('autohoverToggle');
    if (game.foot.aim > 0.5) lit.add('yawLeft');
    if (c.lock.locked) lit.add('fireGun');
    readout.push(['Health', percent(Math.max(0, b.health)), b.health < 0.4], [H.arm.name, H.reloading > 0 ? 'Loading' : `${mag} / ${spare}`, mag <= H.arm.mag * 0.2], ['Breath', percent(b.stamina)]);
    const at = game.foot.riding ? 'Get out' : game.foot.offer?.text;
    if (at) prompts.push({ action: 'getInOut', label: at });
  } else {
    const gun = L.cannon ? c.shellsLeft[c.shell] : L.battery ? c.batteryAmmo[c.gunSel] : L.gun ? c.gunAmmo : L.missile ? c.missilesLeft : undefined;
    if (gun !== undefined && !drone) notes.fireGun = `${gun}`;
    if (!drone) notes.fireMissile = L.cannon ? `${c.gunAmmo}` : L.battery || !L.missile ? '' : L.missile.infinite ? '∞' : `${c.missilesLeft}`;
    notes.flares = `${c.flaresLeft}`;
    notes.dropBomb = `${c.bombsLeft}`;
    notes.switchAmmo = L.cannon ? L.cannon.shells[c.shell].short : L.battery ? L.battery[c.gunSel].short : c.bomb?.short ?? '';
    if (c.lock.locked) lit.add('fireMissile');
    if (h.autohover.engaged) lit.add('autohoverToggle');
    if (game.landingLightOn) lit.add('landingLight');
    if (h.brake) lit.add('wheelBrake');
    if (h instanceof Jet && h.gearDown) lit.add('gearToggle');
    if (h.engine === 'running') lit.add('engineToggle');
    const fuel: [string, string, boolean] = ['Fuel', percent(t.fuelFraction), t.fuelFraction < 0.12];
    if (drone) readout.push(['Truck', percent(Math.max(0, t.health)), t.health < 0.4]);
    else if (kind === 'ground') readout.push(['km/h', `${Math.round(t.groundSpeed * 3.6)}`], fuel, health);
    else readout.push(['knots', `${Math.round(t.airspeed / KTS)}`], ['Height m', `${t.onGround ? 0 : Math.round(Math.max(0, t.radarAlt))}`, !t.onGround && t.radarAlt < 25 && t.verticalSpeed < -4], h instanceof Jet ? ['Power', percent(h.throttle)] : ['Lift', percent(t.collective)], fuel, health);
    if (!drone) {
      if (h.engine === 'off' && kind !== 'ground') prompts.push({ action: 'engineToggle', label: 'Start engine' });
      if (h.engine === 'running' && h.brake && t.onGround && kind !== 'heli') prompts.push({ action: 'wheelBrake', label: 'Release brake' });
      if (game.transport.status.press) prompts.push({ action: 'troops', label: 'Squad' });
      if (game.foot.canLeave && t.groundSpeed < 0.5) prompts.push({ action: 'getInOut', label: 'Get out' });
    }
  }
  if (game.nightVision) lit.add('nightVision');
  touch.update({
    on, scene, notes, lit, prompts, readout,
    tilt: lean && (alone ? { roll: 0, pitch: 0 } : tiltStick(lean, h.att, kind === 'jet')),
    leverText: drone ? 'Up, down' : kind === 'jet' ? 'Power, rudder' : 'Climb, turn',
  }, dt);
}

let footfalls = 0;
/** The display and sounds of someone on foot. */
function updateFoot(): void {
  const b = game.foot.body, c = game.combat, H = c.hands;
  footHud.show(!!b && !!H, !!game.foot.riding);
  footHud.leave(game.foot.canLeave ? keyLabels().getInOut : null);
  if (!b || !H) return;
  if (b.steps !== footfalls) {
    if (b.steps > footfalls && !game.paused && !game.foot.riding) audio.footstep(b.swimming ? 'water' : b.tel.surfaceKind === SurfaceKind.Terrain ? 'soft' : 'hard', b.sprinting);
    footfalls = b.steps;
  }
  const aimed = game.foot.aim > 0.6, p = c.player, L = c.lock;
  footHud.update({
    hands: H, health: b.health, stamina: b.stamina, kneel: b.kneel, aim: game.foot.aim, spread: p ? c.spread(p, aimed) : 0, fov: (game.engine.camera.fov * Math.PI) / 180,
    range: c.aim.dist, onTarget: c.aim.enemy, lock: L.locked ? 1 : L.progress, locked: L.locked, swimming: b.swimming, prompt: game.foot.riding ? 'Get out' : game.foot.offer?.text ?? null, keys: keyLabels(),
    alive: !b.destroyed, resting: game.foot.held(b.pos.x, b.pos.z), aid: game.aid.text,
  });
}

game.onFrame = (dt) => {
  updateTouch(dt);
  loading.classList.toggle('on', !game.ready);
  if (fireMap.isOpen) {
    if (game.mode !== 'fly' || !hasArtillery() || game.sim.body.destroyed) fireMap.close();
    else fireMap.render();
  }
  game.rig.looking = mouseLooking() || dragging || !!touch?.looking;
  truckHit = game.combatEvents.some((e) => e.type === 'playerHit') ? 4 : truckHit - dt;
  const h = game.sim.body, t = h.tel, W = game.weather;
  // Free the cursor for the crash banner's buttons.
  if (h.destroyed && mouseCaptured()) releaseMouse();
  const flying = game.mode === 'fly';
  if (flying) {
    hud.update({
      tel: t,
      aircraft: game.aircraft,
      engine: h.engine,
      autohoverEngaged: h.autohover.engaged,
      autohoverActive: h.autohover.active,
      autolandStatus: h instanceof Jet && h.autoland.engaged ? h.autoland.status : h instanceof Jet && h.orbit.engaged ? h.orbit.status : undefined,
      destroyed: h.destroyed,
      destroyedReason: h.destroyedReason,
      shape: game.sim.shape ? { form: game.sim.shape.form, body: game.sim.shape.bodyForm, progress: game.sim.shape.joints.progress(game.sim.shape.form) } : null,
      brake: h.brake,
      x: h.pos.x,
      z: h.pos.z,
      lastPad: game.lastPad,
      hour: W.hour,
      weather: W.label,
      weatherId: W.target,
      weatherLeaving: W.leaving,
      daylight: game.sky.daylight,
      nightVision: game.nightVision,
      windX: W.windX,
      windZ: W.windZ,
      turbulence: W.areaTurbulence + W.cur.gust,
      seed: seedText,
      mouseLook: mouseLooking(),
      combat: combatPills(),
      vehicle: vehicleInstruments(),
      drone: game.drones.on ? 'flying' : game.combat.loadout.missile?.guidance === 'drone' ? 'ready' : undefined,
    }, dt);
    updateFoot();
    const cam = game.engine.camera;
    cam.getWorldDirection(camDir);
    const fl = Math.hypot(camDir.x, camDir.z) || 1;
    combatHud.update({
      combat: game.combat,
      events: game.combatEvents,
      project,
      aimNdcX: game.aimNdcX,
      aimNdcY: game.aimNdcY,
      camFx: camDir.x / fl,
      camFz: camDir.z / fl,
      x: h.pos.x, y: h.pos.y, z: h.pos.z,
      flash: game.combatView.screenFlash,
      alive: !h.destroyed,
      keys: keyLabels(),
      supply: game.supply.status,
      supplyEvents: game.supplyEvents,
      troops: game.transport.status,
      troopEvents: game.transportEvents,
      foes: game.spotting.seen,
      rescue: game.rescues.status.call,
      taking: game.holds.near(h.pos.x, h.pos.z, 1500),
      held: game.holds.count,
      kind: game.kind,
    }, dt);
    {
      const bm = game.barrelMark;
      const sp = bm.on && !h.destroyed ? project(bm.x, bm.y, bm.z) : null;
      barrelMark.style.display = sp && sp.front ? '' : 'none';
      if (sp) barrelMark.style.transform = `translate(${sp.x}px, ${sp.y}px)`;
      barrelMark.classList.toggle('loading', game.combat.reloading > 0);
      sightOverlay.classList.toggle('on', game.rig.freeAim && game.rig.mode === 'cockpit' && game.rig.sight && !game.rig.drone && !h.destroyed);
      droneOverlay.update(game.drones.picture, dt, (game.engine.camera.fov * Math.PI) / 180);
      ui.classList.toggle('drone-view', game.drones.on);
      const sensor = game.rig.sensor && !h.destroyed;
      sensorOverlay.visible = sensor;
      ui.classList.toggle('sensor-view', sensor);
      const B = game.combat.loadout.battery;
      if (sensor && B && h instanceof Jet) {
        const c = game.combat, k = keyLabels(), g = B[c.gunSel];
        sensorOverlay.update({
          mode: SENSOR_LABEL[game.engine.sensor.mode], fov: game.rig.sensorFov,
          gun: g.short === '7.62' ? '7.62 MM' : `${g.short} MM`, rounds: c.batteryAmmo[c.gunSel] ?? 0,
          range: c.aim.dist, tof: c.battery.tof, bears: c.battery.bears, orbit: h.orbit.phase,
          keys: { zoom: k.zoom, mode: k.nightVision, gun: k.switchAmmo, lock: k.fireMissile },
        });
      }
    }
    nukeHud.update({
      war: game.nukes, events: game.nukeEvents, x: h.pos.x, z: h.pos.z, alive: !h.destroyed, white: game.engine.showsFlash ? 0 : game.nukeView.white,
      spared: (b) => game.spared(b), owner: nukeOwner, say: (text, kind) => combatHud.say(text, kind), project,
    });
    if (game.match && matchHud) {
      matchHud.visible = true;
      matchHud.update({
        match: game.match, team: game.team, outside: game.outside, outLimit: game.outLimit, project,
        ground: (x, z) => Math.max(0, game.env.ground(x, z)), carrierAt, myId: mp?.client.id ?? -1,
      });
      for (const e of game.match.takeEvents()) {
        if (e.type === 'score' || e.type === 'flag') combatHud.say(e.text, 'info');
        else if (e.type === 'captured') combatHud.say(`${e.zone.name} taken by ${e.team === 0 ? 'West' : 'East'}`, e.team === game.team ? 'ok' : 'warn');
      }
    }
    mapTimer -= dt;
    if (mapTimer <= 0) {
      mapTimer = 0.5;
      if (game.match) {
        const m = game.match, s = m.state;
        hud.minimap.objectives = [
          ...m.zoneList().map((z, i) => ({ x: z.x, z: z.z, label: z.id.length === 1 ? z.id : 'H', color: s.owners[i] >= 0 ? TEAM_COLORS[s.owners[i]] : '#e8e4da' })),
          ...(m.mode === 'ctf' ? s.flags.map((f, t) => {
            const c = f.state === 1 ? carrierAt(f.carrier) : null;
            return { x: c?.x ?? f.x, z: c?.z ?? f.z, label: 'F', color: TEAM_COLORS[t] };
          }) : []),
        ];
      }
      hud.minimap.compounds = [...game.combat.compounds.values()].map((c) => ({ x: c.site.x, z: c.site.z, dead: c.destroyed, hot: c.engaged, held: c.held }));
      const call = game.rescues.status.call;
      hud.minimap.rescue = call && !call.aboard ? { x: call.x, z: call.z } : null;
      hud.minimap.squads = [
        ...game.squads.squads.filter((q) => q.team === game.combat.side && !q.stranded && present(q)),
        ...game.spotting.seen.map((o) => o.q),
      ].map((q) => ({ x: q.x, z: q.z, color: TEAM_COLORS[q.team === 0 ? 0 : 1] }));
      {
        const b = game.nukes.bomb, q = game.nukes.blasts.at(-1);
        hud.minimap.zero = b ? { x: b.at.x, z: b.at.z, kill: NUKE.kill, shock: 0 } : q && !q.old && q.shock < NUKE.reach ? { x: q.x, z: q.z, kill: NUKE.kill, shock: q.shock } : null;
      }
      hud.minimap.supplies = game.supply.sites;
      hud.minimap.drones = game.combat.missiles.filter((m) => m.drone || (m.theirs && !m.theirs.foe)).map((m) => ({ x: m.x, z: m.z, heading: m.drone ? m.drone.yaw : Math.atan2(m.dx, -m.dz), mine: !!m.drone }));
      hud.minimap.runways = game.world.airfieldsNear(h.pos.x, h.pos.z, 40000);
      hud.minimap.pilots = mp ? [...mp.peers.values()].filter(noticed).map((p) => ({ x: p.x, z: p.z, heading: p.heading, dead: p.destroyed, fixes: game.friend(p.team) && p.vehicle === 'repair', color: TEAM_COLORS[game.match ? p.team : game.friend(p.team) ? 0 : 1] })) : [];
    }
    if (mp) {
      const me = h.pos;
      pilotTags.update([...mp.peers.values()].filter((p) => noticed(p) && p.id !== game.foot.riding).map((p) => ({ name: p.name, up: p.kind === 'foot' ? 1.4 : 7, x: p.x, y: p.y, z: p.z, dist: Math.hypot(p.x - me.x, p.y - me.y, p.z - me.z), dead: p.destroyed, friend: game.friend(p.team) })), project);
    }
  } else {
    if (matchHud) matchHud.visible = false;
    nukeHud.hide();
  }
  chat.update(dt, project);
  netNoteTimer -= dt;
  netTimer -= dt;
  if (menu.isOpen && session !== 'single' && netTimer <= 0) {
    netTimer = 0.25;
    menu.setNet(netStatusText(), !!mp);
    // Players to start beside have come or gone.
    const beside = shared && mp ? [...mp.peers.values()].filter((p) => p.shown).map((p) => p.id).join() : '';
    if (beside !== startsBeside) {
      startsBeside = beside;
      menu.refreshPads();
    }
  }
  matchView?.update(dt);
  combatAudio(dt);
  audio.update({
    dt,
    rotorN: h.rotorN,
    groundWash: game.cover.wash.value.w,
    engineOn: h.engine === 'running' || h.engine === 'starting',
    load: t.mass > 0 ? t.thrust / (t.mass * 9.81) : 0,
    torque: t.torque,
    airspeed: t.airspeed,
    slapBoost: Math.max(t.vortexRing, Math.min(1, Math.max(0, -t.verticalSpeed - 1.5) / 5) * Math.max(0, 1 - t.airspeed / 40) * 0.6),
    vibration: t.vibration,
    warnings: flying ? t.warnings : 0,
    cockpit: game.rig.mode === 'cockpit',
    precip: W.cur.precip,
    snow: W.snowing,
    paused: game.paused,
    destroyed: h.destroyed,
    autohover: h.autohover.engaged,
    afterburner: h instanceof Jet && h.afterburner,
    groundSpeed: h.tel.groundSpeed,
    steer: h instanceof GroundVehicle ? h.steer : 0,
    soft: t.surfaceKind === SurfaceKind.Terrain,
    servo: flying && !h.destroyed ? game.sim.shape?.joints.motion ?? 0 : 0,
    away: game.drones.at ? Math.min(1, Math.hypot(game.drones.at.x - h.pos.x, game.drones.at.y - h.pos.y, game.drones.at.z - h.pos.z) / 160) : 0,
  });
  // Before the knock below: the blow that destroyed us is drowned in the blast.
  if (h.destroyed && !wasDestroyed && !game.foot.body) {
    audio.explode();
    blastLog.note(audioClock, { x: h.pos.x, y: h.pos.y, z: h.pos.z, size: OWN_BLAST }, 0.35);
  }
  if (t.impactCount !== lastImpacts) {
    lastImpacts = t.impactCount;
    if (!game.foot.body) audio.impact(t.lastImpact);
    else if (t.lastImpact > 5) audio.footstep(t.surfaceKind === SurfaceKind.Terrain ? 'soft' : 'hard', true);
  }
  wasDestroyed = h.destroyed;
};

// Mouse look: click the view once and the camera follows the mouse (pointer lock), with no
// button held. Esc gives the cursor back. Where pointer lock is unavailable, dragging works.
let dragging = false;
/** The browser refused pointer lock (some embedded browsers do): follow plain mouse movement instead. */
let lockRefused = false;
document.addEventListener('pointerlockerror', () => (lockRefused = true));
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement !== canvas) {
    game.gunHeld = game.missileHeld = false;
    // Escape gave the pointer back: it closes the chat as well.
    chat.close();
  }
});
const mouseCaptured = () => document.pointerLockElement === canvas;
/** The view follows the mouse without a button: captured, or hovering the view where capture is refused. */
const mouseLooking = () => mouseCaptured() || (lockRefused && hovering && game.mode === 'fly' && !controls.isOpen && !fireMap.isOpen && !game.sim.body.destroyed);
let hovering = false;
canvas.addEventListener('pointerleave', () => (hovering = false));
function captureMouse(): void {
  if (TOUCH || mouseCaptured() || (game.mode !== 'fly' && !launching) || !canvas.requestPointerLock) return;
  try {
    const p = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
    p?.catch?.(() => {});
  } catch {
    // Not allowed without a user gesture: the next click on the view will capture it.
  }
}
function releaseMouse(): void {
  if (mouseCaptured()) document.exitPointerLock();
  dragging = false;
  game.gunHeld = game.missileHeld = false;
}
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
// The gunship's sensor: the wheel steps its field of view.
canvas.addEventListener('wheel', (e) => {
  if (!game.rig.sensor || game.mode !== 'fly') return;
  e.preventDefault();
  game.rig.zoomSensor(e.deltaY < 0 ? 1 : -1);
}, { passive: false });
canvas.addEventListener('pointerdown', (e) => {
  if (launching) {
    skipLaunch();
    return;
  }
  if (controls.isOpen || fireMap.isOpen) return;
  // A click on the view while typing goes back to the game; it does not also shoot.
  if (chat.isOpen) {
    chat.close();
    return;
  }
  // Once the view follows the mouse, the buttons are the triggers: left gun, right missile.
  if (mouseLooking() && game.mode === 'fly' && !game.paused) {
    if (e.button === 0) game.gunHeld = true;
    else if (e.button === 2) {
      game.fireMissile();
      game.missileHeld = true;
    }
    return;
  }
  if (game.mode === 'fly' && !mouseCaptured()) captureMouse();
  if (!mouseCaptured() && (e.button === 0 || e.button === 2)) {
    dragging = true;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // A pointer-lock request is in flight; the drag still works without capture.
    }
  }
});
document.addEventListener('pointerup', (e) => {
  if (e.button === 0) game.gunHeld = false;
  if (e.button === 2) game.missileHeld = false;
});
canvas.addEventListener('pointerup', (e) => {
  if (!dragging) return;
  dragging = false;
  if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
});
document.addEventListener('pointermove', (e) => {
  hovering = e.target === canvas;
  if (mouseLooking() || dragging) game.rig.lookBy(e.movementX, e.movementY);
});
window.addEventListener('keydown', (e) => {
  if (e.code === 'Backquote') debug.classList.toggle('on');
  if (launching && (e.code === 'Enter' || e.code === 'NumpadEnter')) skipLaunch();
});

if (autostart) {
  game.setMode('fly');
  ui.classList.add('on');
} else if (session !== 'single') {
  openMenu();
} else {
  openTitle();
}
goOnline();
game.start();

// Handle for the end-to-end tests and for poking at the game from the console.
Object.assign(window, { __title: title, __combatHud: combatHud, __game: game, __menu: menu, __settings: settings, __hud: hud, __audio: audio, __controls: controls, __net: () => mp });
