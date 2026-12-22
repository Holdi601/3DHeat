/**
 * A figure's tiny build: its far build cut to a few hundred triangles, for a unit a few dozen pixels long on screen
 * (`detail.ts`). Two thousand game models in view drew 25-32 million vertices as their far builds (thousands of
 * triangles each); as tiny builds they are a few hundred each.
 *
 * Cut by edge collapse (meshoptimizer's quadric-error simplifier, normals weighed in), allowed across colour and
 * texture seams, small loose bits (antennas, rails) pruned; where that stops short of the aim, finished by its coarser
 * grid cut. Each corner left keeps the far build's colour, normal, atlas place and joint, so the tiny build is lit,
 * painted and turned as the far one is: drawn at the length the two change (`detail.ts` `tinyBelowPx`), they differ
 * on screen less than the far and coarse builds do where those change (by `raster.ts` over 40 pack models: mean
 * OKLab difference 2.1 against 2.6 at 40 px). A moving part's corners never meet another part's: a turret still turns.
 *
 * Made in the pack worker with the far build (`packWorker.ts`), never on the page's thread.
 */

import { MeshoptSimplifier } from "meshoptimizer/simplifier";
import type { Template } from "./kit";

/** The triangles a tiny build aims at. */
export const TINY_TRIANGLES = 600;
/** A tiny build is kept only where it is at most this share of the far build's triangles; else the far one is light enough. */
export const TINY_MAX_SHARE = 0.6;

interface Part {
  d: Float32Array;
  n?: Float32Array;
  j?: Uint8Array;
  x?: Float32Array;
}

/** Resolves once the simplifier `tinyBuild` uses can run. */
export const tinyReady: Promise<void> = MeshoptSimplifier.ready;

/** One part welded: its distinct corners (every attribute alike) and its triangles as indices into them. */
function weld(p: Part): {
  first: Int32Array;
  pos: Float32Array;
  nrm: Float32Array;
  idx: Uint32Array;
} {
  const verts = p.d.length / 7;
  // Each corner's words (bit for bit): position and colour, normal and gloss, joint, look.
  const d = new Uint32Array(p.d.buffer, p.d.byteOffset, p.d.length);
  const n = p.n
    ? new Uint32Array(p.n.buffer, p.n.byteOffset, p.n.length)
    : null;
  const x = p.x
    ? new Uint32Array(p.x.buffer, p.x.byteOffset, p.x.length)
    : null;
  const words = (v: number, out: number[]): number[] => {
    out.length = 0;
    for (let k = 0; k < 7; k++) out.push(d[v * 7 + k]);
    if (n) for (let k = 0; k < 4; k++) out.push(n[v * 4 + k]);
    if (p.j) out.push(p.j[v]);
    if (x) out.push(x[v * 2], x[v * 2 + 1]);
    return out;
  };
  const byHash = new Map<number, number[]>();
  const first: number[] = [];
  const idx = new Uint32Array(verts);
  const a: number[] = [];
  const b: number[] = [];
  for (let v = 0; v < verts; v++) {
    words(v, a);
    let h = 0x811c9dc5;
    for (const w of a) h = Math.imul(h ^ w, 0x01000193);
    let list = byHash.get(h);
    if (!list) byHash.set(h, (list = []));
    let s = -1;
    for (const c of list) {
      words(first[c], b);
      if (a.every((w, k) => w === b[k])) {
        s = c;
        break;
      }
    }
    if (s < 0) {
      s = first.length;
      first.push(v);
      list.push(s);
    }
    idx[v] = s;
  }
  const pos = new Float32Array(first.length * 3);
  const nrm = new Float32Array(first.length * 3);
  first.forEach((v, s) => {
    pos.set(p.d.subarray(v * 7, v * 7 + 3), s * 3);
    if (p.n) nrm.set(p.n.subarray(v * 4, v * 4 + 3), s * 3);
  });
  return { first: Int32Array.from(first), pos, nrm, idx };
}

/** The triangles `idx` of the welded `w` cut to about `target` indices: edge collapse, then the grid cut where that stops short. */
function cut(
  w: ReturnType<typeof weld>,
  idx: Uint32Array,
  target: number,
  prune: boolean,
): Uint32Array {
  let [out] = MeshoptSimplifier.simplifyWithAttributes(
    idx,
    w.pos,
    3,
    w.nrm,
    3,
    [0.5, 0.5, 0.5],
    null,
    target,
    1,
    prune ? ["Permissive", "Prune"] : ["Permissive"],
  );
  if (out.length > target * 1.5)
    [out] = MeshoptSimplifier.simplifySloppy(out, w.pos, 3, null, target, 1);
  return out;
}

