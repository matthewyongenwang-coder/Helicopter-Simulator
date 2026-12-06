import { describe, expect, it } from 'vitest';
import { Game } from '../../src/game/game';
import { helipadsNear } from '../../src/world/structures';
import { World } from '../../src/world/world';

const world = new World(424242);

/** Game's start-point rules on a real world, with a chosen set of fallen buildings. */
function game(fallen: { x: number; z: number }[]) {
  const g = Object.create(Game.prototype) as Game & Record<string, unknown>;
  Object.assign(g, { world, buildings: { fallen: () => fallen }, team: 0, aircraft: {}, deployed: null as unknown });
  return g;
}

describe('rooftop pads and fallen buildings', () => {
  const all = helipadsNear(world, 0, 0, 30000);
  const roof = all.find((p) => p.kind === 'roof')!;

  it('the world has a rooftop pad to test with', () => {
    expect(roof).toBeTruthy();
  });

  it('a rooftop pad on a fallen building is no longer offered; the others still are', () => {
    const g = game([{ x: roof.x, z: roof.z }]);
    const offered = g.helipads(0, 0, 30000);
    const at = (p: { x: number; z: number }) => p.x === roof.x && p.z === roof.z;
    expect(offered.some(at)).toBe(false);
    // Every other rooftop pad is still there.
    expect(offered.filter((p) => p.kind === 'roof').length).toBe(all.filter((p) => p.kind === 'roof').length - 1);
    expect(offered.filter((p) => p.kind === 'ground').length).toBe(all.filter((p) => p.kind === 'ground').length);
  });

  it('respawning at a pad whose building fell starts from the nearest pad still there', () => {
    const g = game([{ x: roof.x, z: roof.z }]);
    let used: { x: number; z: number } | null = null;
    g.lastPad = { x: roof.x, z: roof.z, y: roof.y, heading: roof.heading, name: roof.name };
    (g as unknown as { deploy: (d: unknown, at: { x: number; z: number }) => void }).deploy = (_d, at) => (used = at);
    g.respawn();
    expect(used).not.toBeNull();
    expect(Math.hypot(used!.x - roof.x, used!.z - roof.z)).toBeGreaterThan(1);
  });
});
