/** Made-up rooms and people for the tests: walls, doorways, tracks. */

import type { Shape } from './sight';
import { HOLD, type Person, type TeamEvent, type TeamInput, type Track, type V3 } from './types';

/** An upright box, twelve triangles; every vertex its own. */
function box(out: number[], x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
  const c = (i: number): V3 => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0];
  for (const [a, b, d, e] of [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]) for (const i of [a, b, d, a, d, e]) out.push(...c(i));
}

/**
 * A room 8 m wide (x -4..4) and 6 m deep (z -6..0) under a roof, a hall before it (z 0..6), a doorway 1 m wide at
 * x = 0 in the wall at z = 0. One walks in towards -z: left is -x. `extra` more boxes; `leaf` a door in the doorway.
 */
export function room(o: { extra?: [number, number, number, number, number, number][]; leaf?: string } = {}): Shape {
  const t: number[] = [];
  box(t, -4.2, -0.2, -6.2, 4.2, 0, 6.2);
  box(t, -4.2, 2.8, -6.2, 4.2, 3, 6.2);
  box(t, -4.2, 0, -6.2, -4, 2.8, 6.2);
  box(t, 4, 0, -6.2, 4.2, 2.8, 6.2);
  box(t, -4, 0, -6.2, 4, 2.8, -6);
  box(t, -4, 0, 6, 4, 2.8, 6.2);
  box(t, -4, 0, -0.1, -0.5, 2.8, 0.1);
  box(t, 0.5, 0, -0.1, 4, 2.8, 0.1);
  box(t, -0.5, 2.1, -0.1, 0.5, 2.8, 0.1);
  for (const b of o.extra ?? []) box(t, ...b);
  const leaves: Shape['leaves'] = [];
  if (o.leaf) {
    const l: number[] = [];
    box(l, -0.5, 0, -0.03, 0.5, 2.1, 0.03);
    leaves.push({ name: o.leaf, tris: Float32Array.from(l) });
  }
  return shapeOf(t, leaves);
}

function shapeOf(t: number[], leaves: Shape['leaves']): Shape {
  const n = t.length / 3;
  const vertices = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) vertices.set(t.slice(i * 3, i * 3 + 3), i * 6);
  return { vertices, indices: Uint32Array.from({ length: n }, (_, i) => i), leaves };
}

/**
 * The room of `room()` with a second one to its right (x 4.2..10, z -6..0): a doorway 1 m wide at x = 4.1, z = -3,
 * with the door `side` in it (hinge at z = -3.5) when named. The hall is open to the sky with `yard`.
 */
export function house(o: { extra?: [number, number, number, number, number, number][]; side?: string; yard?: boolean } = {}): Shape {
  const t: number[] = [];
  box(t, -4.2, -0.2, -6.2, 10.2, 0, 6.2);
  box(t, -4.2, 2.8, -6.2, 10.2, 3, o.yard ? 0.1 : 6.2);
  box(t, -4.2, 0, -6.2, -4, 2.8, 6.2);
  box(t, 4, 0, 0, 4.2, 2.8, 6.2);
  box(t, 10, 0, -6.2, 10.2, 2.8, 0.1);
  box(t, -4, 0, -6.2, 10, 2.8, -6);
  box(t, -4, 0, 6, 4, 2.8, 6.2);
  box(t, -4, 0, -0.1, -0.5, 2.8, 0.1);
  box(t, 0.5, 0, -0.1, 10, 2.8, 0.1);
  box(t, -0.5, 2.1, -0.1, 0.5, 2.8, 0.1);
  box(t, 4, 0, -6, 4.2, 2.8, -3.5);
  box(t, 4, 0, -2.5, 4.2, 2.8, 0);
  box(t, 4, 2.1, -3.5, 4.2, 2.8, -2.5);
  for (const b of o.extra ?? []) box(t, ...b);
  const leaves: Shape['leaves'] = [];
  if (o.side) {
    const l: number[] = [];
    box(l, 4.07, 0, -3.5, 4.13, 2.1, -2.5);
    leaves.push({ name: o.side, tris: Float32Array.from(l) });
  }
  return shapeOf(t, leaves);
}

export interface Key {
  t: number;
  /** Feet, x and z. */
  at: [number, number];
  /** Degrees from straight ahead (-z), right positive. */
  look: number;
  state?: number;
  hold?: number;
}

/** A track through keys at 20 samples a second: walks between them, turns at once at each. */
export function track(person: number, keys: Key[], feet = 0): Track {
  const t: number[] = [];
  const p: number[] = [];
  const yaw: number[] = [];
  const state: number[] = [];
  const hold: number[] = [];
  const end = keys[keys.length - 1].t;
  for (let k = 0, i = 0; ; k++) {
    const s = keys[0].t + k * 0.05;
    if (s > end + 1e-6) break;
    while (i + 1 < keys.length && keys[i + 1].t <= s + 1e-6) i++;
    const a = keys[i];
    const b = keys[Math.min(i + 1, keys.length - 1)];
    const f = b.t > a.t ? (s - a.t) / (b.t - a.t) : 0;
    t.push(s);
    p.push(a.at[0] + (b.at[0] - a.at[0]) * f, feet, a.at[1] + (b.at[1] - a.at[1]) * f);
    yaw.push((a.look * Math.PI) / 180);
    state.push(a.state ?? 0);
    hold.push(a.hold ?? HOLD.up);
  }
  return { person, t: Float32Array.from(t), p: Float32Array.from(p), yaw: Float32Array.from(yaw), pitch: new Float32Array(t.length), state: Uint8Array.from(state), hold: Uint8Array.from(hold) };
}

/** Side 0 is judged; side 1 the other; civilians have side 2. */
export function input(people: { side: 0 | 1 | 2; keys: Key[] }[], events: Partial<TeamEvent>[] = [], over: Partial<TeamInput> = {}): TeamInput {
  const tracks = people.map((p, i) => track(i, p.keys));
  return {
    people: people.map((p, i): Person => ({ name: `P${i}`, side: p.side, role: p.side === 2 ? 'civilian' : 'team' })),
    rounds: [{ id: 0, label: 'm', t0: 0, t1: Math.max(...tracks.map((t) => t.t[t.t.length - 1])) }],
    tracks: [tracks],
    events: events.map((e): TeamEvent => ({ t: 0, round: 0, kind: 'shot', by: -1, to: -1, ...e })).sort((a, b) => a.t - b.t),
    sides: ['a', 'b', 'c'],
    judged: [0],
    hasStates: true,
    hasHold: true,
    ...over,
  };
}
