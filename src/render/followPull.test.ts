import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FollowPull, PULL_MARGIN_M, PULL_MIN_M, clearDistance } from './followPull';
import { Inspector } from './inspector';
import type { ModelLevel } from './level';
import { turnedLevel } from '../state/levelFit';
import { indexArrived, indexToSend, levelIndexBuffers, prebuiltIndex, runToEnd, surfaceIndexSteps, type LevelIndexHolder } from './levelIndex';

describe('the follow camera pulled in front of a wall', () => {
  it('stays where it was set while nothing is in the way', () => {
    expect(clearDistance(null, 4, 1)).toBe(4);
    expect(clearDistance(1, 4, 1)).toBe(4);
    expect(clearDistance(NaN, 4, 1)).toBe(4);
  });

  it('comes in to just this side of the surface met', () => {
    expect(clearDistance(0.5, 4, 1)).toBeCloseTo(2 - PULL_MARGIN_M, 9);
    // In centimetres, a figure drawn twice its size: everything scales.
    expect(clearDistance(0.75, 800, 200)).toBeCloseTo(600 - PULL_MARGIN_M * 200, 6);
  });

  it('never nearer than a little off the unit: there the follow cut does the rest', () => {
    expect(clearDistance(0.01, 4, 1)).toBe(PULL_MIN_M);
    expect(clearDistance(0, 4, 1)).toBe(PULL_MIN_M);
    // Nor further than asked when the distance set is shorter than that.
    expect(clearDistance(0.01, 0.4, 1)).toBe(0.4);
  });

  it('a wall right behind a person in a doorway: the camera stays far enough to show them whole, not their back alone', () => {
    // The mission's doorway: a wall 0.85 m behind the player put the camera 0.6 m off, their back filling the picture.
    expect(PULL_MIN_M).toBeGreaterThanOrEqual(1.4);
    expect(clearDistance(0.85 / 3.5, 3.5, 1)).toBeGreaterThanOrEqual(1.4);
  });

  it('is there at once on the first frame and on a new unit', () => {
    const p = new FollowPull();
    expect(p.step(4, 2, 1 / 60)).toBe(2);
    expect(p.step(4, 4, 1 / 60, true)).toBe(4);
  });

  it('follows the wheel at once while the line is clear', () => {
    const p = new FollowPull();
    p.step(4, 4, 1 / 60);
    expect(p.step(6, 6, 1 / 60)).toBe(6);
    expect(p.step(3, 3, 1 / 60)).toBe(3);
  });

  it('glides in quickly and out gently, without a jump or an overshoot', () => {
    const p = new FollowPull();
    p.step(4, 4, 1 / 60);
    const dt = 1 / 60;
    let last = 4;
    let t = 0;
    let inAt = -1;
    while (t < 1) {
      const d = p.step(4, 1.5, dt);
      t += dt;
      expect(d).toBeLessThanOrEqual(last + 1e-9);
      expect(d).toBeGreaterThanOrEqual(1.5 - 1e-9);
      // No step bigger than a share of the way in a frame.
      expect(last - d).toBeLessThan(0.5);
      if (inAt < 0 && d < 1.55) inAt = t;
      last = d;
    }
    expect(inAt).toBeGreaterThan(0);
    expect(inAt).toBeLessThan(0.45);
    // The line clears: back out, slower than it came in.
    let outAt = -1;
    t = 0;
    while (t < 4) {
      const d = p.step(4, 4, dt);
      t += dt;
      expect(d).toBeGreaterThanOrEqual(last - 1e-9);
      expect(d).toBeLessThanOrEqual(4);
      if (outAt < 0 && d > 3.95) outAt = t;
      last = d;
    }
    expect(outAt).toBeGreaterThan(inAt);
    expect(last).toBe(4);
    // Back out, the wheel is followed at once again.
    expect(p.step(5, 5, dt)).toBe(5);
  });

  it('glides the same at any frame rate', () => {
    const a = new FollowPull();
    const b = new FollowPull();
    a.step(4, 4, 0.01);
    b.step(4, 4, 0.01);
    a.step(4, 1, 0.1);
    for (let k = 0; k < 10; k++) b.step(4, 1, 0.01);
    expect(a.dist).toBeCloseTo(b.dist, 9);
  });

  it('the engine asks the line every frame of a chase or orbit follow, and the spring places the camera', () => {
    const src = readFileSync('src/render/engine.ts', 'utf8');
    expect(src).toContain('this.inspector.firstSolid(');
    expect(src).toContain('const back = this.followPull.step(want, clearDistance(hit, want, scale), dt, jump || !this.followCam);');
    expect(src).toContain('this.followPull.reset();');
  });
});

