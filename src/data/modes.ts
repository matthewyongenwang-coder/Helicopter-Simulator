/**
 * Multiplayer game modes. A match room is named `<CODE>-<SEED>` ("CTF-37M2-QX9"),
 * so the lobby list shows each room's mode and map without the relay knowing
 * anything about either.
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

/** Mode and map seed from a room code, or null if it is not a match room. */
export function parseMatchRoom(room: string): { mode: GameModeId; seed: string } | null {
  const i = room.indexOf('-');
  if (i < 0) return null;
  const code = room.slice(0, i), seed = room.slice(i + 1);
  const mode = MODE_ORDER.find((m) => GAME_MODES[m].code === code);
  if (!mode || !/^[0-9A-Z]{4}-[0-9A-Z]{3}$/.test(seed)) return null;
  return { mode, seed };
}
