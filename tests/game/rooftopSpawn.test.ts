import { describe, expect, it } from 'vitest';
import { Game } from '../../src/game/game';
import { helipadsNear } from '../../src/world/structures';
import { World } from '../../src/world/world';

const world = new World(424242);

/** Game's start-point rules on a real world, with a chosen set of fallen buildings. */
function game(fallen: { x: number; z: number; hx: number; hz: number; cos: number; sin: number; base: number }[]) {
  const g = Object.create(Game.prototype) as Game & Record<string, unknown>;
  Object.assign(g, { world, buildings: { fallen: () => fallen }, team: 0, aircraft: {}, foot: { from: null }, deployed: null as unknown });
  return g;
}

describe('rooftop pads and fallen buildings', () => {
  const all = helipadsNear(world, 0, 0, 30000);
  const roof = all.find((p) => p.kind === 'roof')!;
  /** The building under that pad, fallen: 24 m square, standing on ground 20 m below the roof. */
  const under = () => ({ x: roof.x, z: roof.z, hx: 12, hz: 12, cos: 1, sin: 0, base: roof.y - 20 });

  it('the world has a rooftop pad to test with', () => {
    expect(roof).toBeTruthy();
  });

  it('a rooftop pad on a fallen building is no longer offered; the others still are', () => {
    const g = game([under()]);
    const offered = g.helipads(0, 0, 30000);
    const at = (p: { x: number; z: number }) => p.x === roof.x && p.z === roof.z;
    expect(offered.some(at)).toBe(false);
    // Every other rooftop pad is still there.
    expect(offered.filter((p) => p.kind === 'roof').length).toBe(all.filter((p) => p.kind === 'roof').length - 1);
    expect(offered.filter((p) => p.kind === 'ground').length).toBe(all.filter((p) => p.kind === 'ground').length);
  });

  it('respawning at a pad whose building fell starts from the nearest pad still there', () => {
    const g = game([under()]);
    let used: { x: number; z: number } | null = null;
    g.lastPad = { x: roof.x, z: roof.z, y: roof.y, heading: roof.heading, name: roof.name };
    (g as unknown as { deploy: (d: unknown, at: { x: number; z: number }) => void }).deploy = (_d, at) => (used = at);
    g.respawn();
    expect(used).not.toBeNull();
    expect(Math.hypot(used!.x - roof.x, used!.z - roof.z)).toBeGreaterThan(1);
  });

  it('a helicopter that set down off-centre on that roof does not respawn on the rubble', () => {
    const g = game([under()]);
    let used: { x: number; z: number } | null = null;
    // Landed 7 m east and 5 m north of the pad's centre, still on the roof.
    g.lastPad = { x: roof.x + 7, z: roof.z - 5, y: roof.y, heading: 0, name: 'Last helipad' };
    (g as unknown as { deploy: (d: unknown, at: { x: number; z: number }) => void }).deploy = (_d, at) => (used = at);
    g.respawn();
    expect(Math.hypot(used!.x - (roof.x + 7), used!.z - (roof.z - 5))).toBeGreaterThan(1);
  });

  it('a spot on the ground beside a fallen building is still a fine place to start', () => {
    const g = game([under()]);
    let used: { x: number; z: number } | null = null;
    const beside = { x: roof.x + 30, z: roof.z, y: roof.y - 20, heading: 0, name: 'Field' };
    g.lastPad = beside;
    (g as unknown as { deploy: (d: unknown, at: { x: number; z: number }) => void }).deploy = (_d, at) => (used = at);
    g.respawn();
    expect(used).toEqual(beside);
  });
});
