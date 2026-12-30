/**
 * A finding drawn in the 3D view, as the engine's top lines (seven floats a vertex) and its numbers as words over
 * the view: the doorway, everybody's way through it, an angle as a fan of rays with its rim, lines between people.
 * Built on a pick, never per frame.
 */

import { create } from 'zustand';
import type { ManeuverTag } from '../insights/maneuver/lines';
import type { Finding, Tone, V3 } from './types';

type Rgb = [number, number, number];
type Lines = { data: Float32Array; count: number } | null;

/** Yellow, not red: worth a look, no verdict. The words and the numbers say it too, colour is never alone. */
const TONES: Record<Tone, Rgb> = { look: [1, 0.72, 0.2], good: [0.3, 0.9, 0.5], fact: [0.75, 0.82, 0.9] };
const DOOR: Rgb = [1, 1, 1];
/** The ways' colours, first in first. */
export const WAYS: Rgb[] = [[0.27, 0.78, 1], [1, 0.55, 0.85], [0.6, 0.95, 0.4], [1, 0.85, 0.35], [0.75, 0.6, 1], [1, 0.6, 0.4]];
/** Half a line's drawn width, m, and between two rays of a fan. */
const HALF = 0.012;
const RAY = 0.35;

export const useTeamLines = create<{ lines: Lines; tags: ManeuverTag[]; set: (l: { lines: Lines; tags: ManeuverTag[] } | null) => void }>((set) => ({
  lines: null,
  tags: [],
  set: (l) => set(l ?? { lines: null, tags: [] }),
}));

/** Words that stand somewhere in the picture: a door's or a room's name. */
export interface Label {
  at: V3;
  text: string;
}

/** `upm` world units a metre; `colours` the people's own, the same as their views on the floor (`paint.ts`). */
export function teamLines(f: Finding, upm: number, colours?: ReadonlyMap<number, Rgb>, labels: readonly Label[] = []): { lines: Lines; tags: ManeuverTag[] } {
  const out: number[] = [];
  const tags: ManeuverTag[] = [];
  const one = (a: V3, b: V3, c: Rgb, alpha: number) => out.push(a[0] * upm, a[1] * upm, a[2] * upm, ...c, alpha, b[0] * upm, b[1] * upm, b[2] * upm, ...c, alpha);
  const thick = (a: V3, b: V3, c: Rgb, alpha: number) => {
    const d = Math.hypot(b[0] - a[0], b[2] - a[2]);
    const [x, z] = d > 1e-6 ? [(-(b[2] - a[2]) / d) * HALF, ((b[0] - a[0]) / d) * HALF] : [HALF, 0];
    one(a, b, c, alpha);
    for (const [ox, oy, oz] of [[x, 0, z], [-x, 0, -z], [0, HALF, 0], [0, -HALF, 0]]) one([a[0] + ox, a[1] + oy, a[2] + oz], [b[0] + ox, b[1] + oy, b[2] + oz], c, alpha);
  };
  const order = new Map<number, number>();
  for (const m of f.marks) if (m.kind === 'number') order.set(m.person, m.n);
  const wayOf = (person: number) => colours?.get(person) ?? WAYS[((order.get(person) ?? 1) - 1) % WAYS.length];
  for (const m of f.marks) {
    if (m.kind === 'door') {
      const up = (p: V3): V3 => [p[0], p[1] + 2.05, p[2]];
      for (const [a, b] of [[m.a, m.b], [m.a, up(m.a)], [m.b, up(m.b)], [up(m.a), up(m.b)]]) thick(a, b, DOOR, 0.9);
    } else if (m.kind === 'line') {
      thick(m.a, m.b, TONES[m.tone], 0.95);
    } else if (m.kind === 'path') {
      const c = wayOf(m.person);
      for (let i = 1; i < m.points.length; i++) thick(m.points[i - 1], m.points[i], c, 0.95);
      const n = m.points.length;
      const b = m.points[n - 1];
      const a = m.points.slice(0, n - 1).reverse().find((p) => Math.hypot(b[0] - p[0], b[2] - p[2]) > 0.1);
      if (a) {
        const back = Math.atan2(a[2] - b[2], a[0] - b[0]);
        for (const s of [-0.5, 0.5]) thick(b, [b[0] + Math.cos(back + s) * 0.35, b[1], b[2] + Math.sin(back + s) * 0.35], c, 0.95);
      }
    } else if (m.kind === 'angle') {
      const c = TONES[m.tone];
      const rim = m.rim;
      for (let i = 0; i < rim.length; i++) {
        if (i === 0 || i === rim.length - 1) thick(m.from, rim[i], c, 0.95);
        if (i + 1 >= rim.length) continue;
        const [p, q] = [rim[i], rim[i + 1]];
        const [dp, dq] = [Math.hypot(p[0] - m.from[0], p[2] - m.from[2]), Math.hypot(q[0] - m.from[0], q[2] - m.from[2])];
        // Two rays that end on different walls have no rim between them.
        if (Math.abs(dp - dq) < 1.5) thick(p, q, c, 0.8);
        const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[2] - p[2]) / RAY));
        for (let k = i === 0 ? 1 : 0; k < n; k++) {
          // Shorter of the two between them: no ray goes through a wall.
          const u = k / n;
          const x = p[0] + (q[0] - p[0]) * u - m.from[0];
          const z = p[2] + (q[2] - p[2]) * u - m.from[2];
          const len = Math.hypot(x, z) || 1;
          const r = k ? Math.min(dp, dq, len) : dp;
          one(m.from, [m.from[0] + (x / len) * r, m.from[1], m.from[2] + (z / len) * r], c, 0.38);
        }
      }
    } else if (m.kind === 'number') tags.push({ x: m.at[0] * upm, y: m.at[1] * upm, z: m.at[2] * upm, text: String(m.n), rgb: wayOf(m.person) });
  }
  for (const l of labels) tags.push({ x: l.at[0] * upm, y: l.at[1] * upm, z: l.at[2] * upm, text: l.text, rgb: DOOR });
  return { lines: out.length ? { data: Float32Array.from(out), count: out.length / 7 } : null, tags };
}

let merged: { base: unknown; lines: unknown; out: { data: Float32Array; count: number } } | null = null;

/** The engine's top lines with the picked finding's after them (the same arrays again while neither changes). */
export function withTeamLines(base: Lines): Lines {
  const lines = useTeamLines.getState().lines;
  if (!lines) return base;
  if (!base) return lines;
  if (merged && merged.base === base && merged.lines === lines) return merged.out;
  const data = new Float32Array((base.count + lines.count) * 7);
  data.set(base.data.subarray(0, base.count * 7));
  data.set(lines.data.subarray(0, lines.count * 7), base.count * 7);
  merged = { base, lines, out: { data, count: base.count + lines.count } };
  return merged.out;
}
