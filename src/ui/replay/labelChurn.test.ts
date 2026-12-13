import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The replay labels change their words at most ten times a second and are hidden, not thrown away, when not placed:
 * words made every frame, and labels made afresh each time they came back from under another, were laid out and read
 * back for the viewport every frame - the figures missed 60 fps at 1 million rows with the GPU mostly idle (capacity
 * benchmark 2026-12-13).
 */
describe('replay label churn', () => {
  const src = readFileSync(join(__dirname, 'ReplayOverlay.tsx'), 'utf8');

  it('makes words every few frames, not every frame', () => {
    const frames = Number(/const LABEL_TEXT_FRAMES = (\d+);/.exec(src)?.[1]);
    expect(frames).toBeGreaterThanOrEqual(4);
    expect(src).toMatch(/const period = Math\.max\(LABEL_TEXT_FRAMES,/);
  });

  it('hides a label it did not place and lets it go only after a while', () => {
    const at = src.indexOf('if (seen.has(person)) continue;');
    expect(at).toBeGreaterThan(0);
    const loop = src.slice(at, src.indexOf('\n    }', at));
    expect(loop).toMatch(/el\.style\.display = 'none'/);
    expect(loop).toMatch(/fno - since > LABEL_KEEP_FRAMES[\s\S]*el\.remove\(\)/);
    expect(Number(/const LABEL_KEEP_FRAMES = (\d+);/.exec(src)?.[1])).toBeGreaterThanOrEqual(60);
  });
});
