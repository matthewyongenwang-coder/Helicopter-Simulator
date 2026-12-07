import { describe, expect, it } from 'vitest';
import { GROUND, JETS } from '../../src/data/vehicles';
import { AIRCRAFT } from '../../src/data/aircraft';
import { FlagState, Match, type MatchPlayer } from '../../src/game/match';
import { Arena } from '../../src/world/arena';
import { World } from '../../src/world/world';

const arena = new Arena(0x1234567);
const at = (id: number, team: 0 | 1, x: number, z: number, alive = true): MatchPlayer => ({ id, team, x, y: 30, z, agl: 2, alive });

describe('match', () => {
  it('team deathmatch counts kills across teams only, and ends at the limit', () => {
    const m = new Match('tdm', arena);
    m.kill(0, 1, 'a', 'b');
    m.kill(0, 0, 'a', 'c'); // a teamkill scores nothing
    expect(m.state.scores).toEqual([1, 0]);
    for (let i = 0; i < 40; i++) m.kill(1, 0, 'b', 'a');
    expect(m.state.ended).toBe(true);
    expect(m.state.winner).toBe(1);
  });

  it('catching up a hidden host runs the clock but scores no objective', () => {
    const m = new Match('koth', arena);
    const left = m.state.timeLeft;
    m.catchUp(60);
    expect(m.state.timeLeft).toBeCloseTo(left - 60, 3);
    expect(m.state.scores).toEqual([0, 0]);
    // Exactly to the end of the round: it ends, a draw, still with no objective points.
    m.catchUp(m.state.timeLeft);
    expect(m.state.ended).toBe(true);
    expect(m.state.scores).toEqual([0, 0]);
  });

  it('king of the hill scores only while one team holds the hill alone', () => {
    const m = new Match('koth', arena);
    const hill = m.zoneList()[0];
    m.hostUpdate(10, [at(1, 0, hill.x, hill.z)]);
    expect(m.state.scores[0]).toBeCloseTo(10, 0);
    m.hostUpdate(10, [at(1, 0, hill.x, hill.z), at(2, 1, hill.x + 5, hill.z)]);
    expect(m.state.scores[0]).toBeCloseTo(10, 0);
    expect(m.state.scores[1]).toBe(0);
  });

  it('domination: a point is taken by standing on it, then scores for its owner', () => {
    const m = new Match('dom', arena);
    const A = m.zoneList()[0];
    for (let t = 0; t < 12; t++) m.hostUpdate(1, [at(1, 1, A.x, A.z)]);
    expect(m.state.owners[0]).toBe(1);
    const before = m.state.scores[1];
    m.hostUpdate(5, []);
    expect(m.state.scores[1]).toBeGreaterThan(before + 4);
  });

  it('capture the flag: take it, carry it home, score; drop it when the carrier dies', () => {
    const m = new Match('ctf', arena);
    const east = arena.bases[1].flag, west = arena.bases[0].flag;
    // A west player grabs the east flag.
    m.hostUpdate(0.1, [at(7, 0, east.x, east.z)]);
    expect(m.state.flags[1].state).toBe(FlagState.Carried);
    // Shot down on the way: it drops where they fell.
    m.hostUpdate(0.1, [at(7, 0, 0, 0, false)]);
    expect(m.state.flags[1].state).toBe(FlagState.Dropped);
    // Picked up again and carried home.
    m.hostUpdate(0.1, [at(7, 0, m.state.flags[1].x, m.state.flags[1].z)]);
    m.hostUpdate(0.1, [at(7, 0, west.x, west.z)]);
    expect(m.state.scores[0]).toBe(1);
    expect(m.state.flags[1].state).toBe(FlagState.Home);
  });

  it('state survives the wire', () => {
    const a = new Match('dom', arena), b = new Match('dom', arena);
    a.state.scores = [12.5, 30];
    a.state.zones = [-0.5, 1, 0];
    a.state.owners = [-1, 1, -1];
    b.unpack(a.pack());
    expect(b.state.scores).toEqual([12.5, 30]);
    expect(b.state.owners).toEqual([-1, 1, -1]);
  });

  it('each kind starts on its own supply point at the team base: pad, runway arming pad, motor pool', () => {
    const world = new World(0x1234567, 'arena');
    const m = new Match('tdm', world.arena!);
    const sites = world.arenaSupplies();
    for (const team of [0, 1] as const) {
      for (const v of [GROUND.mbt, JETS.f16, AIRCRAFT.medium]) {
        const kind = v === GROUND.mbt ? 'ground' : v === JETS.f16 ? 'jet' : 'heli';
        for (let slot = 0; slot < 12; slot++) {
          const s = m.spawnFor(team, v, slot);
          const own = sites.filter((q) => q.team === team && q.serves === kind);
          expect(own.some((q) => Math.hypot(q.x - s.x, q.z - s.z) < q.r)).toBe(true);
        }
      }
    }
  });

  it('every team spawns only at its own base', () => {
    const m = new Match('tdm', arena);
    for (const team of [0, 1] as const) {
      for (const v of [GROUND.mbt, JETS.f16, AIRCRAFT.medium]) {
        const s = m.spawnFor(team, v, 3);
        expect(Math.sign(s.x)).toBe(team === 0 ? -1 : 1);
      }
    }
  });
});
