/**
 * A figure's builds with their vertices bound to its joints, for the pack worker: the mesh it is drawn by when its
 * pack's clips move it (`clipFigure.ts`), and an item in its hands with it.
 */

import { clipMesh, holdMatrix, socketMatrix, type HeldPart, type ModelSkeleton } from "./clipFigure";
import { clipSource } from "./clipSets";
import { heldLights, heldSocket } from "./figurepack";
import type { HeldLight } from "./gunBeams";
import { meshOf } from "./instances";
import type { Template } from "./kit";
import type { PackMesh } from "./packWorker";
import { ITEM_JOINT } from "./peoplePose";
import { heldRigOf, readyGrip } from "./personRig";
import { chain } from "./weaponFit";

/** The joint that holds a figure's item; -1: it has none. */
const jointOf = (m: ModelSkeleton, name: string): number => m.skeleton.names.indexOf(clipSource(name)?.hand ?? ITEM_JOINT);

/** The lights and lasers on the weapon in a figure's hands, bound as the weapon is (`gunBeams.ts`). */
export function clipLights(m: ModelSkeleton, name: string): HeldLight[] {
  const joint = jointOf(m, name);
  const l = joint >= 0 ? heldLights(name) : [];
  const lies = l.length ? heldSocket(name) : null;
  if (!lies) return [];
  const hold = holdMatrix(m, { joint, ...(clipSource(name)?.hand ? { toJoint: socketMatrix(lies.socket, lies.grip) } : {}) });
  const g = lies.grip;
  // Seen from the item's grip, as its vertices are; along the item's own x, the way its barrel points.
  return hold ? l.map((x) => ({ ...x, at: chain(Array.from(hold), [1, 0, 0, x.at[0] - g[0], 0, 1, 0, x.at[1] - g[1], 0, 0, 1, x.at[2] - g[2]]), joint, joints: m.skeleton.names.length })) : [];
}

/** A figure's builds bound to its joints, each once, and which of them the full, coarse and far ones are. */
export function clipBuilds(t: Template, m: ModelSkeleton, name: string): [PackMesh[], number[]] {
  const builds = [t, t.coarse?.() ?? null, t.far?.() ?? null];
  const lods: Template[] = [];
  const at = builds.map((b) => (b ? (lods.includes(b) ? lods.indexOf(b) : lods.push(b) - 1) : -1));
  const own = clipSource(name)?.hand;
  const joint = jointOf(m, name);
  const meshes: PackMesh[] = [];
  for (const b of lods) {
    // Without its rig: that cuts triangles across the knees and elbows, where the model has no vertices.
    const mesh = meshOf({ ...b, rig: undefined, bound: true });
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
