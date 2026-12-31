/**
 * A person holding an item: a model pack's person figure (free arms, `personRig.ts`) with a weapon or gadget model of
 * the same pack in the right hand, true size, as one figure (`heldName.ts` names it). The item's vertices go last in the
 * fixed part (`Template.held` counts them), its grip (the model's origin) where the right hand is at the ready
 * (`readyGrip`), its barrel along the person's forward; the mesh rigs them as `LIMB.item` (`instances.ts`, `rigMesh`),
 * so the pose turns them with the aim and the weapon state and puts them away while the hands hold nothing.
 *
 * A figure has one atlas, the person's: the item's own look goes into its vertices' colours instead (`ItemLook`, its
 * atlas sampled where each vertex sits in it, made in the pack worker: `itemLook.ts`). Without one, its textured parts
 * (their own colour white) are a dark gunmetal.
 */

import type { Template } from './kit';
import { readyGrip } from './personRig';
import { gripOf, supportOf } from './itemFigure';

/** The colour of an item's parts whose look is a texture (their own colour white) and of its parts without a look. */
export const ITEM_TONE: readonly [number, number, number] = [0.16, 0.16, 0.17];

/** An own colour at least this light on every channel is a texture's white, drawn as `ITEM_TONE`. */
const WHITE = 0.85;

/** An item's own look, to colour its vertices by (`itemLook.ts` makes it from the item's atlas). */
export interface ItemLook {
  /** The atlas's colour (sRGB 0..1) at a packed place (`skinLayout.ts` `packSkinUv`); null for no place. */
  at(uv: number): readonly [number, number, number] | null;
  /** Its textured cells' mean colour: for the parts and builds without atlas places (coarse ones, its bare hull). */
  mean: readonly [number, number, number];
}

/**
 * `person` with `item` in the right hand (`holdItem.ts`); the person as it is where it cannot hold one (no rig, a rig
 * that holds its own weapon, no right arm, a build whose triangles are elsewhere, no item). Its coarse and finest builds
 * hold the item's coarse and finest builds; the far and tiny builds (no rig) hold nothing.
 */
export function holdItem(person: Template, item: Template | null | undefined, look?: ItemLook | null): Template {
  const rig = person.rig;
  if (!item || !rig || rig.armed || person.bare || item.bare || person.held) return person;
  const grip = readyGrip(rig, person.min[1]);
  const iv = (item.team.length + item.fixed.length) / 7;
  if (!grip || !iv) return person;
  // Its grip where the hand is (`gripOf`: its origin where that lies within it), as when drawn beside the person.
  const g = gripOf(item);
  const at = [grip[0] - g[0], grip[1] - g[1], grip[2] - g[2]];
  const pv = person.fixed.length / 7;
  const plain = look?.mean ?? ITEM_TONE;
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
      fixed[o] = d[i] + at[0];
      fixed[o + 1] = d[i + 1] + at[1];
      fixed[o + 2] = d[i + 2] + at[2];
      // Its colour where its atlas has it (the texel times its material's colour), else its own; white is a texture's.
      const own = !team && look && item.fixedX ? look.at(item.fixedX[(i / 7) * 2 + 1]) : null;
      const white = team || (d[i + 3] >= WHITE && d[i + 4] >= WHITE && d[i + 5] >= WHITE);
      const c = own ?? (white ? plain : null);
      fixed[o + 3] = c ? c[0] : d[i + 3];
      fixed[o + 4] = c ? c[1] : d[i + 4];
      fixed[o + 5] = c ? c[2] : d[i + 5];
      fixed[o + 6] = d[i + 6];
      // Not turned: its normals as they are (none: lit by its face, as `finish` gives every build).
      if (n) fixedN.set(n.subarray(j, j + 4), v * 4);
    }
  }
  const sp = supportOf(item);
  const support: [number, number, number] = [sp.at[0] + at[0], sp.at[1] + at[1], sp.at[2] + at[2]];
  const out: Template = { ...person, fixed, fixedN, triangles: person.triangles + iv / 3, held: iv, support, supportEstimated: sp.estimated };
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
      return (c = pc === person ? out : holdItem(pc, item.coarse?.() ?? item, look));
    };
  }
  // The far build too where it has a rig: a game model's is drawn at 100 px, and the item was gone from the hands there.
  const far = person.far;
  if (far) {
    let r: Template | undefined;
    out.far = () => {
      if (r) return r;
      const pf = far();
      return (r = pf === person ? out : holdItem(pf, item.far?.() ?? item.coarse?.() ?? item, look));
    };
  }
  const fine = person.fine;
  if (fine) {
    let f: Template | undefined;
    out.fine = () => {
      if (f) return f;
      const pf = fine();
      if (!pf) return null;
      return (f = pf === person ? out : holdItem(pf, item.fine?.() ?? item, look));
    };
  }
  return out;
}
