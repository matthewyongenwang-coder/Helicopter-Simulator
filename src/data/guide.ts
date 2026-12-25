import type { Action } from './controls';

/**
 * What the Controls sheet teaches, one page for each thing a player can be, in words for someone
 * who has never flown anything. `{action}` in a text stands for the key it is on now, so the
 * guide stays right after a key is changed; `{click}` and `{right}` are the mouse buttons.
 */
export type GuideId = 'start' | 'foot' | 'heli' | 'jet' | 'ground';

export interface GuideRow {
  name: string;
  /** What it does for you, and when to use it. */
  text?: string;
  keys: Action[];
  /** The mouse button that does the same. */
  mouse?: 'click' | 'right';
  /** Only the admin Osprey has it. */
  osprey?: true;
}

export interface GuidePage {
  id: GuideId;
  tab: string;
  steps: string[];
  groups: { title: string; rows: GuideRow[] }[];
  /** A word or two for each key in the picture of the keyboard. */
  keys: Partial<Record<Action, string>>;
  /** What the trackpad or mouse does: moving, clicking, right clicking. */
  pad?: [move: string, click: string, right: string];
}

const LEGEND_KEYS: Partial<Record<Action, string>> = { cameraNext: 'Camera', toggleMap: 'Map', toggleControls: 'Help', pause: 'Menu', getInOut: 'Get out', chat: 'Chat' };

const GAME: GuideRow[] = [
  { name: 'Controls', text: 'Opens this page, at any time.', keys: ['toggleControls'] },
  { name: 'Chat', text: 'Write to everyone playing with you. Return sends it, Escape closes it.', keys: ['chat'] },
  { name: 'Menu', text: 'Stop, change vehicle, or change settings.', keys: ['pause'] },
];
const NIGHT: GuideRow = { name: 'Night vision', keys: ['nightVision'] };
const RESTART: GuideRow = { name: 'Start again', text: 'Crashed, or stuck? This puts you back at your start.', keys: ['respawn'] };
const SHAPES: GuideRow = { name: 'Osprey: change shape', text: 'Helicopter, jet, ground vehicle.', keys: ['formHeli', 'formJet', 'formGround'], osprey: true };

