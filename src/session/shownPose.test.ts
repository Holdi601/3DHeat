import { describe, expect, it } from 'vitest';
import { presence, shownPose } from './presence';
import type { Pose } from './store';

const at = (x: number): Pose => ({ position: { x, y: 10, z: 0 }, forward: { x: 1, y: 0, z: 0 }, fov: 60, aspect: 1.5, ortho: false, orthoHeight: 0 });

/** A peer moving at 20 m/s whose frames arrive ten a second; this viewer draws at 60 a second. */
function run(id: number, frames: number) {
  const xs: number[] = [];
  for (let f = 0; f <= frames; f++) {
    const now = 1000 + f * (1000 / 60);
    // The frame of the last whole tenth of a second, as it arrived.
    const sent = Math.floor((now - 1000) / 100) * 100 + 1000;
    if (presence.get(id)?.at !== sent) presence.set(id, { pose: at((sent - 1000) * 0.02), cursor: null, cursorMoved: 0, tab: '', mode: '', at: sent });
    xs.push(shownPose(id, now)!.position.x);
  }
  return xs;
}

describe("a peer's camera as shown", () => {
  it('moves every frame at about their speed, not in tenth-of-a-second steps', () => {
    const xs = run(7, 120).slice(30);
    const steps = xs.slice(1).map((x, i) => x - xs[i]);
    const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
    // 20 m/s at 60 frames a second.
    expect(mean).toBeGreaterThan(0.25);
    expect(mean).toBeLessThan(0.42);
    expect(Math.min(...steps)).toBeGreaterThan(mean * 0.3);
    expect(Math.max(...steps)).toBeLessThan(mean * 2.5);
  });

  it('takes a cut (a jump far away) at once', () => {
    presence.set(9, { pose: at(0), cursor: null, cursorMoved: 0, tab: '', mode: '', at: 1 });
    shownPose(9, 10);
    presence.set(9, { pose: at(5000), cursor: null, cursorMoved: 0, tab: '', mode: '', at: 2 });
    expect(shownPose(9, 26)!.position.x).toBe(5000);
  });
});
