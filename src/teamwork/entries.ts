/** Who went through which doorway when, and the entries of a team made of it. */

import { flat, gaveUp, isDown, posAt } from './kit';
import type { Door, Track, V3 } from './types';

export interface Crossing {
  door: number;
  /** 1 along `Door.through`, -1 against it. */
  dir: 1 | -1;
  t: number;
  person: number;
}

/** Sure to be on one side of a doorway from here, m. */
const SURE = 0.3;

/** One person's walks through the doorways of a round. */
export function crossingsOf(tr: Track, doors: readonly Door[], feet: number): Crossing[] {
  const out: Crossing[] = [];
  const p = tr.p;
  doors.forEach((d, door) => {
    let was = 0;
    let wasT = 0;
    let last = 0;
    let at = NaN;
    for (let i = 0; i < tr.t.length; i++) {
      const x = p[i * 3] - d.at[0];
      const z = p[i * 3 + 2] - d.at[2];
      const s = x * d.through[0] + z * d.through[1];
      const l = x * d.along[0] + z * d.along[1];
      if (Math.abs(s) > 4 || Math.abs(l) > d.width / 2 + 3 || Math.abs(p[i * 3 + 1] - feet - d.at[1]) > 1.3) {
        was = 0;
        last = 0;
        continue;
      }
      if (last !== 0 && Math.sign(s) !== Math.sign(last) && s !== 0) {
        const f = last / (last - s);
        const j = i - 1;
        const lx = (p[j * 3] + (p[i * 3] - p[j * 3]) * f - d.at[0]) * d.along[0] + (p[j * 3 + 2] + (p[i * 3 + 2] - p[j * 3 + 2]) * f - d.at[2]) * d.along[1];
        at = Math.abs(lx) <= d.width / 2 + 0.3 ? tr.t[j] + (tr.t[i] - tr.t[j]) * f : NaN;
        if (Number.isNaN(at)) was = 0; // round the wall, not through the door
      }
      if (Math.abs(s) >= SURE) {
        const now = Math.sign(s);
        if (was !== 0 && now !== was && Number.isFinite(at) && at >= wasT) out.push({ door, dir: now as 1 | -1, t: at, person: tr.person });
        was = now;
        wasT = tr.t[i];
      }
      if (s !== 0) last = s;
    }
  });
  return out.sort((a, b) => a.t - b.t);
}

export type Went = 'left' | 'right' | 'straight';
export interface Entry {
  door: number;
  dir: 1 | -1;
  side: number;
  round: number;
  people: { person: number; t: number; went: Went }[];
}

/** People through a door this close after one another (s) made one entry. */
export const TOGETHER = 8;

/** Which way someone turned after the doorway: where they stood 1.5 m on, or after 2 s. */
export function wentTo(tr: Track, d: Door, dir: 1 | -1, t: number): Went {
  let at: V3 | null = null;
  for (let dt = 0.1; dt <= 2.01; dt += 0.1) {
    const p = posAt(tr, t + dt);
    if (!p) break;
    at = p;
    if (flat(d.at, p) >= 1.5 + d.width / 2) break;
  }
  if (!at) return 'straight';
  const f = [d.through[0] * dir, d.through[1] * dir];
  const x = at[0] - d.at[0];
  const z = at[2] - d.at[2];
  const ahead = x * f[0] + z * f[1];
  const right = -x * f[1] + z * f[0];
  if (Math.abs(right) < 0.5 || Math.abs(right) < Math.max(0, ahead) * 0.5) return 'straight';
  return right > 0 ? 'right' : 'left';
}

/** The entries of one round: a side's first time through a doorway in a direction, with those who followed. */
export function entriesOf(round: number, tracks: readonly Track[], doors: readonly Door[], sideOf: (person: number) => number, feet: number): { entries: Entry[]; crossings: Crossing[] } {
  const crossings = tracks.flatMap((tr) => crossingsOf(tr, doors, feet)).sort((a, b) => a.t - b.t);
  const byPerson = new Map(tracks.map((tr) => [tr.person, tr]));
  const entries: Entry[] = [];
  const seen = new Set<string>();
  crossings.forEach((c, i) => {
    const side = sideOf(c.person);
    const key = `${side}|${c.door}|${c.dir}`;
    if (seen.has(key)) return;
    const tr = byPerson.get(c.person)!;
    if (isDown(tr, c.t) || gaveUp(tr, c.t)) return;
    seen.add(key);
    const people = [{ person: c.person, t: c.t, went: wentTo(tr, doors[c.door], c.dir, c.t) }];
    for (let j = i + 1; j < crossings.length; j++) {
      const o = crossings[j];
      if (o.t - people[people.length - 1].t > TOGETHER) break;
      if (o.door !== c.door || o.dir !== c.dir || sideOf(o.person) !== side || people.some((q) => q.person === o.person)) continue;
      const ot = byPerson.get(o.person)!;
      if (gaveUp(ot, o.t) || isDown(ot, o.t)) continue;
      people.push({ person: o.person, t: o.t, went: wentTo(ot, doors[c.door], c.dir, o.t) });
    }
    entries.push({ door: c.door, dir: c.dir, side, round, people });
  });
  return { entries, crossings };
}
