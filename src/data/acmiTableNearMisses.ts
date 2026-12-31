/**
 * The near misses of a Tacview recording opened as it was written: the rows the converter adds
 * (`tools/acmi-to-parquet.mjs`, docs/near-misses.md), added to the table as it is read. The same finders
 * (`acmiNearMiss.ts`; `acmiEvents.ts` says who was hit) and the same launchers (`acmiLaunchers.ts`).
 */

import { AcmiEventFinder } from './acmiEvents';
import { Launchers, sideOf, type Props } from './acmiLaunchers';
import { AcmiNearMissFinder, type AcmiMiss } from './acmiNearMiss';
import type { AcmiTable } from './acmi';
import { FewNumbers, Words, inserted } from './words';
import type { Vec } from '../nearmiss/pass';

const TEXT = ['other', 'missKind', 'missRole', 'Weapon', 'WeaponType'] as const;
const NUM = ['missDistance', 'missRight', 'missUp', 'missFwd', 'missPassUp', 'missCalc', 'missNear', 'burst', 'fromX', 'fromY', 'fromZ', 'impactX', 'impactY', 'impactZ', 'closeX', 'closeY', 'closeZ', 'missLevel'] as const;
const NOWHERE: Vec = [NaN, NaN, NaN];

interface Info {
  /** The object's last row. */
  row: number;
  /** The weapon's launcher where it stood when it fired. */
  muzzle: Vec | null;
}

/** The table, a `nearmiss` row put into it for each unit a weapon narrowly missed. */
export function withAcmiNearMisses(t: AcmiTable): AcmiTable {
  const at = (name: string) => t.columns.indexOf(name);
  if ([...TEXT, ...NUM].some((c) => at(c) >= 0)) return t;
  const num = (name: string) => t.data[at(name)] as Float64Array;
  const text = (name: string) => textOf(t.data[at(name)]);
  const time = num('Time'), X = num('X'), Y = num('Y'), Z = num('Altitude');
  const head = num('Heading'), pitch = num('Pitch'), roll = num('Roll');
  const label = text('Object'), event = text('Event'), type = text('Type');
  const agl = at('AGL') >= 0 && t.numeric[at('AGL')] ? num('AGL') : null;
  // Seconds from the recording's start: Unix seconds leave a double under a microsecond, but the finders' steps are small.
  const t0 = t.referenceTime ?? 0;

  const found: AcmiMiss<string, Info>[] = [];
  const misses = new AcmiNearMissFinder<string, Info>((m) => found.push({ ...m, victimInfo: { ...m.victimInfo }, weaponInfo: { ...m.weaponInfo } }));
  const events = new AcmiEventFinder<string, null, null>((e) => {
    if (e.kind === 'hit' && e.weapon !== null && e.target !== null) misses.hit(e.weapon, e.target);
  }, { named: true });
  const launchers = new Launchers();
  const infos = new Map<string, Info>();
  const columns = new Map(['Type', 'Pilot', 'Group', 'Name', 'Color', 'Coalition'].map((k) => [k, text(k)]));
  let r = 0;
  const props: Props = { get: (k) => columns.get(k)?.(r) };
  for (; r < t.rows; r++) {
    const removed = event(r) === 'Removed';
    if (event(r) && !removed) continue;
    const id = idOf(label(r));
    if (!id) continue;
    const s = time[r] - t0;
    const own = launchers.row({ id, event: event(r), alt: Z[r] }, props, label(r), X[r], Y[r], s);
    if (removed) {
      // Who was hit first: whom a shot struck it did not miss.
      events.removed(id, null, s);
      misses.removed(id, s);
      infos.delete(id);
      continue;
    }
    const by = own.id !== null ? infos.get(own.id) : undefined;
    const had = infos.get(id);
    const info: Info = { row: r, muzzle: had?.muzzle ?? (by ? [X[by.row], Y[by.row], finite(Z[by.row])] : null) };
    infos.set(id, info);
    const att = { head: head[r], pitch: pitch[r], roll: roll[r] };
    events.sample(id, null, s, X[r], Y[r], Z[r], type(r), null, own.id, agl ? agl[r] : NaN, att);
    misses.sample(id, s, X[r], Y[r], Z[r], type(r), sideOf(props), info, att, own.launcher, info.muzzle);
  }
  events.finish();
  misses.finish();
  if (!found.length) return t;
  return added(t, found, t0);
}

