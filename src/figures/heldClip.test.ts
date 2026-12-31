import { describe, expect, it } from 'vitest';
import { clipMesh, CLIP_KIND, readSkeleton } from './clipFigure';
import { heldName } from './heldName';
import { MESH_STRIDE, meshOf } from './instances';
import { lanternModel } from './lantern.testkit';
import { buildMeshFigure, type MeshFigureData } from './meshfig';
import { figureFromModelGlb } from './modelpack';
import { heldRigOf, packRigOf, setPackRigs, type PersonRig } from './personRig';

// A person holding an item is drawn with their pack's clips only where the item's vertices are bound to the hand's
// joint: they stand where the model has none. Found on Ready or Not suspects, who held nothing when followed.
describe('held items in clip builds', () => {
  it("a held figure's rig is its person's: the pack's rigs know only the person", () => {
    const rig = { armed: false, pose: 'apose', points: {} } as unknown as PersonRig;
    const person = 'SK_Gas_Zion_body@model:readyornot:zion';
    const held = heldName(person, 'item@model:readyornot:primary_calico');
    setPackRigs(new Map([[person, rig]]));
    try {
      expect(packRigOf(held)).toBeUndefined();
      expect(heldRigOf(held)).toBe(rig);
      expect(heldRigOf(person)).toBe(rig);
      expect(heldRigOf('nobody')).toBeUndefined();
    } finally {
      setPackRigs(new Map());
    }
  });

  it("an item larger than the model's few stray vertices binds to its joint; unbound it spoils the build", () => {
    const model = lanternModel();
    const skeleton = readSkeleton(model)!;
    const built = meshOf(buildMeshFigure(figureFromModelGlb(model, 1) as MeshFigureData));
    // An item a fifth the size of the person, away from every vertex of the model, last in the mesh as `holdItem` puts it.
    const extra = Math.ceil(built.count / 5);
    const data = new Float32Array((built.count + extra) * MESH_STRIDE);
    data.set(built.data.subarray(0, built.count * MESH_STRIDE));
    for (let v = 0; v < extra; v++) {
      const o = (built.count + v) * MESH_STRIDE;
      data.set([3 + v * 0.001, 5, 7], o);
      data[o + 8] = 1;
    }
    const count = built.count + extra;
    expect(clipMesh(data, count, skeleton)).toBeNull();
    const joint = 0;
    const out = clipMesh(data, count, skeleton, { from: built.count, to: count, joint, grip: [3, 5, 7] })!;
    expect(out).not.toBeNull();
    for (let v = built.count; v < count; v++) {
      expect(out[v * MESH_STRIDE + 12]).toBe(CLIP_KIND);
      expect(out[v * MESH_STRIDE + 13]).toBe(joint);
      expect(out[v * MESH_STRIDE + 16]).toBe(1);
    }
  });
});
