import { describe, expect, it, vi } from 'vitest';
import { applyPose, followK } from './presence';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Engine } from '../render/engine';
import type { Pose } from './store';

const pose = (x: number): Pose => ({ position: { x, y: 50, z: 0 }, forward: { x: 0, y: -1, z: 0 }, fov: 60, aspect: 1.5, ortho: false, orthoHeight: 0 });

function engineAt(p: Pose) {
  let cur = p;
  const set = vi.fn((position: Pose['position'], forward: Pose['forward']) => {
    cur = { ...cur, position, forward };
  });
  const e = { camera: { projection: 'perspective', orthoHeight: 0, moved: false }, cameraPose: () => cur, setCameraPose: set, setProjection: vi.fn() };
  return { e: e as unknown as Engine, set };
}

describe('following a camera smoothly', () => {
  it('moves towards the pose followed', () => {
    const { e, set } = engineAt(pose(0));
    applyPose(e, pose(100), 0.5);
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0][0].x).toBe(50);
  });

  it('leaves the camera be once there, so it comes to rest (and the heat is metered)', () => {
    const { e, set } = engineAt(pose(100.004));
    applyPose(e, pose(100), 0.2);
    expect(set).not.toHaveBeenCalled();
  });
});

describe('a follow begun (camera smoke 2026-12-13: Esc "stays free" failed 2 of 5)', () => {
  // The follow's first frame took the time since the last follow ended as its frame time (up to a second): the camera
  // was at the leader in one step - at where the leader had been, its newest place still on the way over a slow line.
  it('its first step is one frame long, however long ago the last follow ended', () => {
    const k = followK(1000, 61_000, true);
    expect(k).toBeCloseTo(1 - Math.exp(-16 / 70), 6);
    expect(k).toBeLessThan(0.25);
    const { e, set } = engineAt(pose(0));
    applyPose(e, pose(56), k);
    expect(set.mock.calls[0][0].x).toBeLessThan(14);
  });

  it('later frames by time: a slow frame catches up as a fast one would have, up to a second', () => {
    expect(followK(1000, 1016, false)).toBeCloseTo(1 - Math.exp(-16 / 70), 6);
    expect(followK(1000, 1200, false)).toBeCloseTo(1 - Math.exp(-200 / 70), 6);
    expect(followK(1000, 9000, false)).toBeCloseTo(1 - Math.exp(-1000 / 70), 6);
    expect(followK(0, 5000, false)).toBeCloseTo(1 - Math.exp(-16 / 70), 6);
  });

  it('the follow driver steps by followK with the follow\'s first frame marked', () => {
    const src = readFileSync(join(__dirname, '..', 'ui', 'session', 'SessionLayer.tsx'), 'utf8');
    expect(src).toMatch(/const fresh = id !== led\.current\.id;/);
    expect(src).toMatch(/applyPose\(engine, shownPose\(id, now\) \?\? p\.pose, followK\(last, now, fresh\)\);/);
  });
});