/** A 40 x 40 floor at y 0 and a wall 3 high across x -10..10 at z 5. */
function room(): ModelLevel {
  const v = [
    [-20, 0, -20],
    [20, 0, -20],
    [20, 0, 20],
    [-20, 0, 20],
    [-10, 0, 5],
    [10, 0, 5],
    [10, 3, 5],
    [-10, 3, 5],
  ];
  return {
    kind: 'model',
    name: 'room.glb',
    vertices: new Float32Array(v.flatMap((p) => [...p, 0, 1, 0])),
    indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
    structureIndices: new Uint32Array([4, 5, 6, 4, 6, 7]),
    bounds: { minX: -20, minY: 0, minZ: -20, maxX: 20, maxY: 3, maxZ: 20 },
  } as unknown as ModelLevel;
}

describe('the line from the unit to the camera, on the level', () => {
  it('meets the wall between them, and nothing when the line passes beside it', async () => {
    const inspector = new Inspector();
    inspector.setLevel(room());
    // Nothing to ask until the index is built (in idle time): the cut alone then.
    let hit = inspector.firstSolid(0, 0.9, 0, 0, 2, 10);
    for (let k = 0; k < 200 && hit === null; k++) {
      await new Promise((r) => setTimeout(r, 5));
      hit = inspector.firstSolid(0, 0.9, 0, 0, 2, 10);
    }
    expect(hit).not.toBeNull();
    expect(hit!).toBeCloseTo(0.5, 3);
    // Beside the wall, over it, and the floor is not in the way of a line above it.
    expect(inspector.firstSolid(15, 0.9, 0, 15, 2, 10)).toBeNull();
    expect(inspector.firstSolid(0, 3.5, 0, 0, 4, 10)).toBeNull();
    // Without a level, nothing.
    const none = new Inspector();
    expect(none.firstSolid(0, 0.9, 0, 0, 2, 10)).toBeNull();
  });

  it("has the wall from the first frame when the level came with the worker's index (Ready or Not door, 2026-12-31)", () => {
    // As the model worker makes it: over copies of the level's sets, handed over whole.
    const level = room();
    const index = runToEnd(surfaceIndexSteps({ vertices: level.vertices.slice(), indices: level.indices.slice(), structureIndices: level.structureIndices!.slice() }));
    expect(levelIndexBuffers(index).length).toBeGreaterThan(2);
    const holder: LevelIndexHolder = { index: null };
    const withIndex = { ...level, lineIndex: holder } as ModelLevel;
    const inspector = new Inspector();
    inspector.setLevel(withIndex);
    // Not arrived yet: nothing to ask (the page's own build is started meanwhile).
    expect(inspector.firstSolid(0, 0.9, 0, 0, 2, 10)).toBeNull();
    // Arrived: the very next question meets the wall, with no idle time in between.
    holder.index = indexArrived(indexToSend(index), level);
    expect(inspector.firstSolid(0, 0.9, 0, 0, 2, 10)).toBeCloseTo(0.5, 3);
    // A replay's struck parts make a new level object over the same vertices: it keeps the index.
    const struck = { ...withIndex, indices: level.indices.slice() } as ModelLevel;
    const again = new Inspector();
    again.setLevel(struck);
    expect(again.firstSolid(0, 0.9, 0, 0, 2, 10)).toBeCloseTo(0.5, 3);
    // An index made for other vertices is never taken.
    expect(prebuiltIndex({ vertices: new Float32Array(6), lineIndex: holder })).toBeNull();
    // Nor by a level turned or sized since: as many vertices, elsewhere (its clicks met the surface as it was before).
    expect(prebuiltIndex(turnedLevel(withIndex, { turn: true, scale: 1 }))).toBeNull();
  });

  it('the model worker sends the index after the level, and the loader hands it on', () => {
    const worker = readFileSync('src/data/modelWorker.ts', 'utf8');
    expect(worker).toContain("kind: 'index'");
    expect(worker.indexOf("kind: 'index', index")).toBeGreaterThan(worker.lastIndexOf("kind: 'done'"));
    expect(readFileSync('src/data/modelLoader.ts', 'utf8')).toContain('lineIndex: holder');
    expect(readFileSync('src/ui/panels/LevelPanel.tsx', 'utf8')).toContain('lineIndex: m.lineIndex');
  });
});
