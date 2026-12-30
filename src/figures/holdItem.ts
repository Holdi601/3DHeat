/**
 * A person holding an item: a model pack's person figure (free arms, `personRig.ts`) with a weapon or gadget model of
 * the same pack in the right hand, true size, as one figure (`heldName.ts` names it). The item's vertices go last in the
 * fixed part (`Template.held` counts them), its grip (the model's origin) where the right hand is at the ready
 * (`readyGrip`), its barrel along the person's forward; the mesh rigs them as `LIMB.item` (`instances.ts`, `rigMesh`),
 * so the pose turns them with the aim and the weapon state and puts them away while the hands hold nothing.
 *
 * The item is drawn in its materials' colours (a textured part, whose colour is the texture's, in a dark gunmetal), not
 * in its own atlas: a figure has one atlas, the person's.
 */

import type { Template } from './kit';
import { readyGrip } from './personRig';

/** The colour of an item's parts whose look is a texture (their own colour white) and of its parts without a look. */
export const ITEM_TONE: readonly [number, number, number] = [0.16, 0.16, 0.17];

/** An own colour at least this light on every channel is a texture's white, drawn as `ITEM_TONE`. */
const WHITE = 0.85;

/**
 * `person` with `item` in the right hand (`holdItem.ts`); the person as it is where it cannot hold one (no rig, a rig
 * that holds its own weapon, no right arm, a build whose triangles are elsewhere, no item). Its coarse and finest builds
 * hold the item's coarse and finest builds; the far and tiny builds (no rig) hold nothing.
 */
export function holdItem(person: Template, item: Template | null | undefined): Template {
  const rig = person.rig;
  if (!item || !rig || rig.armed || person.bare || item.bare || person.held) return person;
  const grip = readyGrip(rig, person.min[1]);
  const iv = (item.team.length + item.fixed.length) / 7;
  if (!grip || !iv) return person;
  const pv = person.fixed.length / 7;
  const fixed = new Float32Array((pv + iv) * 7);
  fixed.set(person.fixed);
  const fixedN = new Float32Array((pv + iv) * 4);
  if (person.fixedN) fixedN.set(person.fixedN);
  let v = pv;
  for (const [d, n, team] of [
    [item.team, item.teamN, true],
    [item.fixed, item.fixedN, false],
  ] as const) {
    for (let i = 0, j = 0; i < d.length; i += 7, j += 4, v++) {
      const o = v * 7;
      fixed[o] = d[i] + grip[0];
      fixed[o + 1] = d[i + 1] + grip[1];
      fixed[o + 2] = d[i + 2] + grip[2];
      const white = team || (d[i + 3] >= WHITE && d[i + 4] >= WHITE && d[i + 5] >= WHITE);
      fixed[o + 3] = white ? ITEM_TONE[0] : d[i + 3];
      fixed[o + 4] = white ? ITEM_TONE[1] : d[i + 4];
      fixed[o + 5] = white ? ITEM_TONE[2] : d[i + 5];
      fixed[o + 6] = d[i + 6];
      // Not turned: its normals as they are (none: lit by its face, as `finish` gives every build).
      if (n) fixedN.set(n.subarray(j, j + 4), v * 4);
    }
  }
  const out: Template = { ...person, fixed, fixedN, triangles: person.triangles + iv / 3, held: iv };
  // Its vertices in no joint, and in no place of the person's atlas (their own colours).
  if (person.fixedJ) {
    const jn = new Uint8Array(pv + iv);
    jn.set(person.fixedJ);
    out.fixedJ = jn;
  }
  if (person.fixedX) {
    const x = new Float32Array((pv + iv) * 2);
    x.set(person.fixedX);
    out.fixedX = x;
  }
  const coarse = person.coarse;
  if (coarse) {
    let c: Template | undefined;
    out.coarse = () => {
      if (c) return c;
      const pc = coarse();
      return (c = pc === person ? out : holdItem(pc, item.coarse?.() ?? item));
    };
  }
  const fine = person.fine;
  if (fine) {
    let f: Template | undefined;
    out.fine = () => {
      if (f) return f;
      const pf = fine();
      if (!pf) return null;
      return (f = pf === person ? out : holdItem(pf, item.fine?.() ?? item));
    };
  }
  return out;
}
