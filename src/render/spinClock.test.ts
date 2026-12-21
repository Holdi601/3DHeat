import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { advanceSpin, spinSeconds } from './spinClock';

describe("the spinning parts' clock", () => {
  it('runs while playing and holds while paused', () => {
    const t0 = spinSeconds();
    advanceSpin(0.5, true);
    expect(spinSeconds()).toBeCloseTo(t0 + 0.5);
    advanceSpin(3, false);
    expect(spinSeconds()).toBeCloseTo(t0 + 0.5);
  });
  it('wraps within the hour', () => {
    advanceSpin(3599.9, true);
    expect(spinSeconds()).toBeLessThan(3600);
  });
  it('is the one all three renderers draw by', () => {
    for (const f of ['webgl2/figures.ts', 'webgpu/renderer.ts', 'native/nativeRenderer.ts']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(src).toContain('spinSeconds()');
      expect(src).not.toContain('performance.now() / 1000) % 3600');
    }
  });
});
