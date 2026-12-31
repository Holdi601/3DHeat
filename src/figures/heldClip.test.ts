import { describe, expect, it } from 'vitest';
import { clipMesh, CLIP_KIND, readSkeleton, socketMatrix } from './clipFigure';
import { clipIndex, handSocket } from './clips';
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

  // Rainbow Six operators held nothing: their hand is a joint, and each weapon names its own place for it.
  it("lies in the hand by the item's own place for it: that place on the joint, its forward along y, its up along z", () => {
    const socket = { at: [-0.05, 0.02, 0.03], forward: [0, 0, -1], up: [0, 1, 0] };
    const grip = [0.2, 0.1, 0];
    const m = socketMatrix(socket, grip);
    // A point of the item, as the held build has it: from its grip.
    const place = (p: number[]) => [0, 1, 2].map((r) => [0, 1, 2].reduce((s, c) => s + m[r * 4 + c] * (p[c] - grip[c]), m[r * 4 + 3]));
    const near = (a: number[], b: number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 6));
    near(place(socket.at), [0, 0, 0]);
    near(place([-0.05, 0.02, -0.97]), [0, 1, 0]);
    near(place([-0.05, 1.02, 0.03]), [0, 0, 1]);
    // The barrel, along the item's x: the way the fingers point.
    near(place([0.95, 0.02, 0.03]), [1, 0, 0]);
    // An item that names no place: its grip in the palm.
    const none = socketMatrix(null, grip);
    near([none[3], none[7], none[11]], [0.085, 0.03, 0]);

    const model = lanternModel();
    const skeleton = readSkeleton(model)!;
    const built = meshOf(buildMeshFigure(figureFromModelGlb(model, 1) as MeshFigureData));
    const data = new Float32Array((built.count + 1) * MESH_STRIDE);
    data.set(built.data.subarray(0, built.count * MESH_STRIDE));
    // The item's vertex at its hand's place, where `holdItem` puts it: its grip on the person's (`at`).
    const at = [3, 5, 7] as const;
    data.set(at.map((x, i) => x + socket.at[i] - grip[i]), built.count * MESH_STRIDE);
    const out = clipMesh(data, built.count + 1, skeleton, { from: built.count, to: built.count + 1, joint: 1, grip: at, toJoint: m })!;
    // The lamp's joint was bound 1 m up.
    near(Array.from(out.subarray(built.count * MESH_STRIDE, built.count * MESH_STRIDE + 3)), [0, 1, 0].map(Math.fround));
  });

  it('the index carries the hand joint and the place for it, whole or not at all', () => {
    const clips = { format: 1, file: 'a.clips.glb', names: { idle: { seconds: 1 } }, hand: 'palm' };
    expect(clipIndex(clips)?.hand).toBe('palm');
    expect(clipIndex({ ...clips, hand: 3 })?.hand).toBeUndefined();
    const handR = { at: [0, 0, 1], forward: [0, 0, -1], up: [0, 1, 0] };
    expect(handSocket({ handR, muzzle: handR })).toEqual(handR);
    expect(handSocket({ handR: { ...handR, up: [0, 1] } })).toBeUndefined();
    expect(handSocket({ muzzle: handR })).toBeUndefined();
  });
});
