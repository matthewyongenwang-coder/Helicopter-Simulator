import { describe, expect, it } from 'vitest';
import type { Game } from '../../src/game/game';
import { Multiplayer } from '../../src/game/multiplayer';
import type { NetClient } from '../../src/net/netClient';

/** Just enough of a game and a relay link for team picking. */
function setup(mode: 'fly' | 'menu') {
  const game = { combat: { recordShots: false }, weather: { revision: 0 }, team: 0, mode };
  const client = { status: 'connecting', id: 5, heardFrom: () => -Infinity };
  const mp = new Multiplayer(game as unknown as Game, client as unknown as NetClient);
  // Two East players and none West: auto-balance would pick West… and three West: East.
  const peer = (id: number, team: 0 | 1) => ({ id, team, known: true });
  const peers = (mp as unknown as { peers: Map<number, unknown> }).peers;
  for (const [id, team] of [[1, 0], [2, 0], [3, 0]] as const) peers.set(id, peer(id, team));
  const pick = (dt: number) => (mp as unknown as { pickTeam(dt: number): void }).pickTeam(dt);
  return { game, client, mp, pick };
}

describe('team on a late connection', () => {
  it('a start straight into flight keeps the team its vehicle spawned with when the relay answers late', () => {
    const { game, client, mp, pick } = setup('fly');
    // The relay is slow: nothing is picked while offline.
    pick(5);
    expect(mp.teamPicked).toBe(false);
    // Online at last, with three West players: auto-balance would move this player East,
    // away from the West base the vehicle started at. It keeps West instead.
    client.status = 'online';
    for (let i = 0; i < 10; i++) pick(1);
    expect(mp.teamPicked).toBe(true);
    expect(game.team).toBe(0);
  });

  it('in the menu, auto-balance still picks the smaller side once everyone is known', () => {
    const { game, client, mp, pick } = setup('menu');
    client.status = 'online';
    for (let i = 0; i < 10; i++) pick(1);
    expect(mp.teamPicked).toBe(true);
    expect(game.team).toBe(1);
  });
});
