/** Every bindable action. Flight actions are consumed by the pure sim; the rest by the game shell. */
export type FlightAction =
  | 'engineToggle'
  | 'autohoverToggle'
  | 'collectiveUp'
  | 'collectiveDown'
  | 'pitchDown'
  | 'pitchUp'
  | 'rollLeft'
  | 'rollRight'
  | 'yawLeft'
  | 'yawRight'
  | 'wheelBrake'
  | 'gearToggle'
  | 'airbrake'
  | 'flyByWireToggle'
  | 'formHeli'
  | 'formJet'
  | 'formGround';

export type GameAction =
  | 'cameraNext'
  | 'freeLook'
  | 'toggleControls'
  | 'toggleMap'
  | 'landingLight'
  | 'nightVision'
  | 'respawn'
  | 'pause'
  | 'fireGun'
  | 'fireMissile'
  | 'flares'
  | 'dropBomb'
  | 'switchAmmo'
  | 'zoom'
  | 'troops';

export type Action = FlightAction | GameAction;

/** Default bindings as KeyboardEvent.code values. Each action may have several keys. */
export const DEFAULT_BINDINGS: Record<Action, string[]> = {
  engineToggle: ['KeyJ'],
  autohoverToggle: ['KeyX'],
  collectiveUp: ['Space'],
  collectiveDown: ['ShiftLeft', 'ShiftRight'],
  pitchDown: ['KeyW'],
  pitchUp: ['KeyS'],
  rollLeft: ['KeyA'],
  rollRight: ['KeyD'],
  yawLeft: ['KeyQ'],
  yawRight: ['KeyE'],
  wheelBrake: ['KeyB'],
  gearToggle: ['KeyU'],
  airbrake: ['KeyZ'],
  flyByWireToggle: ['KeyV'],
  formHeli: ['Digit1'],
  formJet: ['Digit2'],
  formGround: ['Digit3'],
  cameraNext: ['KeyC'],
  freeLook: ['KeyV'],
  toggleControls: ['KeyH', 'F1'],
  toggleMap: ['KeyM'],
  landingLight: ['KeyL'],
  nightVision: ['KeyN'],
  respawn: ['KeyR'],
  pause: ['Escape', 'KeyP'],
  fireGun: ['KeyF'],
  fireMissile: ['KeyG'],
  flares: ['KeyK'],
  dropBomb: ['KeyY'],
  switchAmmo: ['KeyT'],
  zoom: ['KeyO'],
  troops: ['KeyI'],
};

export const ACTION_LABELS: Record<Action, string> = {
  engineToggle: 'Engine start / stop',
  autohoverToggle: 'Autohover · autoland (jets)',
  collectiveUp: 'Collective up · throttle up · brake (ground)',
  collectiveDown: 'Collective down · throttle down',
  pitchDown: 'Pitch nose down · drive forward',
  pitchUp: 'Pitch nose up · reverse',
  rollLeft: 'Roll left · steer left',
  rollRight: 'Roll right · steer right',
  yawLeft: 'Yaw left',
  yawRight: 'Yaw right',
  wheelBrake: 'Wheel brake / parking brake',
  gearToggle: 'Landing gear (jets)',
  airbrake: 'Airbrake (jets, hold)',
  flyByWireToggle: 'Fly-by-wire on / off (F-22 only)',
  formHeli: 'Change to helicopter (Osprey)',
  formJet: 'Change to jet (Osprey)',
  formGround: 'Change to ground vehicle (Osprey)',
  cameraNext: 'Next camera · gunner sight',
  freeLook: 'Centre view',
  toggleControls: 'Controls overlay',
  toggleMap: 'Minimap zoom · fire map (rocket artillery)',
  landingLight: 'Landing light',
  nightVision: 'Night vision',
  respawn: 'Respawn at last helipad',
  pause: 'Pause / menu',
  fireGun: 'Fire gun · main gun · rockets (or left click)',
  fireMissile: 'Fire missile · coax (or right click)',
  flares: 'Release flares',
  dropBomb: 'Drop bomb (jets)',
  switchAmmo: 'Switch shell (tanks), gun (gunship) or bomb type (bombers)',
  zoom: 'Gunner sight zoom',
  troops: 'Soldiers get in / get out',
};

/** Actions that fire once per key press instead of being held. */
export const TOGGLE_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  'engineToggle',
  'autohoverToggle',
  'flyByWireToggle',
  'formHeli',
  'formJet',
  'formGround',
  'wheelBrake',
  'cameraNext',
  'freeLook',
  'toggleControls',
  'toggleMap',
  'landingLight',
  'nightVision',
  'respawn',
  'pause',
  'fireMissile',
  'flares',
  'troops',
]);
