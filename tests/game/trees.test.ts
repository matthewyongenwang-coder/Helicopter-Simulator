import { describe, expect, it } from 'vitest';
import { ColliderSet, type SolidHit } from '../../src/game/colliders';
import { packIds, Trees, unpackId } from '../../src/game/trees';
import { TREE_STRIDE, treeKey, type ForestCell } from '../../src/world/forest';
import { ColliderKind } from '../../src/world/structures';

/** A forest cell at (512, 512) with two broadleaves 20 m apart. */
function forest(): ForestCell {
  const trees = new Float32Array(2 * TREE_STRIDE);
  trees.set([100, 10, 100, 1, 0, 40, 40], 0);
  trees.set([120, 10, 100, 1, 0, 41, 40], TREE_STRIDE);
  return { cx: 2, cz: 2, x0: 512, z0: 512, trees };
}

const hit = (): SolidHit => ({ t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, kind: 0, cell: '', o: 0 } as SolidHit);

describe('trees', () => {
  it('a trunk stops a round; shooting it long enough fells it, and the way is then clear', () => {
    const set = new ColliderSet();
    const trees = new Trees(set);
    trees.addCell(forest());
    const h = hit();
    // Level with the trunk, 2 m up, from the side.
    expect(set.segment(612 - 30, 12, 612, 612 + 30, 12, 612, h)).toBe(true);
    expect(h.kind).toBe(ColliderKind.Trunk);
    let rounds = 0;
    while (set.segment(612 - 30, 12, 612, 612 - 1, 12, 612, h) || set.segment(612 - 30, 12, 612, 612 + 1, 12, 612, h)) {
      trees.shot(h, 11);
      if (++rounds > 100) break;
    }
    expect(rounds).toBeGreaterThan(5);
    expect(rounds).toBeLessThan(40);
    expect(trees.felled.has(treeKey(40, 40))).toBe(true);
    expect(trees.fresh).toEqual([treeKey(40, 40)]);
    const ev = trees.takeEvents();
    expect(ev).toHaveLength(1);
    expect(ev[0].tree.x).toBeCloseTo(612);
    // The other tree still stands.
    expect(set.segment(632 - 30, 12, 612, 632 + 30, 12, 612, h)).toBe(true);
  });

  it('a tree is never a floor', () => {
    const set = new ColliderSet();
    new Trees(set).addCell(forest());
    expect(set.topAt(612, 612, 100)).toBe(-Infinity);
  });

  it('stays down when its cell streams out and back in, and when restored from a save', () => {
    const set = new ColliderSet();
    const trees = new Trees(set);
    trees.addCell(forest());
    trees.blast(612, 11, 612, 3000, 6);
    expect(trees.felled.has(treeKey(40, 40))).toBe(true);
    trees.removeCell(2, 2);
    trees.addCell(forest());
    const h = hit();
    expect(set.segment(612 - 30, 12, 612, 612 + 5, 12, 612, h)).toBe(false);

    const set2 = new ColliderSet();
    const again = new Trees(set2);
    again.restore([...trees.felled, 'junk']);
    again.addCell(forest());
    expect(set2.segment(612 - 30, 12, 612, 612 + 5, 12, 612, h)).toBe(false);
    expect(again.takeEvents()).toHaveLength(0);
  });

  it('a heavy vehicle driving into a tree pushes it over', () => {
    const set = new ColliderSet();
    const trees = new Trees(set);
    trees.addCell(forest());
    trees.ram(612 - 4, 612, 1, 0, 5, 2);
    expect(trees.felled.has(treeKey(40, 40))).toBe(true);
    expect(trees.felled.has(treeKey(41, 40))).toBe(false);
  });

  it('felled trees go over the wire in short ids and come back the same', () => {
    const keys = Array.from({ length: 11 }, (_, i) => treeKey(-1234 + i * 977, 5678 - i * 311));
    const ids = packIds(keys);
    for (const id of ids) expect(id.length).toBeLessThan(48);
    expect(ids.flatMap(unpackId)).toEqual(keys);

    const set = new ColliderSet();
    const trees = new Trees(set);
    trees.addCell(forest());
    for (const id of packIds([treeKey(41, 40)])) trees.fellRemote(id);
    const ev = trees.takeEvents();
    expect(ev).toHaveLength(1);
    expect(ev[0].remote).toBe(true);
    // Not passed on again.
    expect(trees.fresh).toHaveLength(0);
  });
});
