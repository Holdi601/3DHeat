/**
 * Three questions to begin with, picked by what the loaded data holds and by
 * no game's name: each is offered only when its rows are there, so it has an
 * answer. A shooter gets weapons, places and sides, a match with heroes its
 * heroes and its towers, a flight its missiles, a mission its arrests, laps
 * their corners.
 */

import { CANON } from '../data/canonical';
import { rowReader } from '../data/packed';
import { armsIn, OBJECTIVE, PICK, weaponColumn } from '../insights/conditions';
import { ARRESTED } from '../insights/matchFacts';
import type { AttributeColumn, Dataset } from '../state/types';

export interface Idea {
  /** Its message: `assistant.idea.<key>`. */
  key: 'arrests' | 'objectives' | 'hits' | 'by' | 'where' | 'rows' | 'sides' | 'standouts' | 'lose' | 'brake' | 'practise';
  /** The column it speaks of. */
  column?: string;
}

/** For laps against each other. */
export const RACE_IDEAS: readonly Idea[] = [{ key: 'lose' }, { key: 'brake' }, { key: 'practise' }];
export const NO_IDEAS: readonly Idea[] = [];
const SHOWN = 3;
/** Rows of a kind before a question about them is worth asking. */
const FEW = 5;
/** The column is told of nearly every knock-out. */
const FILLED = 0.8;
const VEHICLE = /^(vehicle|aircraft|airframe|plane|ship|tank)$/i;
const ONE_SIDED = /plant/i;

/** Rows looked at in one step. */
const STEP = 1 << 16;

const known = new WeakMap<Dataset, readonly Idea[]>();

/** In steps, for the frames between: every row is looked at, and there may be a hundred million. */
export function* ideasSteps(ds: Dataset): Generator<void, readonly Idea[], void> {
  let list = known.get(ds);
  if (!list) known.set(ds, (list = (yield* find(ds)).slice(0, SHOWN)));
  return list;
}

export function ideasOf(ds: Dataset): readonly Idea[] {
  const g = ideasSteps(ds);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

function* find(ds: Dataset): Generator<void, Idea[], void> {
  const canon = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  const raw = ds.attrs.find((a) => /^event$/i.test(a.name.trim()) && a.categories) ?? canon;
  const kindOf = canon ? rowReader(canon) : null;
  const rawOf = raw ? rowReader(raw) : null;
  const at = (l: string) => canon?.categories!.indexOf(l) ?? -1;
  const [kill, death, hit, miss] = [at('kill'), at('death'), at('hit'), at('miss')];
  const arrest = raw?.categories!.map((c) => ARRESTED.test(c.trim())) ?? [];
  const goal = raw?.categories!.map((c) => OBJECTIVE.test(c.trim()) && !ONE_SIDED.test(c)) ?? [];
  const kills: number[] = [];
  const shots: number[] = [];
  let [deaths, hits, arrests, goals] = [0, 0, 0, 0];
  for (let r = 0; r < ds.count && kindOf && rawOf; r++) {
    if (r && r % STEP === 0) yield;
    const k = kindOf(r);
    const q = rawOf(r);
    if (k === kill) kills.push(r);
    else if (k === death) deaths++;
    else if (k === hit || k === miss) {
      shots.push(r);
      if (k === hit) hits++;
    }
    if (arrest[q]) arrests++;
    if (goal[q]) goals++;
  }
  const teams = sidesOf(ds);
  /** Two names or more, on nearly all of those rows. */
  const tells = (a: AttributeColumn | null | undefined, rows: number[]) => {
    if (!a?.categories || rows.length < FEW) return false;
    const read = rowReader(a);
    const names = rows.map((r) => a.categories![read(r)]?.trim()).filter(Boolean);
    return names.length >= FILLED * rows.length && new Set(names).size >= 2;
  };
  const column = (re: RegExp) => ds.attrs.find((a) => re.test(a.name.trim()) && tells(a, kills));
  const out: Idea[] = [];
  if (arrests && teams >= 2) out.push({ key: 'arrests' });
  if (goals >= 4 && teams >= 2) out.push({ key: 'objectives' });
  const shooting = weaponColumn(ds, shots);
  const some = shooting ? armsIn(shooting, shots.filter((r) => kindOf!(r) === miss)).size >= 2 : false;
  if (hits >= FEW && shots.length - hits >= FEW && some && tells(shooting, shots)) out.push({ key: 'hits' });
  const by = column(PICK) ?? column(VEHICLE) ?? [weaponColumn(ds, kills)].find((a) => tells(a, kills));
  if (by) out.push({ key: 'by', column: by.name });
  out.push({ key: kills.length + deaths >= FEW ? 'where' : 'rows' });
  if (teams >= 2) out.push({ key: 'sides' });
  out.push({ key: 'standouts' });
  return out;
}

/** Sides that much of the data is about: a file that knows the side of a few players only has none to compare. */
function sidesOf(ds: Dataset): number {
  if (!ds.teamId) return 0;
  const n = new Array<number>(ds.teamLabels.length).fill(0);
  const step = Math.max(1, Math.floor(ds.count / 50_000));
  let of = 0;
  for (let r = 0; r < ds.count; r += step, of++) n[ds.teamId[r]]++;
  return n.filter((k, i) => ds.teamLabels[i].trim() && ds.teamLabels[i].trim() !== '-1' && k > 0.05 * of).length;
}
