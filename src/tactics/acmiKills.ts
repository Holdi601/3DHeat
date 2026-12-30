/**
 * Who killed whom in a Tacview recording loaded as it is (not converted):
 * a DCS server's recording writes positions and removals only - no launch,
 * hit or kill line, no weapon's `Parent` - so, as Tacview's own debriefing
 * does, it is worked out from the tracks (`data/acmiEvents.ts`): a weapon's
 * launcher is the unit it names as its `Parent` where the recording has one,
 * else the unit nearest where it appeared; a hit is a weapon whose path ends
 * within reach of a unit; a unit removed within a while of its last hit was
 * killed by that hit's launcher. An `Event=Destroyed` line counts as the
 * unit's end. Where no weapon passed near (a gun kill a recorder sampled too
 * coarsely, a crash, a unit just removed), the recording does not say who.
 *
 * A recording converted by tools/acmi-to-parquet.mjs carries these as its
 * Shooter and Target columns already: this is for the raw file only.
 */

import type { Dataset } from '../state/types';
import { AcmiEventFinder } from '../data/acmiEvents';
import { cell, rowReader } from '../data/packed';

export interface AcmiKill {
  /** When the victim was removed (the dataset's seconds). */
  t: number;
  victim: number;
  /** The launcher of the weapon that hit it last (a person index), and the weapon's. */
  by: number;
  weapon: number | null;
  /** Whether the recording named the launcher (`Parent`), or it is the unit nearest where the weapon appeared. */
  named: boolean;
}

const TACVIEW_TYPE = /^(Air|Ground|Sea|Weapon|Misc|Projectile|Navaid)\+/;

/** Kills worked out from a raw Tacview recording (one match: `session`, -1 all); null when the data is no such recording. */
export function acmiKills(d: Dataset, session = -1): AcmiKill[] | null {
  if (!d.personId || !d.time) return null;
  const cat = (name: string) => d.attrs.find((a) => a.kind === 'category' && a.categories && a.name === name) ?? null;
  const type = cat('Type');
  const ev = cat('Event');
  if (!type || !ev || !type.categories!.some((l) => TACVIEW_TYPE.test(l))) return null;
  // Converted recordings name shooter and target themselves.
  if (cat('Shooter') || cat('Target')) return null;
  const removed = ev.categories!.indexOf('Removed');
  const destroyed = ev.categories!.indexOf('Destroyed');
  if (removed < 0 && destroyed < 0) return null;
  const evData = rowReader(ev);
  const typeData = rowReader(type);
  const sampleLabel = ev.categories!.map((l) => l === '' || /^(position|pos|sample)$/i.test(l));
  // A weapon's launcher where the recording names it: `Parent` is the launcher's object id, the person label ends in it.
  const parent = cat('Parent');
  const byId = new Map<string, number>();
  if (parent)
    d.personLabels.forEach((l, i) => {
      const m = /#([0-9a-f]+)$/i.exec(l);
      if (m) byId.set(m[1].toLowerCase(), i);
    });
  const time = d.time;
  // Each row a sample, a removal, or (a destruction, which is where the unit was then) both: [row, 0 sample | 1 end].
  const rows: [number, number][] = [];
  for (let r = 0; r < d.count; r++) {
    if (session >= 0 && d.sessionId && d.sessionId[r] !== session) continue;
    const e = evData(r);
    if (e === destroyed) rows.push([r, 0], [r, 1]);
    else if (e === removed) rows.push([r, 1]);
    else if (sampleLabel[e]) rows.push([r, 0]);
  }
  // In time order, a frame's samples before its removals (a target written gone before the weapon that struck it).
  rows.sort((a, b) => time[a[0]] - time[b[0]] || a[1] - b[1] || a[0] - b[0]);
  const kills: AcmiKill[] = [];
  const named = new Set<number>();
  const finder = new AcmiEventFinder<number, number, null>((e) => {
    if (e.kind !== 'death' || e.shooter === null || e.target === null) return;
    kills.push({ t: e.t, victim: e.target, by: e.shooter, weapon: e.weapon, named: e.weapon !== null && named.has(e.weapon) });
  });
  const ended = new Set<number>();
  for (const [r, isEnd] of rows) {
    const p = d.personId[r];
    if (isEnd) {
      if (ended.has(p)) continue;
      ended.add(p);
      finder.removed(p, r, time[r]);
      continue;
    }
    if (ended.has(p)) continue;
    let shooter: number | null = null;
    if (parent) {
      const id = (parent.categories![cell(parent, r)] ?? '').trim().toLowerCase();
      const s = id ? byId.get(id) : undefined;
      if (s !== undefined) {
        shooter = s;
        named.add(p);
      }
    }
    // Metres: level x and y, height z (the dataset's y is up).
    finder.sample(p, r, time[r], d.px[r], d.pz[r], (d.pyTrue ?? d.py)[r], type.categories![typeData(r)] ?? '', null, shooter);
  }
  finder.finish();
  return kills;
}