/**
 * `out` (the cut of the welded `w`, `j` its corners' joints) with each moving part it lost put back, cut alone and
 * unpruned: to the pruning a gun is a small loose bit, and with meshoptimizer 1.2 a tank's tiny build had no gun.
 */
function keepJoints(
  j: Uint8Array,
  w: ReturnType<typeof weld>,
  out: Uint32Array,
  tris: number,
): Uint32Array {
  const jointOf = (corner: number) => j[w.first[corner]];
  const kept = new Set<number>();
  for (let i = 0; i < out.length; i += 3) kept.add(jointOf(out[i]));
  const lost = new Map<number, number[]>();
  for (let i = 0; i < w.idx.length; i += 3) {
    const k = jointOf(w.idx[i]);
    if (kept.has(k)) continue;
    let list = lost.get(k);
    if (!list) lost.set(k, (list = []));
    list.push(w.idx[i], w.idx[i + 1], w.idx[i + 2]);
  }
  if (!lost.size) return out;
  const share = tris / (w.idx.length / 3);
  const parts: Uint32Array[] = [out];
  for (const list of lost.values()) {
    const idx = Uint32Array.from(list);
    const back = cut(w, idx, Math.max(1, Math.round((idx.length / 3) * share)) * 3, false);
    parts.push(back.length ? back : idx);
  }
  const all = new Uint32Array(parts.reduce((s, a) => s + a.length, 0));
  let o = 0;
  for (const a of parts) {
    all.set(a, o);
    o += a.length;
  }
  return all;
}

/** `p` down to about `tris` triangles by edge collapse (quadric error), then by a coarser cut where that stops short. */
function simplifyPart(p: Part, tris: number): Part {
  const w = weld(p);
  const target = Math.max(3, Math.round(tris) * 3);
  let out = cut(w, w.idx, target, true);
  if (p.j) out = keepJoints(p.j, w, out, tris);
  const n = out.length;
  const d = new Float32Array(n * 7);
  const nn = p.n ? new Float32Array(n * 4) : undefined;
  const jj = p.j ? new Uint8Array(n) : undefined;
  const xx = p.x ? new Float32Array(n * 2) : undefined;
  for (let i = 0; i < n; i++) {
    const v = w.first[out[i]];
    d.set(p.d.subarray(v * 7, v * 7 + 7), i * 7);
    if (nn) nn.set(p.n!.subarray(v * 4, v * 4 + 4), i * 4);
    if (jj) jj[i] = p.j![v];
    if (xx) xx.set(p.x!.subarray(v * 2, v * 2 + 2), i * 2);
  }
  return { d, n: nn, j: jj, x: xx };
}

/**
 * The tiny build of `far` (`tinyReady` first), with its bounds, joints and anchor; null where the cut leaves more than
 * `TINY_MAX_SHARE` of its triangles (a figure light already) or nothing.
 */
export function tinyBuild(
  far: Template,
  target = TINY_TRIANGLES,
): Template | null {
  if (!(far.triangles > 0)) return null;
  const team: Part = { d: far.team, n: far.teamN, j: far.teamJ };
  const fixed: Part = {
    d: far.fixed,
    n: far.fixedN,
    j: far.fixedJ,
    x: far.fixedX,
  };
  const tt = far.team.length / 21;
  const share = Math.min(1, target / far.triangles);
  const tp = tt ? simplifyPart(team, tt * share) : team;
  const fp =
    far.triangles - tt
      ? simplifyPart(fixed, (far.triangles - tt) * share)
      : fixed;
  const tris = (tp.d.length + fp.d.length) / 21;
  if (tris === 0 || tris > far.triangles * TINY_MAX_SHARE) return null;
  const out: Template = {
    team: tp.d,
    fixed: fp.d,
    min: [...far.min],
    max: [...far.max],
    anchor: far.anchor,
    triangles: tris,
  };
  if (tp.n) out.teamN = tp.n;
  if (fp.n) out.fixedN = fp.n;
  if (far.joints) {
    out.joints = far.joints;
    out.teamJ = tp.j ?? new Uint8Array(tp.d.length / 7);
    out.fixedJ = fp.j ?? new Uint8Array(fp.d.length / 7);
  }
  if (fp.x) out.fixedX = fp.x;
  return out;
}
