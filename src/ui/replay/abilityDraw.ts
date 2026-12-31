/** The ability layer's geometry and names, apart from the page so they can be tested (`AbilityOverlay.tsx`). */

import type { WorldLabel } from '../../session/videoLabels';
import type { Dataset } from '../../state/types';
import { rowReader } from '../../data/packed';

/** Corners of a circle on the ground. */
const CORNERS = 48;

export type Project = (x: number, y: number, z: number) => { x: number; y: number } | null;

type Vec3 = readonly [number, number, number];

/**
 * A line through points as an SVG path, cut where it goes behind the camera ('' where all of it is): a camera close
 * behind a hero stands inside the larger areas round it. A closed line stays one piece, so its ground is filled.
 */
export function linePath(project: Project, points: readonly Vec3[]): string {
  let line = points;
  let on = line.map((w) => project(w[0], w[1], w[2]));
  if (!on.some(Boolean)) return '';
  const path = (run: readonly { x: number; y: number }[]) => run.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('');
  if (on.every(Boolean)) return path(on as { x: number; y: number }[]);
  const n = points.length - 1;
  const closed = n > 1 && points[0].every((v, i) => Math.abs(v - points[n][i]) < 1e-6 * (1 + Math.abs(v)));
  if (closed) {
    // Round from a corner that is out of view, so no piece in view is parted at the line's own start.
    const from = on.findIndex((p) => !p);
    line = Array.from({ length: n + 1 }, (_, i) => points[(from + i) % n]);
    on = line.map((w) => project(w[0], w[1], w[2]));
  }
  const runs: { x: number; y: number }[][] = [];
  let run: { x: number; y: number }[] | null = null;
  for (const [i, p] of on.entries()) {
    if (p) {
      if (!run) runs.push((run = []));
      const edge = i && !on[i - 1] ? lastSeen(project, line[i], line[i - 1]) : null;
      if (edge) run.push(edge);
      run.push(p);
    } else if (run) {
      const edge = lastSeen(project, line[i - 1], line[i]);
      if (edge) run.push(edge);
      run = null;
    }
  }
  return closed ? path(runs.flat()) : runs.map(path).join('');
}

/** Where the way from a point in view to one behind the camera leaves the view, on the picture. */
function lastSeen(project: Project, seen: Vec3, hidden: Vec3): { x: number; y: number } | null {
  let lo = 0;
  let hi = 1;
  let at: { x: number; y: number } | null = null;
  for (let i = 0; i < 8; i++) {
    const f = (lo + hi) / 2;
    const p = project(seen[0] + f * (hidden[0] - seen[0]), seen[1] + f * (hidden[1] - seen[1]), seen[2] + f * (hidden[2] - seen[2]));
    if (p) {
      at = p;
      lo = f;
    } else hi = f;
  }
  return at;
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

/** The grid cell `Placer` sorts written boxes by, CSS pixels. */
const READ_CELL = 64;

/** Whether a box lies at least partly in the picture. */
export const inPicture = (i: Written, width: number, height: number) => i.x > -i.w && i.x < width + i.w && i.y > -i.h && i.y < height + i.h;

/**
 * Words written one after another where each can be read: one that would lie over a word written before is counted
 * at the first written it lies over (`more`). The written ones are kept by the cells of a grid they cover, so
 * thousands of words (a fight's events) are weighed against the few near each, not against all written before.
 */
export class Placer<T extends Written> {
  readonly out: { item: T; more: number }[] = [];
  private readonly cells = new Map<number, number[]>();
  private readonly cols: number;
  constructor(width: number) {
    this.cols = Math.ceil((width + 2 * READ_CELL) / READ_CELL) + 1;
  }
  private span(i: Written, f: (cell: number) => void): void {
    const x0 = Math.max(-1, Math.floor((i.x - i.w / 2) / READ_CELL));
    const x1 = Math.min(this.cols - 2, Math.floor((i.x + i.w / 2) / READ_CELL));
    const y0 = Math.floor((i.y - i.h / 2) / READ_CELL);
    const y1 = Math.floor((i.y + i.h / 2) / READ_CELL);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) f(y * this.cols + x + 1);
  }
  /** Written whatever lies under it (placed already by its owner). */
  add(item: T): void {
    const j = this.out.push({ item, more: 0 }) - 1;
    this.span(item, (c) => {
      const list = this.cells.get(c);
      if (list) list.push(j);
      else this.cells.set(c, [j]);
    });
  }
  /** Written if it lies over none written, else counted at the first written it lies over; whether written. */
  place(item: T): boolean {
    let hit = -1;
    const out = this.out;
    this.span(item, (c) => {
      for (const j of this.cells.get(c) ?? []) {
        const o = out[j].item;
        if ((hit < 0 || j < hit) && Math.abs(o.x - item.x) * 2 < o.w + item.w && Math.abs(o.y - item.y) * 2 < o.h + item.h) hit = j;
      }
    });
    if (hit >= 0) {
      out[hit].more++;
      return false;
    }
    this.add(item);
    return true;
  }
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
  const room = new Placer<T>(width);
  for (const item of items.filter((i) => inPicture(i, width, height)).sort((a, b) => rank(a) - rank(b))) room.place(item);
  const out = room.out;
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
    const ids = rowReader(col);
    const seen = new Set<number>();
    for (let r = 0; r < d.count; r++) {
      const key = d.personId[r] * 65536 + ids(r);
      if (seen.has(key)) continue;
      seen.add(key);
      const name = plain(col.categories[ids(r)] ?? '');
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
