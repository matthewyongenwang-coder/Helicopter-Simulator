/**
 * Multiplayer game modes. A match room is named `<CODE>-<SEED>` ("CTF-37M2-QX9"),
 * so the lobby list shows each room's mode and map without the relay knowing
 * anything about either. A singleplayer world that others may join is a room as
 * well: `COOP-<SEED>`, or `PVP-<SEED>` where the players can fight each other.
 */

export type GameModeId = 'tdm' | 'koth' | 'ctf' | 'dom';

export interface GameModeDef {
  id: GameModeId;
  /** Prefix in the room code. */
  code: string;
  name: string;
  blurb: string;
  /** Score that wins the match. */
  scoreLimit: number;
  /** Match length, s. */
  timeLimit: number;
}

export const GAME_MODES: Record<GameModeId, GameModeDef> = {
  tdm: {
    id: 'tdm', code: 'TDM', name: 'Team Deathmatch',
    blurb: 'Every kill scores for your team. First to the limit wins.',
    scoreLimit: 30, timeLimit: 15 * 60,
  },
  koth: {
    id: 'koth', code: 'KOTH', name: 'King of the Hill',
    blurb: 'Hold the zone in the town centre. Points tick while only your team is in it. Squads of soldiers can hold it for you.',
    scoreLimit: 300, timeLimit: 15 * 60,
  },
  ctf: {
    id: 'ctf', code: 'CTF', name: 'Capture the Flag',
    blurb: 'Drive or fly over the enemy flag, bring it home while yours is safe.',
    scoreLimit: 3, timeLimit: 20 * 60,
  },
  dom: {
    id: 'dom', code: 'DOM', name: 'Domination',
    blurb: 'Three capture points. Hold more than the enemy to drain their tickets. Fly squads of soldiers in to hold them.',
    scoreLimit: 400, timeLimit: 20 * 60,
  },
};

export const MODE_ORDER: GameModeId[] = ['tdm', 'koth', 'ctf', 'dom'];

/** Room code for a match. */
export function matchRoom(mode: GameModeId, seed: string): string {
  return `${GAME_MODES[mode].code}-${seed}`;
}

const SEED = /^[0-9A-Z]{4}-[0-9A-Z]{3}$/;

/** A singleplayer world others may join: its seed, and whether the players in it can hurt each other. */
export interface OpenWorld {
  pvp: boolean;
  seed: string;
}

/** Room code for a singleplayer world that others may join. */
export function openRoom(w: OpenWorld): string {
  return `${w.pvp ? 'PVP' : 'COOP'}-${w.seed}`;
}

/** The world a room code stands for, or null if it is not one. */
export function parseOpenRoom(room: string): OpenWorld | null {
  const m = /^(PVP|COOP)-(.*)$/.exec(room);
  return m && SEED.test(m[2]) ? { pvp: m[1] === 'PVP', seed: m[2] } : null;
}

/** Mode and map seed from a room code, or null if it is not a match room. */
export function parseMatchRoom(room: string): { mode: GameModeId; seed: string } | null {
  const i = room.indexOf('-');
  if (i < 0) return null;
  const code = room.slice(0, i), seed = room.slice(i + 1);
  const mode = MODE_ORDER.find((m) => GAME_MODES[m].code === code);
  if (!mode || !SEED.test(seed)) return null;
  return { mode, seed };
}
