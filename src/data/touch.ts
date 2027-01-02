import type { Action } from './controls';
import type { GuideId } from './guide';
import type { VehicleKind } from './vehicles';
import type { Loadout } from './weapons';

export interface TouchButton {
  action: Action;
  label: string;
}

/** What decides which buttons there are. */
export interface TouchScene {
  kind: VehicleKind;
  loadout: Loadout;
  /** At the controls of a drone. */
  drone: boolean;
  /** Jets whose limiters can be switched off. */
  fbw: boolean;
  /** Changes shape. */
  shapes: boolean;
  /** Others are here to talk to. */
  chat: boolean;
}

/** Buttons round the right thumb; what does not fit goes under More. */
export const MAIN_MAX = { air: 7, ground: 8 } as const;

/** Two sticks (the right one climbs and turns), or the left one only. */
export const flies = (s: Pick<TouchScene, 'kind' | 'drone'>): boolean => s.drone || s.kind === 'heli' || s.kind === 'jet';

/** The buttons for what the player is now: `main` round the right thumb, the most used first, and `more` behind one button. */
export function touchButtons(s: TouchScene): { main: TouchButton[]; more: TouchButton[] } {
  const L = s.loadout, all: [Action, string][] = [], more: [Action, string][] = [];
  if (s.drone) {
    all.push(['fireGun', 'Set off'], ['fireMissile', 'Give up']);
  } else if (s.kind === 'foot') {
    all.push(['fireGun', 'Fire'], ['yawLeft', 'Aim'], ['collectiveUp', 'Jump'], ['respawn', 'Reload'], ['switchAmmo', 'Weapon'], ['autohoverToggle', 'Kneel']);
    if (L.grenades?.[0]) all.push(['fireMissile', 'Grenade']);
    if (L.grenades?.[1]) all.push(['flares', 'Smoke']);
    more.push(['cameraNext', 'Camera']);
  } else {
    if (L.artillery) all.push(['toggleMap', 'Fire map']);
    else if (L.missile?.guidance === 'drone') all.push(['fireGun', 'Launch']);
    else if (L.gun || L.cannon || L.battery) all.push(['fireGun', 'Fire']);
    if (L.battery) all.push(['fireMissile', 'Lock']);
    else if (L.cannon && L.gun) all.push(['fireMissile', 'Coax']);
    else if (L.missile && L.missile.guidance !== 'drone' && !L.cannon) all.push(['fireMissile', 'Missile']);
    if (L.bombs) all.push(['dropBomb', 'Bomb']);
    if ((L.cannon?.shells.length ?? 0) > 1) all.push(['switchAmmo', 'Shell']);
    else if (L.battery || (L.bombs?.length ?? 0) > 1) all.push(['switchAmmo', 'Next']);
    if (s.kind === 'heli') all.push(['autohoverToggle', 'Hover']);
    if (L.flares > 0) all.push(['flares', 'Flares']);
    if (s.kind === 'jet') all.push(['gearToggle', 'Gear'], ['autohoverToggle', 'Land']);
    if (s.kind === 'ground') all.push(['collectiveUp', 'Brake']);
    if (L.battery) all.push(['zoom', 'Zoom']);
    all.push(['cameraNext', 'Camera']);
    if (s.kind === 'ground' && !L.artillery) all.push(['zoom', 'Zoom']);
    more.push(['engineToggle', 'Engine'], ['wheelBrake', 'Parking brake'], ['landingLight', 'Light']);
    if (s.kind === 'jet') more.push(['airbrake', 'Airbrake (hold)']);
    if (s.fbw) more.push(['flyByWireToggle', 'Fly-by-wire']);
    if (s.shapes) more.push(['formHeli', 'Helicopter'], ['formJet', 'Jet'], ['formGround', 'Ground vehicle']);
  }
  const max = flies(s) ? MAIN_MAX.air : MAIN_MAX.ground;
  const spare = all.splice(max);
  more.push(['nightVision', 'Night vision']);
  if (s.chat) more.push(['chat', 'Chat']);
  if (s.kind !== 'foot') more.push(['respawn', 'Start again']);
  more.push(['toggleControls', 'How to play']);
  const as = (l: [Action, string][]): TouchButton[] => l.map(([action, label]) => ({ action, label }));
  return { main: as(all), more: as([...spare, ...more]) };
}

// ---- Where everything goes -------------------------------------------------------------

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TouchLayout {
  /** The ring at rest, and where a thumb may land to take hold of it. */
  stick: Rect;
  stickZone: Rect;
  /** The right stick: up and down, and turning. */
  lever: Rect | null;
  /** Places for the main buttons, the first the biggest. */
  slots: Rect[];
  pause: Rect;
  more: Rect;
  map: Rect;
  readout: Rect;
  /** Engine, get in, get out, squad: what can be done right now. */
  prompt: Rect;
  /** Hints and chat: over the prompt, or over the joystick on a phone held upright. */
  words: Rect;
  /** Where cards and warnings start, from the top. */
  top: number;
}

/**
 * Every control on a screen `W` × `H` whose edges are covered by `inset` (a notch, the bar at the bottom).
 * Measured from the corners where the thumbs are, so it holds from a small phone to a tablet, either way round.
 */
