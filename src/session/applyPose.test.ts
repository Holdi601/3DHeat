import { describe, expect, it, vi } from 'vitest';
import { applyPose } from './presence';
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