export const GUIDE: GuidePage[] = [
  {
    id: 'start',
    tab: 'Start here',
    steps: [
      'Pick something in the **Hangar**: a soldier, a helicopter, a jet or a ground vehicle. Then press **Fly** or **Deploy**.',
      '**Click the game** once. Now the mouse or trackpad looks around. {pause} gives you the pointer back.',
      'Head for a **red diamond**: that is an enemy base. Destroy it with guns, missiles, bombs or soldiers.',
      'Damaged or out of ammunition? Stop at a **green cross**. You are repaired, refuelled and reloaded.',
    ],
    groups: [
      {
        title: 'Works everywhere',
        rows: [
          { name: 'Get in or out', text: 'Stop on the ground to get out. Walk up to a vehicle to get in.', keys: ['getInOut'] },
          { name: 'Change the view', text: 'From outside, or through your own eyes.', keys: ['cameraNext'] },
          { name: 'Zoom the small map', keys: ['toggleMap'] },
          NIGHT,
          ...GAME,
        ],
      },
    ],
    keys: {},
  },
  {
    id: 'foot',
    tab: 'On foot',
    steps: [
      '**Click the game**, then look around with the mouse or trackpad.',
      'Walk with {pitchDown}{rollLeft}{pitchUp}{rollRight}. Hold {collectiveDown} to run.',
      'Tap {yawLeft} to aim, and {click} to shoot. Tap {yawLeft} again to stop aiming.',
      'Walk up to a vehicle and press {getInOut} to get in. To get out, stop on the ground and press {getInOut} again.',
    ],
    groups: [
      {
        title: 'Move',
        rows: [
          { name: 'Forward, back', keys: ['pitchDown', 'pitchUp'] },
          { name: 'Left, right', keys: ['rollLeft', 'rollRight'] },
          { name: 'Run', text: 'Hold it. You get tired after a while.', keys: ['collectiveDown'] },
          { name: 'Jump', keys: ['collectiveUp'] },
          { name: 'Kneel', text: 'You shoot straighter and are harder to see.', keys: ['autohoverToggle'] },
        ],
      },
      {
        title: 'Fight',
        rows: [
          { name: 'Shoot', text: 'Hold it for guns that keep firing.', keys: ['fireGun'], mouse: 'click' },
          { name: 'Aim', text: 'Tap to keep aiming, or hold.', keys: ['yawLeft'], mouse: 'right' },
          { name: 'Reload', text: 'If you were killed, it starts you again.', keys: ['respawn'] },
          { name: 'Pick weapon 1, 2 or 3', keys: ['formHeli', 'formJet', 'formGround'] },
          { name: 'Next weapon', keys: ['switchAmmo'] },
          { name: 'Throw a grenade', text: 'It goes off after 3 seconds.', keys: ['fireMissile'] },
          { name: 'Throw smoke', text: 'Nobody can see through it, enemy guns included.', keys: ['flares'] },
        ],
      },
      {
        title: 'Vehicles and view',
        rows: [
          { name: 'Get in or out', text: 'Works beside any vehicle that has stopped.', keys: ['getInOut'] },
          { name: 'Change the view', text: 'Your own eyes, or over the shoulder.', keys: ['cameraNext'] },
          { name: 'Zoom the small map', keys: ['toggleMap'] },
          NIGHT,
          ...GAME,
        ],
      },
    ],
    keys: {
      ...LEGEND_KEYS, pitchDown: 'Forward', pitchUp: 'Back', rollLeft: 'Left', rollRight: 'Right', collectiveDown: 'Run', collectiveUp: 'Jump', autohoverToggle: 'Kneel',
      fireGun: 'Shoot', yawLeft: 'Aim', respawn: 'Reload', formHeli: 'Weapon', formJet: 'Weapon', formGround: 'Weapon', switchAmmo: 'Switch', fireMissile: 'Grenade', flares: 'Smoke',
      getInOut: 'Get in', nightVision: 'Night',
    },
    pad: ['Look', 'Shoot', 'Aim'],
  },
  {
    id: 'heli',
    tab: 'Helicopter',
    steps: [
      'Press {engineToggle} to start the engine. Wait until the **Rotor** gauge is green, about 15 seconds.',
      'Hold {collectiveUp} until you lift off, then press {autohoverToggle}. It now **hovers by itself**.',
      'Hold {pitchDown} to fly forward. Let go and it stops. Turn with {yawLeft} and {yawRight}.',
      'To land, tap {collectiveDown} a little at a time until you touch down. Press {getInOut} to get out.',
    ],
    groups: [
      {
        title: 'Fly',
        rows: [
          { name: 'Up, down', text: 'Lift stays where you leave it, so use short taps.', keys: ['collectiveUp', 'collectiveDown'] },
          { name: 'Forward, back', text: 'Tips the nose. The helicopter goes where it leans.', keys: ['pitchDown', 'pitchUp'] },
          { name: 'Lean left, right', keys: ['rollLeft', 'rollRight'] },
          { name: 'Turn left, right', keys: ['yawLeft', 'yawRight'] },
          { name: 'Hover by itself', text: 'Levels out and holds still. Your best friend when learning.', keys: ['autohoverToggle'] },
          { name: 'Engine on, off', keys: ['engineToggle'] },
          { name: 'Wheel brake', text: 'Only for helicopters with wheels.', keys: ['wheelBrake'] },
        ],
      },
      {
        title: 'Fight',
        rows: [
          { name: 'Fire the gun', text: 'It shoots where you look. Hold it.', keys: ['fireGun'], mouse: 'click' },
          { name: 'Fire a missile', text: 'Look at a target until its box turns red, then fire.', keys: ['fireMissile'], mouse: 'right' },
          { name: 'Drop flares', text: 'Hear a fast warning tone? A missile is coming. Press this.', keys: ['flares'] },
        ],
      },
      {
        title: 'Soldiers',
        rows: [
          { name: 'Pick up, drop off a squad', text: 'To pick up, land within 30 m of them. To drop off, land, or hover below 30 m and they slide down ropes. Orange smoke marks a squad that needs rescuing.', keys: ['troops'] },
          { name: 'Get out', text: 'Land and stop first.', keys: ['getInOut'] },
        ],
      },
      {
        title: 'View and more',
        rows: [
          { name: 'Change the view', text: 'From outside, or from the cockpit.', keys: ['cameraNext'] },
          { name: 'Look straight ahead', keys: ['freeLook'] },
          { name: 'Zoom the small map', keys: ['toggleMap'] },
          { name: 'Landing light', keys: ['landingLight'] },
          NIGHT,
          RESTART,
          SHAPES,
          ...GAME,
        ],
      },
    ],
    keys: {
      ...LEGEND_KEYS, collectiveUp: 'Up', collectiveDown: 'Down', pitchDown: 'Forward', pitchUp: 'Back', rollLeft: 'Lean ←', rollRight: 'Lean →', yawLeft: 'Turn ←', yawRight: 'Turn →',
      autohoverToggle: 'Hover', engineToggle: 'Engine', wheelBrake: 'Brake', fireGun: 'Gun', fireMissile: 'Missile', flares: 'Flares', troops: 'Squad', freeLook: 'Ahead', landingLight: 'Light', nightVision: 'Night', respawn: 'Restart',
    },
    pad: ['Look and aim', 'Gun', 'Missile'],
  },
  {
    id: 'jet',
    tab: 'Jet',
    steps: [
      'On a runway: press {wheelBrake} to let the brake go, then hold {collectiveUp} for full power.',
      'At about **150 knots**, hold {pitchUp} gently to lift off. Press {gearToggle} to pull the wheels up.',
      'To turn, roll with {rollLeft} or {rollRight}, then pull with {pitchUp}. Keep your speed up or you fall.',
      'To land, press {autohoverToggle} and it flies to the nearest runway and **lands by itself**.',
    ],
    groups: [
      {
        title: 'Fly',
        rows: [
          { name: 'Faster, slower', text: 'Engine power stays where you leave it.', keys: ['collectiveUp', 'collectiveDown'] },
          { name: 'Nose down, up', keys: ['pitchDown', 'pitchUp'] },
          { name: 'Roll left, right', keys: ['rollLeft', 'rollRight'] },
          { name: 'Nose left, right', text: 'Also steers on the ground.', keys: ['yawLeft', 'yawRight'] },
          { name: 'Land by itself', text: 'Any flying key takes over again. In the AC-130, the first press leaves its circle.', keys: ['autohoverToggle'] },
          { name: 'Wheels up, down', keys: ['gearToggle'] },
          { name: 'Air brake', text: 'Hold it to slow down fast.', keys: ['airbrake'] },
          { name: 'Parking brake', keys: ['wheelBrake'] },
          { name: 'Engine on, off', keys: ['engineToggle'] },
        ],
      },
      {
        title: 'Fight',
        rows: [
          { name: 'Fire the gun', text: 'It shoots where you look. Hold it.', keys: ['fireGun'], mouse: 'click' },
          { name: 'Fire a missile', text: 'Look at a target until its box turns red, then fire.', keys: ['fireMissile'], mouse: 'right' },
          { name: 'Drop a bomb', text: 'Fly over the target. It falls ahead of you.', keys: ['dropBomb'] },
          { name: 'Drop flares', text: 'Hear a fast warning tone? A missile is coming. Press this.', keys: ['flares'] },
        ],
      },
      {
        title: 'Only in some jets',
        rows: [
          { name: 'F-22: safety limits on, off', text: 'Off, it turns much harder but can lose control.', keys: ['flyByWireToggle'] },
          { name: 'B-52, AC-130: next weapon', text: 'Changes the bomb or the gun.', keys: ['switchAmmo'] },
          { name: 'AC-130: gun camera, zoom', keys: ['zoom'] },
          SHAPES,
        ],
      },
      {
        title: 'View and more',
        rows: [
          { name: 'Change the view', text: 'From outside, or from the cockpit.', keys: ['cameraNext'] },
          { name: 'Look straight ahead', keys: ['freeLook'] },
          { name: 'Zoom the small map', keys: ['toggleMap'] },
          { name: 'Landing light', keys: ['landingLight'] },
          NIGHT,
          { name: 'Get out', text: 'Land and stop first.', keys: ['getInOut'] },
          RESTART,
          ...GAME,
        ],
      },
    ],
    keys: {
      ...LEGEND_KEYS, collectiveUp: 'Faster', collectiveDown: 'Slower', pitchDown: 'Nose ↓', pitchUp: 'Nose ↑', rollLeft: 'Roll ←', rollRight: 'Roll →', yawLeft: 'Nose ←', yawRight: 'Nose →',
      autohoverToggle: 'Land', gearToggle: 'Wheels', airbrake: 'Air brake', wheelBrake: 'Parking', engineToggle: 'Engine', fireGun: 'Gun', fireMissile: 'Missile', dropBomb: 'Bomb', flares: 'Flares',
      switchAmmo: 'Weapon', zoom: 'Zoom', freeLook: 'Ahead', flyByWireToggle: 'Limits', landingLight: 'Light', nightVision: 'Night', respawn: 'Restart',
    },
    pad: ['Look and aim', 'Gun', 'Missile'],
  },
  {
    id: 'ground',
    tab: 'Ground vehicle',
    steps: [
      'Hold {pitchDown} to drive. The engine starts by itself. Steer with {rollLeft} and {rollRight}, stop with {collectiveUp}.',
      '**Look** where you want to shoot. The gun follows slowly: wait for the small circle to arrive.',
      '{click} to fire. Press {cameraNext} for the gun sight and {zoom} to zoom in.',
      'Tanks are strong in front and weak behind. **Face the enemy**. To get out, stop and press {getInOut}.',
    ],
    groups: [
      {
        title: 'Drive',
        rows: [
          { name: 'Forward, back', keys: ['pitchDown', 'pitchUp'] },
          { name: 'Steer left, right', text: 'Tanks can turn on the spot.', keys: ['rollLeft', 'rollRight'] },
          { name: 'Brake', text: 'Deep water drowns a vehicle. Only the LAV-25 swims.', keys: ['collectiveUp'] },
          { name: 'Parking brake', keys: ['wheelBrake'] },
          { name: 'Engine on, off', keys: ['engineToggle'] },
        ],
      },
      {
        title: 'Fight',
        rows: [
          { name: 'Fire the main gun', keys: ['fireGun'], mouse: 'click' },
          { name: 'Fire the second weapon', text: 'Abrams: machine gun. Bradley: a missile that follows your aim. SAM truck: missiles, at aircraft only. Drone truck: give the drone up.', keys: ['fireMissile'], mouse: 'right' },
          { name: 'Gun sight, outside view', keys: ['cameraNext'] },
          { name: 'Zoom the sight', keys: ['zoom'] },
          { name: 'Abrams: change shell', text: 'One goes through armour, one explodes.', keys: ['switchAmmo'] },
          { name: 'Drone truck: launch a drone', text: 'Stop first. Then fly where you look: forward, back, sideways, and up or down. Fire again to set it off.', keys: ['fireGun'], mouse: 'click' },
          { name: 'HIMARS: open the fire map', text: 'Stop, open the map, click a target, then fire. In other vehicles this zooms the small map.', keys: ['toggleMap'] },
        ],
      },
      {
        title: 'Soldiers',
        rows: [
          { name: 'Bradley, LAV-25: pick up, drop off a squad', text: 'Stop within 30 m of them.', keys: ['troops'] },
          { name: 'Get out', text: 'Stop first.', keys: ['getInOut'] },
        ],
      },
      {
        title: 'View and more',
        rows: [
          { name: 'Look straight ahead', keys: ['freeLook'] },
          { name: 'Headlights', keys: ['landingLight'] },
          NIGHT,
          RESTART,
          SHAPES,
          ...GAME,
        ],
      },
    ],
    keys: {
      ...LEGEND_KEYS, pitchDown: 'Forward', pitchUp: 'Back', rollLeft: 'Left', rollRight: 'Right', collectiveUp: 'Brake', wheelBrake: 'Parking', engineToggle: 'Engine', fireGun: 'Fire', fireMissile: '2nd gun',
      cameraNext: 'Sight', zoom: 'Zoom', switchAmmo: 'Shell', troops: 'Squad', freeLook: 'Ahead', landingLight: 'Lights', nightVision: 'Night', respawn: 'Restart',
    },
    pad: ['Aim', 'Main gun', '2nd weapon'],
  },
];

/** What the marks on the screen and the map mean. */
export const MARKS: { icon: 'base' | 'supply' | 'squad' | 'foe' | 'rescue'; name: string; text: string }[] = [
  { icon: 'base', name: 'Enemy base', text: 'It shoots back. Stay low behind hills until you are close.' },
  { icon: 'supply', name: 'Supply point', text: 'Land or stop inside the ring for repairs, fuel and ammunition.' },
  { icon: 'squad', name: 'Friendly squad', text: 'Six soldiers. Carry them to a base and they attack it for you.' },
  { icon: 'foe', name: 'Enemy squad', text: 'Soldiers who guard a base. They shoot at you.' },
  { icon: 'rescue', name: 'Stranded squad', text: 'Land by the orange smoke, pick them up, take them to a supply point.' },
];

/** How a multiplayer match is won. */
export const MODES: [name: string, text: string][] = [
  ['Team Deathmatch', 'First team to 30 kills.'],
  ['King of the Hill', 'Hold the zone in the middle. First to 300 points.'],
  ['Capture the Flag', 'Bring the enemy flag to your base. First to 3.'],
  ['Domination', 'Hold zones A, B and C. First to 400 points.'],
];
