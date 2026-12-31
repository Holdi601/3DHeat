/**
 * A situation drawn in the 3D view, as the engine's top lines (seven floats a
 * vertex, merged with the other lines by `withSuspicionLines`): the player's
 * way (light blue) and the enemy's (red), the line between them every
 * quarter second - green where the player could see the enemy, yellow where
 * they could know of them another way (a sound, a team-mate, the radar), red
 * where nothing told them - the way the player looked (white), and a cross
 * where the enemy made a sound (bright if the player could hear it).
 * Rebuilt on a pick, never per frame.
 */

import { create } from 'zustand';
import { toWorld } from '../match/objectives';
import type { AxisMapping } from '../state/types';
import { tablePoint, type ExplainResult } from './explain';
import { dirOf } from './kit';

type Lines = { data: Float32Array; count: number } | null;

export const useSuspicionLines = create<{ lines: Lines; set: (l: Lines) => void }>((set) => ({ lines: null, set: (lines) => set({ lines }) }));

const PLAYER: [number, number, number] = [0.35, 0.8, 1];
const ENEMY: [number, number, number] = [1, 0.3, 0.3];
const SEEN: [number, number, number] = [0.3, 1, 0.4];
const KNOWN: [number, number, number] = [1, 0.85, 0.25];
const HIDDEN: [number, number, number] = [1, 0.2, 0.25];
const VIEW: [number, number, number] = [1, 1, 1];
const SOUND: [number, number, number] = [1, 0.9, 0.3];

export function situationLines(e: ExplainResult, axes: AxisMapping | null | undefined): Lines {
  const out: number[] = [];
  const w = (p: number[]) => toWorld(tablePoint(e, p), axes);
  const seg = (a: number[], b: number[], c: [number, number, number], alpha: number) => {
    const A = w(a);
    const B = w(b);
    out.push(A[0], A[1], A[2], ...c, alpha, B[0], B[1], B[2], ...c, alpha);
  };
  const s = e.samples;
  for (let k = 1; k < s.length; k++) {
    seg(s[k - 1].eye, s[k].eye, PLAYER, 0.95);
    const a = s[k - 1].target;
    const b = s[k].target;
    if (a && b) seg(a, b, ENEMY, 0.95);
  }
  for (let k = 0; k < s.length; k += 2) {
    const x = s[k];
    const d = dirOf(x.yaw, x.pitch);
    // Six metres of the look, more where the fight is far away (tanks, ships, aircraft).
    const far = x.target ? Math.max(6, 0.15 * Math.hypot(x.target[0] - x.eye[0], x.target[1] - x.eye[1], x.target[2] - x.eye[2])) : 6;
    seg(x.eye, [x.eye[0] + d[0] * far, x.eye[1] + d[1] * far, x.eye[2] + d[2] * far], VIEW, 0.8);
    if (!x.target) continue;
    const c = x.seen ? SEEN : x.know ? KNOWN : HIDDEN;
    seg(x.eye, x.target, c, x.seen ? 0.5 : 0.85);
  }
  for (const snd of e.sounds) {
    const r = 0.4;
    const p = snd.pos;
    const a = snd.heard ? 1 : 0.35;
    seg([p[0] - r, p[1], p[2]], [p[0] + r, p[1], p[2]], SOUND, a);
    seg([p[0], p[1] - r, p[2]], [p[0], p[1] + r, p[2]], SOUND, a);
    seg([p[0], p[1], p[2]], [p[0], p[1], p[2] + r * 2], SOUND, a);
  }
  if (!out.length) return null;
  return { data: Float32Array.from(out), count: out.length / 7 };
}

let merged: { base: unknown; lines: unknown; out: { data: Float32Array; count: number } } | null = null;

/** The engine's top lines with the situation's after them (the same arrays again while neither changes). */
export function withSuspicionLines(base: Lines): Lines {
  const lines = useSuspicionLines.getState().lines;
  if (!lines) return base;
  if (!base) return lines;
  if (merged && merged.base === base && merged.lines === lines) return merged.out;
  const data = new Float32Array((base.count + lines.count) * 7);
  data.set(base.data.subarray(0, base.count * 7));
  data.set(lines.data.subarray(0, lines.count * 7), base.count * 7);
  merged = { base, lines, out: { data, count: base.count + lines.count } };
  return merged.out;
}
