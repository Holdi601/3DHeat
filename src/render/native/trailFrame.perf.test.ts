import { expect, it } from 'vitest';
import { DatasetBuilder } from '../../data/builder';
import { allocated } from '../../data/fixtures/allocated';
import { wideBattle } from '../../data/fixtures/wideBattles';
import { MotionModel } from '../../figures/motion';
import { arrayCurve } from './keptTrails';
import { OwnTrails } from './ownTrails';

// The browser's trails of 60 units took 1.1 ms a frame and left 227 kB of objects behind, a third of all a replay's
// frame did (2026-12-31): views of the packet, a number object per value handed on. 12 kB now.
it("a frame's trails leave next to nothing to collect", () => {
  const b = new DatasetBuilder(60_000);
  b.append(wideBattle(0, 60_000));
  const d = b.finish('trails');
  let m = MotionModel.of(d);
  for (let i = 0; !m && i < 10_000; i++) m = MotionModel.of(d);
  const c = arrayCurve(m!);
  const own = new OwnTrails(200_000);
  const eye = { x: 0, y: 300, z: 0, perUnit: 0.0006, flat: 0.01 };
  let t = 40;
  const bytes = allocated(1000, () => {
    own.kept.begin(c, (t += 1 / 60), 0.1, '', eye);
    for (let p = 0; p < 60; p++) own.kept.unit(p, 30, 0.5, 0.6, 0.7, 0.8, 2, null);
    own.draw();
  });
  expect(own.lines.count).toBeGreaterThan(5000);
  expect(bytes).toBeLessThan(60_000);
});
