/**
 * CS2: what a player's state did to their shots, from the columns every converted demo already has (eight samples a
 * second): in the air (`airborne`), crouched (`duck` at least half), shift-walking (`walking`), scoped (`scoped`),
 * flashed (`flash` above 0). Spans start and end at the samples where the state changed, so they are good to an
 * eighth of a second. No sizes: they are in the weapon files, which the viewer does not read; the direction only where
 * it holds for every weapon (in the air: always worse; flashed: you see less, the weapon is unchanged). Registered as
 * `cs2`. A converter's own `influence` rows of the same id win (store.ts).
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { columnsPending, columnsRead } from '../data/columnWant';
import { rowReader } from '../data/packed';
import { sliceBudget, sliced, WAIT, type SliceJob } from '../data/slices';
import { gameOf } from '../nearmiss/model';
import { registerInfluenceSource, type InfluenceEffect, type InfluenceSpan } from './types';

interface State {
  id: string;
  column: string;
  on: (v: number) => boolean;
  kind: string;
  effect: InfluenceEffect;
  what: string;
}

const STATES: readonly State[] = [
  { id: 'airborne', column: 'airborne', on: (v) => v >= 0.5, kind: 'movement', effect: -1, what: 'spread' },
  { id: 'crouched', column: 'duck', on: (v) => v >= 0.5, kind: 'stance', effect: 0, what: '' },
  { id: 'walking', column: 'walking', on: (v) => v >= 0.5, kind: 'movement', effect: 0, what: '' },
  { id: 'scoped', column: 'scoped', on: (v) => v >= 0.5, kind: 'scope', effect: 0, what: '' },
  { id: 'flashed', column: 'flash', on: (v) => v > 0, kind: 'status', effect: -1, what: 'sight' },
];

export const CS2_STATE_COLUMNS: readonly string[] = STATES.map((s) => s.column);

function find(d: Dataset, name: string): AttributeColumn | null {
  return d.attrs.find((c) => c.name === name) ?? null;
}

const STEP = 8192;
/** Seconds between two state samples of a converted demo. */
const SAMPLE = 1 / 8;

function* steps(d: Dataset): SliceJob<InfluenceSpan[]> {
  if (sliceBudget.ms !== Infinity) while (columnsPending(CS2_STATE_COLUMNS)) yield WAIT;
  yield;
  const out: InfluenceSpan[] = [];
  const cols = STATES.map((s) => {
    const a = find(d, s.column);
    return a && a.kind !== 'category' ? rowReader(a) : null;
  });
  if (!d.personId || !d.time || cols.every((c) => !c)) return out;
  // Per person and state: the span open now (its first row and start).
  const open = new Map<number, { row: number; from: number }>();
  // Per person and session: the time of their last state sample.
  const last = new Map<number, number>();
  const key = (person: number, session: number, i: number) => (session * 1_000_000 + person) * STATES.length + i;
  const close = (k: number, i: number, person: number, session: number, to: number | null) => {
    const o = open.get(k);
    if (!o) return;
    open.delete(k);
    const st = STATES[i];
    out.push({
      row: o.row, session, unit: d.personLabels[person] ?? '', person, id: st.id, name: st.id, kind: st.kind, effect: st.effect,
      from: o.from, to, by: '', bySlot: '', on: 'own', source: 'recorded', sizeSource: '', level: null, levelUnit: '', levelColumn: '',
      changes: st.what ? [{ what: st.what }] : [],
    });
  };
  for (let r0 = 0; r0 < d.count; r0 += STEP) {
    const end = Math.min(d.count, r0 + STEP);
    for (let r = r0; r < end; r++) {
      const person = d.personId[r];
      if (person < 0) continue;
      const session = d.sessionId ? d.sessionId[r] : 0;
      const t = d.time[r];
      let sampled = false;
      for (let i = 0; i < STATES.length; i++) {
        const c = cols[i];
        if (!c) continue;
        const v = c(r);
        if (!Number.isFinite(v)) continue; // not a state sample (an event row)
        sampled = true;
        const k = key(person, session, i);
        const on = STATES[i].on(v);
        if (on && !open.has(k)) open.set(k, { row: r, from: t });
        else if (!on && open.has(k)) close(k, i, person, session, t);
      }
      if (sampled) last.set(session * 1_000_000 + person, t);
    }
    yield;
  }
  // Still on at the person's last sample of the session (they died, the round or the file ended): known until the
  // next sample would have come, not open to the end, since the next round runs on the same clock.
  for (const k of [...open.keys()]) {
    const i = k % STATES.length;
    const ps = Math.floor(k / STATES.length);
    const t = last.get(ps) ?? open.get(k)!.from;
    close(k, i, ps % 1_000_000, Math.floor(ps / 1_000_000), t + SAMPLE);
  }
  columnsRead(CS2_STATE_COLUMNS);
  return out;
}

const cache = new WeakMap<Dataset, InfluenceSpan[]>();
const jobs = new WeakMap<Dataset, SliceJob<InfluenceSpan[]>>();

/** A CS2 dataset's state spans: undefined while being read, null for another game or without the columns. */
export function cs2StateSpans(d: Dataset): readonly InfluenceSpan[] | null | undefined {
  if (gameOf(d) !== 'cs2' || !CS2_STATE_COLUMNS.some((c) => find(d, c))) return null;
  return sliced(cache, jobs, d, () => steps(d));
}

registerInfluenceSource('cs2', cs2StateSpans);
