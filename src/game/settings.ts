import { DEFAULT_BINDINGS, type Action } from '../data/controls';
import { isAdminVehicle, VEHICLES } from '../data/vehicles';
import { initialQuality, slowWindowsGpu, type QualityName } from '../data/graphics';
import { TOUCH } from './device';
import { WEATHER } from '../data/weather';

export interface Settings {
  quality: QualityName;
  motionBlur: boolean;
  /** Phones and tablets: fly by tilting the device instead of with the joystick. */
  tilt: boolean;
  bindings: Record<Action, string[]>;
  /** Master volume 0–1. */
  volume: number;
  aircraft: string;
  /** Fuel load as a fraction of capacity, and payload as a fraction of the room left under max takeoff weight. */
  fuel: number;
  payload: number;
  /** Time of day in hours, or −1 to let it run from mid-morning. */
  hour: number;
  weather: string;
  /** Name other pilots see in multiplayer. */
  callsign: string;
  /** Singleplayer: others may join the world, and whether the players in it can hurt each other. As last chosen on the title screen. */
  shareWorld: boolean;
  pvp: boolean;
  /** The admin password has been given since the game loaded. Never saved, so every load asks again. */
  admin: boolean;
  /** The nuclear bomb's password has been given (never saved either), and whether the B-52 carries it. */
  nuke: boolean;
  nukeLoaded: boolean;
}

const KEY = 'helisim.settings.v1';

export function defaultSettings(): Settings {
  return {
    quality: initialQuality(globalThis.navigator?.hardwareConcurrency, (globalThis.navigator as { deviceMemory?: number })?.deviceMemory, TOUCH),
    motionBlur: typeof matchMedia !== 'function' || !matchMedia('(prefers-reduced-motion: reduce)').matches,
    tilt: false,
    bindings: structuredClone(DEFAULT_BINDINGS),
    volume: 0.7,
    aircraft: 'medium',
    fuel: 1,
    payload: 0.25,
    hour: -1,
    weather: 'auto',
    callsign: `Pilot ${100 + Math.floor(Math.random() * 900)}`,
    shareWorld: false,
    pvp: false,
    admin: false,
    nuke: false,
    nukeLoaded: false,
  };
}

/** The graphics chip by name, asked for on Windows only: there a laptop's built-in one is far slower than a Mac's. */
function windowsGpu(): string {
  if (!/Windows/.test(globalThis.navigator?.userAgent ?? '')) return '';
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return '';
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch {
    return '';
  }
}

/** Read saved settings, falling back to defaults for anything missing or malformed. */
export function loadSettings(): Settings {
  const s = defaultSettings();
  let chosen = false;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (raw.quality === 'low' || raw.quality === 'medium' || raw.quality === 'high') {
      s.quality = raw.quality;
      chosen = true;
    }
    if (typeof raw.motionBlur === 'boolean') s.motionBlur = raw.motionBlur;
    if (typeof raw.tilt === 'boolean') s.tilt = raw.tilt;
    if (typeof raw.volume === 'number') s.volume = Math.min(1, Math.max(0, raw.volume));
    if (typeof raw.aircraft === 'string' && Object.hasOwn(VEHICLES, raw.aircraft) && !isAdminVehicle(raw.aircraft)) s.aircraft = raw.aircraft;
    if (typeof raw.fuel === 'number') s.fuel = Math.min(1, Math.max(0.1, raw.fuel));
    if (typeof raw.payload === 'number') s.payload = Math.min(1, Math.max(0, raw.payload));
    if (typeof raw.hour === 'number' && raw.hour >= -1 && raw.hour <= 24) s.hour = raw.hour;
    if (typeof raw.weather === 'string' && (raw.weather === 'auto' || Object.hasOwn(WEATHER, raw.weather))) s.weather = raw.weather;
    if (typeof raw.shareWorld === 'boolean') s.shareWorld = raw.shareWorld;
    if (typeof raw.pvp === 'boolean') s.pvp = raw.pvp;
    if (typeof raw.callsign === 'string' && raw.callsign.trim()) s.callsign = raw.callsign.slice(0, 16);
    if (raw.bindings && typeof raw.bindings === 'object') {
      for (const a of Object.keys(s.bindings) as Action[]) {
        const b = raw.bindings[a];
        if (Array.isArray(b) && b.every((c) => typeof c === 'string')) s.bindings[a] = b;
      }
    }
  } catch {
    // Unreadable or blocked storage: defaults are fine.
  }
  if (!chosen && slowWindowsGpu(windowsGpu())) s.quality = 'low';
  return s;
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...s, admin: undefined, nuke: undefined, nukeLoaded: undefined }));
  } catch {
    // Private windows may refuse: the game still works, it just forgets.
  }
}

/** Short label for a KeyboardEvent.code, e.g. "KeyW" → "W", "ShiftLeft" → "Shift". */
export function keyLabel(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Arrow')) return { Up: '↑', Down: '↓', Left: '←', Right: '→' }[code.slice(5)] ?? code;
  const map: Record<string, string> = {
    Space: 'Space', ShiftLeft: 'Shift', ShiftRight: 'R Shift', ControlLeft: 'Ctrl', ControlRight: 'R Ctrl', AltLeft: 'Alt', AltRight: 'R Alt',
    Escape: 'Esc', Enter: 'Enter', Tab: 'Tab', Backquote: '`', Minus: '−', Equal: '=', BracketLeft: '[', BracketRight: ']',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Backspace: '⌫',
  };
  return map[code] ?? code;
}