export function touchLayout(W: number, H: number, inset: { top: number; right: number; bottom: number; left: number }, air: boolean): TouchLayout {
  const narrow = W < 560, k = Math.min(W, H) >= 700 ? 1.25 : 1, m = 14;
  const L = inset.left + m, R = W - inset.right - m, T = inset.top + 8, B = H - inset.bottom - 10;
  /** A square of side `s`, its left and top edges this far in from the right and bottom corner. */
  const at = (fromRight: number, fromBottom: number, s: number): Rect => ({ x: R - fromRight * k, y: B - fromBottom * k, w: s * k, h: s * k });
  const stick: Rect = { x: L, y: B - 128 * k, w: 128 * k, h: 128 * k };
  const map: Rect = { x: L, y: T, w: 104 * k, h: 104 * k };
  const pause: Rect = { x: R - 46, y: T, w: 46, h: 46 }, more: Rect = { x: R - 102, y: T, w: 46, h: 46 };
  const slots = air
    ? narrow
      ? [at(76, 200, 76), at(148, 192, 60), at(50, 262, 50), at(112, 262, 50), at(174, 262, 50), at(50, 324, 50), at(112, 324, 50)]
      : [at(200, 76, 76), at(192, 146, 60), at(50, 172, 50), at(112, 172, 50), at(262, 50, 50), at(262, 112, 50), at(262, 174, 50)]
    : narrow
      ? [at(84, 84, 84), at(156, 60, 60), at(72, 154, 60), at(150, 124, 52), at(198, 188, 52), at(124, 250, 52), at(62, 216, 52), at(136, 188, 52)]
      : [at(84, 84, 84), at(156, 60, 60), at(72, 154, 60), at(150, 124, 52), at(220, 52, 52), at(220, 116, 52), at(62, 216, 52), at(136, 188, 52)];
  const lever = air ? at(112, 112, 112) : null;
  const right = Math.min(...slots.map((s) => s.x)), high = Math.min(...slots.map((s) => s.y));
  const left = stick.x + stick.w + 8, mid = Math.max(120, right - 8 - left);
  const readout: Rect = narrow ? { x: L, y: map.y + map.h + 8, w: R - L, h: 38 } : { x: left, y: B - 38, w: mid, h: 38 };
  const prompt: Rect = narrow ? { x: L, y: high - 54, w: R - L, h: 44 } : { x: left, y: readout.y - 54, w: mid, h: 44 };
  const words: Rect = narrow ? { x: L, y: stick.y - 86, w: right - 8 - L, h: 56 } : { x: left, y: prompt.y - 62, w: mid, h: 56 };
  const zoneTop = Math.max(map.y + map.h + 8, H * 0.36);
  const stickZone: Rect = narrow
    ? { x: 0, y: stick.y - 24, w: stick.x + stick.w + 6, h: H - stick.y + 24 }
    : { x: 0, y: zoneTop, w: Math.min(W * 0.4, right - 8), h: H - zoneTop };
  return { stick, stickZone, lever, slots, pause, more, map, readout, prompt, words, top: narrow ? readout.y + readout.h + 8 : T };
}

// ---- Words -----------------------------------------------------------------------------

/** What to call each control where the keyboard game names a key. */
export const TOUCH_NAMES: Partial<Record<Action, string>> = {
  autohoverToggle: 'Hover', flares: 'Tap', troops: 'Squad', getInOut: 'Tap', respawn: 'Reload', chat: 'More, then Chat',
  toggleMap: 'Tap to', switchAmmo: 'Next', zoom: 'Zoom', nightVision: 'Night vision', fireMissile: 'Lock', fireGun: 'Fire', toggleControls: 'How to play', pause: 'Menu',
};

/** How to play with fingers: a few lines for each thing a player can be. */
export const TOUCH_GUIDE: Record<GuideId, [name: string, text: string][]> = {
  start: [
    ['Pick something', 'Open the Hangar page, tap a soldier or a vehicle, then press Deploy.'],
    ['Left thumb', 'The joystick moves you: fly, drive or walk.'],
    ['Look and aim', 'Drag anywhere that has no button. You can also drag from the Fire button while you shoot.'],
    ['Small map', 'Tap it to zoom.'],
    ['Pause', 'The two bars in the top corner. The dots beside them hold the rest of the controls.'],
    ['Tilt to fly', 'Settings, then Controls: choose Tilt and helicopters and jets steer as you tilt the phone or tablet.'],
  ],
  foot: [
    ['Walk', 'Left joystick. Push it all the way forward to run.'],
    ['Look', 'Drag on the right side.'],
    ['Aim', 'Tap Aim to raise the sights, and again to lower them.'],
    ['Get in', 'Walk up to a vehicle that has stopped, then tap the button that appears.'],
  ],
  heli: [
    ['Start', 'Tap Start engine and wait for the rotor.'],
    ['Climb, sink, turn', 'Right joystick: up, down, left and right.'],
    ['Fly', 'Left joystick: forward, back and sideways. Let go and it stops and hovers, while Hover is lit.'],
    ['Shoot', 'The gun fires where you look. Keep the sight on a target until Missile lights up, then tap it.'],
    ['Soldiers', 'Land beside a squad and tap Squad to take them aboard.'],
  ],
  jet: [
    ['Take off', 'Push the right joystick up for power. When you are fast, pull the left joystick back.'],
    ['Steer', 'Left joystick: lean left or right, then pull back to turn.'],
    ['Gear', 'Tap Gear to raise the wheels after take-off.'],
    ['Land', 'Tap Land near a runway and the jet lands itself. Any joystick takes over again.'],
    ['Bombs', 'Tap Bomb when the ring on the ground turns red.'],
  ],
  ground: [
    ['Drive', 'Left joystick: forward, back and steer.'],
    ['Aim', 'Drag on the right side. The turret follows.'],
    ['Gun sight', 'Tap Camera twice for the sight, and Zoom to go closer.'],
    ['Rocket truck', 'Tap Fire map, tap a target, then fire. Pinch the map to zoom.'],
    ['Drone truck', 'Stop, then tap Launch. Fly it with both joysticks, and look where it should go.'],
  ],
};
