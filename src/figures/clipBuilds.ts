/**
 * A figure's builds with their vertices bound to its joints, for the pack worker: the mesh it is drawn by when its
 * pack's clips move it (`clipFigure.ts`), and an item in its hands with it.
 */

import { clipMesh, socketMatrix, type HeldPart, type ModelSkeleton } from "./clipFigure";
import { clipSource } from "./clipSets";
import { heldSocket } from "./figurepack";
import { meshOf } from "./instances";
import type { Template } from "./kit";
import type { PackMesh } from "./packWorker";
import { ITEM_JOINT } from "./peoplePose";
import { heldRigOf, readyGrip } from "./personRig";

/** A figure's builds bound to its joints, each once, and which of them the full, coarse and far ones are. */
export function clipBuilds(t: Template, m: ModelSkeleton, name: string): [PackMesh[], number[]] {
  const builds = [t, t.coarse?.() ?? null, t.far?.() ?? null];
  const lods: Template[] = [];
  const at = builds.map((b) => (b ? (lods.includes(b) ? lods.indexOf(b) : lods.push(b) - 1) : -1));
  const own = clipSource(name)?.hand;
  const joint = m.skeleton.names.indexOf(own ?? ITEM_JOINT);
  const meshes: PackMesh[] = [];
  for (const b of lods) {
    // Without its rig: that cuts triangles across the knees and elbows, where the model has no vertices.
    const mesh = meshOf({ ...b, rig: undefined });
    let held: HeldPart | undefined;
    if (b.held && joint >= 0) {
      // A held figure's name is no unit's: its person's rig, which placed the item's grip.
      const rig = heldRigOf(name);
      const grip = rig && readyGrip(rig, b.min[1]);
      const n = b.fixed.length / 7;
      // By the item's own place for the hand, where the figure's hand is a joint and no weapon's one is.
      const lies = own ? heldSocket(name) : null;
      if (grip) held = { from: n - b.held, to: n, joint, grip, ...(lies ? { toJoint: socketMatrix(lies.socket, lies.grip) } : {}) };
    }
    const data = clipMesh(mesh.data, mesh.count, m, held);
    if (!data) throw new Error("a build does not fit its joints");
    meshes.push({ data, count: mesh.count });
  }
  return [meshes, at];
}
