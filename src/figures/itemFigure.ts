/**
 * An item in a person's hands as a figure of its own, drawn beside the person with the person's own pose words: where
 * what they hold changes from row to row (Counter-Strike: a rifle, a knife, a grenade within seconds), a figure of each
 * person with each item (`holdItem.ts`) would be a mesh for every pair. Rigged as `LIMB.item` to the person's joints, so
 * it goes with the aim, the stance and the lean as the hands do; in its own look. One serves all people of a size.
 */

import type { Template } from './kit';
import { readyGrip } from './personRig';

type Three = [number, number, number];

/**
 * Where the hand holds an item, in its own frame: its origin where that lies within it, else where a long gun has its
 * grip (three tenths from the stock, a little under the middle).
 */
export function gripOf(t: Pick<Template, 'min' | 'max'>): Three {
  const inside = [0, 1, 2].every((i) => t.min[i] <= 0.01 && t.max[i] >= -0.01);
  if (inside) return [0, 0, 0];
  return [t.min[0] + 0.3 * (t.max[0] - t.min[0]), t.min[1] + 0.45 * (t.max[1] - t.min[1]), (t.min[2] + t.max[2]) / 2];
}

/** A size of person: legs, shoulders and arms to three centimetres. */
function sizeOf(person: Template): string {
  const p = person.rig!.points;
  const r = (x: number | undefined) => Math.round((x ?? 0) / 0.03);
  const g = readyGrip(person.rig!, person.min[1]);
  return [person.min[1], p.hip_l?.[1], p.knee_l?.[1], p.neck?.[1], ...(g ?? [])].map(r).join(',');
}

const made = new WeakMap<Template, Map<string, Template>>();

/** `item` (one of its builds) for a person's hands; null where the person has no free hand for it. */
export function itemFigure(person: Template, item: Template): Template | null {
  const rig = person.rig;
  if (!rig || rig.armed || item.bare) return null;
  let by = made.get(item);
  if (!by) made.set(item, (by = new Map()));
  const size = sizeOf(person);
  const hit = by.get(size);
  if (hit) return hit;
  const at = readyGrip(rig, person.min[1]);
  const tv = item.team.length / 7;
  const n = tv + item.fixed.length / 7;
  if (!at || !n) return null;
  const grip = gripOf(item);
  // Three points at the person's feet before it: the ground the pose goes by.
  const fixed = new Float32Array((n + 3) * 7);
  for (let i = 0; i < 3; i++) fixed[i * 7 + 1] = person.min[1];
  fixed.set(item.team, 21);
  fixed.set(item.fixed, 21 + item.team.length);
  for (let v = 3; v < n + 3; v++) for (let i = 0; i < 3; i++) fixed[v * 7 + i] += at[i] - grip[i];
  const out: Template = { ...item, domain: 'person', anchor: person.anchor, team: new Float32Array(0), teamN: undefined, teamJ: undefined, fixed, joints: undefined, fixedJ: undefined, coarse: undefined, far: undefined, tiny: undefined, fine: undefined, drawnAs: undefined, rig, held: n, triangles: item.triangles + 1 } as Template;
  if (item.fixedN || item.teamN) {
    out.fixedN = new Float32Array((n + 3) * 4);
    if (item.teamN) out.fixedN.set(item.teamN, 12);
    if (item.fixedN) out.fixedN.set(item.fixedN, 12 + tv * 4);
  }
  if (item.fixedX) {
    out.fixedX = new Float32Array((n + 3) * 2);
    out.fixedX.set(item.fixedX, 6 + tv * 2);
  }
  by.set(size, out);
  return out;
}
