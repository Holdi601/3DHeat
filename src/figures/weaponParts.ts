/**
 * A weapon with what is fitted to it: scope, suppressor, grip, light, laser, magazine, each a unit of its own in the
 * model pack (kind `attachment`), put on the weapon as the game does it. The weapon's file holds its sockets and which
 * of its parts an attachment hides (the iron sight under a scope, the muzzle under a suppressor); the attachment's file
 * says which socket it takes, what it hides and by how much it is shifted on single weapons.
 *
 * `heldName.ts` `itemWithParts` names such a weapon. It keeps the weapon's own atlas; the attachments' looks go into
 * their vertices' colours, as an item's do in a person's hands (`holdItem.ts`).
 */

import type { ItemLook } from './holdItem';
import type { Template } from './kit';
import { buildMeshFigure, type MeshFigureData } from './meshfig';
import { placeOf } from './weaponFit';

/** A colour just short of `holdItem.ts` `WHITE`, which stands for a texture. */
const LIGHTEST = 0.84;

/** One attachment as `withParts` takes it: its data and its look, where it is made. */
export interface FittedPart {
  data: MeshFigureData;
  look?: ItemLook | null;
}

interface Placed {
  t: Template;
  at: number[];
  look: ItemLook | null;
}

function join(w: Template, parts: readonly Placed[]): Template {
  const wv = w.fixed.length / 7;
  const extra = parts.reduce((s, q) => s + (q.t.team.length + q.t.fixed.length) / 7, 0);
  if (!extra) return w;
  const fixed = new Float32Array((wv + extra) * 7);
  const fixedN = new Float32Array((wv + extra) * 4);
  fixed.set(w.fixed);
  if (w.fixedN) fixedN.set(w.fixedN);
  let v = wv;
  for (const { t, at: m, look } of parts) {
    // Turned only: a socket's scale is taken out of the normals.
    const k = [0, 1, 2].map((r) => 1 / (Math.hypot(m[r * 4], m[r * 4 + 1], m[r * 4 + 2]) || 1));
    for (const [d, n, team] of [
      [t.team, t.teamN, true],
      [t.fixed, t.fixedN, false],
    ] as const)
      for (let i = 0, j = 0; i < d.length; i += 7, j += 4, v++) {
        const o = v * 7;
        const own = !team && look && t.fixedX ? look.at(t.fixedX[(i / 7) * 2 + 1]) : null;
        const white = team || (d[i + 3] >= LIGHTEST && d[i + 4] >= LIGHTEST && d[i + 5] >= LIGHTEST);
        const mean = look?.mean ?? GUNMETAL;
        for (let r = 0; r < 3; r++) {
          fixed[o + r] = m[r * 4] * d[i] + m[r * 4 + 1] * d[i + 1] + m[r * 4 + 2] * d[i + 2] + m[r * 4 + 3];
          fixed[o + 3 + r] = Math.min(LIGHTEST, own ? own[r] : white ? mean[r] : d[i + 3 + r]);
          if (n) fixedN[v * 4 + r] = (m[r * 4] * n[j] + m[r * 4 + 1] * n[j + 1] + m[r * 4 + 2] * n[j + 2]) * k[r];
        }
        fixed[o + 6] = d[i + 6];
        if (n) fixedN[v * 4 + 3] = n[j + 3];
      }
  }
  const out: Template = { ...w, fixed, fixedN, triangles: w.triangles + extra / 3 };
  if (w.fixedX) {
    out.fixedX = new Float32Array((wv + extra) * 2);
    out.fixedX.set(w.fixedX);
  }
  if (w.fixedJ) {
    out.fixedJ = new Uint8Array(wv + extra);
    out.fixedJ.set(w.fixedJ);
  }
  return out;
}

/** What an attachment without a look is drawn in (`holdItem.ts` `ITEM_TONE`). */
const GUNMETAL = [0.16, 0.16, 0.17] as const;

/**
 * `weapon` with `parts` on it, every build of it; one the weapon has no socket for is left off. Its size stays the bare
 * weapon's: the hands hold it by that (`itemFigure.ts` `gripOf`, `supportOf`), not by a suppressor's end.
 */
export function withParts(weapon: MeshFigureData, parts: readonly FittedPart[]): Template {
  const fit = weapon.weapon;
  const put: { part: FittedPart; at: number[] }[] = [];
  const hidden = new Set<string>();
  for (const part of parts) {
    const a = part.data.attachment;
    if (!fit || !a) continue;
    const at = placeOf(fit, a);
    // One without a shape only takes a part away (a stock removed): it needs no socket.
    if (at) put.push({ part, at });
    else if (a.socket) continue;
    if (a.hides) hidden.add(a.hides);
  }
  const bare = hidden.size ? { ...weapon, hidden: [...hidden] } : weapon;
  const w = buildMeshFigure(bare);
  if (!put.length) return w;
  const made = put.map(({ part, at }) => ({ t: buildMeshFigure(part.data), at, look: part.look ?? null }));
  const level = (of: (t: Template) => Template | null | undefined): Placed[] => made.map((q) => ({ ...q, t: of(q.t) ?? q.t }));
  const once = <T>(f: () => T): (() => T) => {
    let has = false;
    let x: T;
    return () => (has ? x : ((has = true), (x = f())));
  };
  const out = join(w, made);
  if (w.coarse) out.coarse = once(() => join(w.coarse!(), level((t) => t.coarse?.())));
  if (w.far) out.far = once(() => join(w.far!(), level((t) => t.far?.())));
  if (w.fine)
    out.fine = once(() => {
      const f = w.fine!();
      return f && join(f, level((t) => t.fine?.()));
    });
  return out;
}