/** A text column's rows, however it is kept. */
const textOf = (d: AcmiTable['data'][number]): ((i: number) => string) => (d instanceof Words ? (i) => d.at(i) : (i) => (d as string[])[i]);

/** An object's id: the end of its label (`acmi.ts`), '' for the recording's own rows. */
const idOf = (label: string): string => {
  const i = label.lastIndexOf('#');
  return i < 0 ? '' : label.slice(i + 1);
};
const finite = (v: number) => (Number.isFinite(v) ? v : 0);

/**
 * The rows put into the table in their place in time: each a copy of its unit's last row, at the moment it was missed. A
 * column at a time, the one before let go, so that a long recording is not there twice.
 */
function added(t: AcmiTable, found: AcmiMiss<string, Info>[], t0: number): AcmiTable {
  found.sort((a, b) => a.t - b.t);
  const time = t.data[t.columns.indexOf('Time')] as Float64Array;
  /** Per new row the table's row it comes before, and the row it has itself then. */
  const before = new Uint32Array(found.length);
  let r = 0;
  found.forEach((m, k) => {
    while (r < t.rows && !(m.t + t0 < time[r])) r++;
    before[k] = r;
  });
  const rows = before.map((b, k) => b + k);
  const n = t.rows + found.length;
  const name = textOf(t.data[t.columns.indexOf('Name')]), type = textOf(t.data[t.columns.indexOf('Type')]);
  const texts = found.map((m) => [m.shooter, m.miss.kind, m.role, name(m.weaponInfo.row), type(m.weaponInfo.row)]);
  const own: Record<string, (m: AcmiMiss<string, Info>) => number | string> = {
    Time: (m) => m.t + t0,
    X: (m) => m.at[0],
    Y: (m) => m.at[1],
    Altitude: (m) => m.at[2],
    Event: () => 'nearmiss',
    EventObjects: () => '',
  };
  for (let c = 0; c < t.data.length; c++) {
    const held = t.data[c];
    const d = held instanceof FewNumbers ? held.all() : held;
    const set = own[t.columns[c]];
    const values = found.map((m) => (set ? set(m) : d instanceof Words ? d.at(m.victimInfo.row) : d[m.victimInfo.row]));
    if (d instanceof Words) t.data[c] = d.inserted(before, values.map(String));
    else if (d instanceof Float64Array) t.data[c] = inserted(d, new Float64Array(n), before, values as number[]);
    else {
      const out: string[] = [];
      for (let i = 0, k = 0; i <= d.length; i++) {
        for (; before[k] === i; k++) out.push(String(values[k]));
        if (i < d.length) out.push(d[i]);
      }
      t.data[c] = out;
    }
  }
  const numbers = found.map((m) => [m.miss.distance, m.miss.right, m.miss.up, m.miss.fwd, m.miss.passUp, m.calc ? 1 : 0, m.near, m.burst, ...m.from, ...(m.impact ?? NOWHERE), ...(m.close ?? NOWHERE), m.unchecked ? 0 : NaN]);
  TEXT.forEach((c, i) => {
    t.columns.push(c);
    t.data.push(Words.few(n, rows, texts.map((w) => w[i])));
    t.numeric.push(false);
  });
  NUM.forEach((c, i) => {
    t.columns.push(c);
    t.data.push(new FewNumbers(n, rows, Float64Array.from(numbers, (v) => v[i])));
    t.numeric.push(true);
  });
  t.rows = n;
  return t;
}
