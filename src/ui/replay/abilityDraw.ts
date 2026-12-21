/** The ability layer's geometry and names, apart from the page so they can be tested (`AbilityOverlay.tsx`). */

import type { WorldLabel } from '../../session/videoLabels';
import type { Dataset } from '../../state/types';

/** Corners of a circle on the ground. */
const CORNERS = 48;

export type Project = (x: number, y: number, z: number) => { x: number; y: number } | null;

type Vec3 = readonly [number, number, number];

/** A circle on the ground as points in the world. `part`: 0..1 of it, from its far side; whole, its end is its start. */
export function circlePoints(at: Vec3, radius: number, part = 1, corners = CORNERS): [number, number, number][] {
  const n = Math.max(1, Math.round(corners * Math.min(1, part)));
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / corners) * 2 * Math.PI;
    return [at[0] + Math.sin(a) * radius, at[1], at[2] - Math.cos(a) * radius];
  });
}

/** A line through points as an SVG path; '' where a part of it is behind the camera. */
export function linePath(project: Project, points: readonly Vec3[]): string {
  let d = '';
  for (const [i, w] of points.entries()) {
    const p = project(w[0], w[1], w[2]);
    if (!p) return '';
    d += `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
  }
  return d;
}

/** The same line as pairs of ends in the world, as the native viewport takes lines (`labels/layer.ts` `segments`). */
export function lineEnds(points: readonly Vec3[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < points.length; i++) out.push(...points[i], ...points[i + 1]);
  return out;
}

/** The same line for the members watching as video: a label a piece. */
export function videoLine(points: readonly Vec3[], colour: string, dash = ''): WorldLabel[] {
  const st = { stroke: colour, width: '2', ...(dash ? { dash } : {}) };
  return points.slice(1).map((q, i) => ({ p: [...points[i]], q: [...q], t: '', g: '', k: '', st }));
}

/** Corners a circle needs `px` wide on screen: fewer far off, where nobody sees them. */
export function cornersFor(px: number): number {
  return px > 160 ? CORNERS : px > 40 ? 24 : 12;
}

/** Something written at a place on screen: its box's middle, its size, and how far it is from the eye. */
export interface Written {
  key: number;
  x: number;
  y: number;
  w: number;
  h: number;
  far: number;
}

/**
 * What of `items` is written so that everything can be read: the nearest first, whatever would lie over one that is
 * there already left out and counted at it (`more`: "+2"). No fixed number: as many as the picture has room for. What
 * lies outside the picture is left out uncounted. `was`: the keys written last time, which keep their place against
 * one only a little nearer, so two of a distance do not take turns; it is set to those written now.
 */
export function readable<T extends Written>(items: readonly T[], width: number, height: number, was: Set<number>): { item: T; more: number }[] {
  const rank = (i: T) => (was.has(i.key) ? i.far * 0.8 : i.far);
  const over = (a: Written, b: Written) => Math.abs(a.x - b.x) * 2 < a.w + b.w && Math.abs(a.y - b.y) * 2 < a.h + b.h;
  const out: { item: T; more: number }[] = [];
  for (const item of items.filter((i) => i.x > -i.w && i.x < width + i.w && i.y > -i.h && i.y < height + i.h).sort((a, b) => rank(a) - rank(b))) {
    const hit = out.find((o) => over(o.item, item));
    if (hit) hit.more++;
    else out.push({ item, more: 0 });
  }
  was.clear();
  for (const o of out) was.add(o.item.key);
  return out;
}

const plain = (s: string) => s.toLowerCase().replace(/^npc_dota_/, '').replace(/^hero_/, '').replace(/[^a-z0-9]/g, '');

const heroes = new WeakMap<Dataset, Map<string, number[]>>();

/** The persons who play each hero, by the hero's plain name (column `hero`). */
export function heroPersons(d: Dataset): Map<string, number[]> {
  let out = heroes.get(d);
  if (out) return out;
  out = new Map();
  const col = d.attrs.find((a) => a.kind === 'category' && /^hero$/i.test(a.name.trim()));
  if (col?.categories && d.personId) {
    const ids = col.data as Uint32Array;
    const seen = new Set<number>();
    for (let r = 0; r < d.count; r++) {
      const key = d.personId[r] * 65536 + ids[r];
      if (seen.has(key)) continue;
      seen.add(key);
      const name = plain(col.categories[ids[r]] ?? '');
      if (name) out.set(name, [...(out.get(name) ?? []), d.personId[r]]);
    }
  }
  heroes.set(d, out);
  return out;
}

/** Who a target's name means: `nameOf` gives the display name of the game's id. -1: no hero, or several play it. */
export function targetPerson(d: Dataset, target: string, nameOf: (id: string) => string): number {
  if (!target) return -1;
  const by = heroPersons(d);
  const hit = by.get(plain(nameOf(`npc_dota_${target}`))) ?? by.get(plain(target));
  return hit?.length === 1 ? hit[0] : -1;
}
