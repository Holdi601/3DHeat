import { describe, expect, it } from 'vitest';
import { brokeFree, INPUT_WINDOW_MS } from './followFree';
import { useSessionStore } from './store';

const at = (x: number, y: number, z: number, orthoHeight = 0) => ({ position: { x, y, z }, orthoHeight });

describe('following is a choice (user test 2026-12-12, S5)', () => {
  it('nobody follows the host by default', () => {
    expect(useSessionStore.getState().sync.camera).toBe(false);
    expect(useSessionStore.getState().followPeer).toBe(null);
  });

  it('moving the camera oneself breaks free: keys, wheel, pan', () => {
    const set = at(100, 50, -20);
    expect(brokeFree(set, at(103, 50, -20), 1000, 1010)).toBe(true);
    // A parallel view zoomed by the wheel (its height, not its place).
    expect(brokeFree(at(0, 300, 0, 200), at(0, 300, 0, 160), 1000, 1050)).toBe(true);
  });

  it('turning to look around does not, nor rounding, nor a move nobody made by hand', () => {
    const set = at(100, 50, -20);
    expect(brokeFree(set, at(100, 50, -20), 1000, 1010)).toBe(false);
    expect(brokeFree(set, at(100.001, 50, -20), 1000, 1010)).toBe(false);
    // Far from the origin, a float's rounding is bigger than a centimetre.
    expect(brokeFree(at(80000, 50, 0), at(80000.5, 50, 0), 1000, 1010)).toBe(false);
    // Moved, but no input of the person's just now (a load framing the data, a caster's camera).
    expect(brokeFree(set, at(140, 50, -20), 1000, 1000 + INPUT_WINDOW_MS + 1)).toBe(false);
    expect(brokeFree(set, at(140, 50, -20), -Infinity, 1000)).toBe(false);
    // Nothing placed yet (the first frame of a follow).
    expect(brokeFree(null, at(140, 50, -20), 1000, 1010)).toBe(false);
  });
});
