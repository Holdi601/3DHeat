import { expect, it } from 'vitest';
import { clipBuilds } from './clipBuilds';
import { clipMesh, readSkeleton } from './clipFigure';
import { meshOf } from './instances';
import { lanternModel } from './lantern.testkit';
import { buildMeshFigure, type MeshFigureData } from './meshfig';
import { figureFromModelGlb } from './modelpack';
import type { PersonRig } from './personRig';

// Two Deadlock heroes ran on the built walk though their clips were there: the rig cut their long triangles at the
// knees, and the new vertices are none of the model's.
it('a figure with a rig binds as the model has it, not as cut at its knees and elbows', () => {
  const model = lanternModel();
  const skeleton = readSkeleton(model)!;
  const t = buildMeshFigure(figureFromModelGlb(model, 1) as MeshFigureData);
  const rig: PersonRig = {
    armed: false, pose: 'apose',
    points: { pelvis: [0, 0.95, 0], neck: [0, 1.7, 0], hip_l: [0, 0.9, -0.2], hip_r: [0, 0.9, 0.2], knee_l: [0, 0.5, -0.2], knee_r: [0, 0.5, 0.2], ankle_l: [0, 0.08, -0.2], ankle_r: [0, 0.08, 0.2] },
  };
  const bare = meshOf(t).count;
  t.rig = rig;
  const cut = meshOf({ ...t });
  expect(cut.count).toBeGreaterThan(bare);
  expect(clipMesh(cut.data, cut.count, skeleton)).toBeNull();
  const [meshes, at] = clipBuilds(t, skeleton, 'bramblewick');
  expect(at[0]).toBe(0);
  expect(meshes[0].count).toBe(bare);
});
