/**
 * Ranges a recording writes per unit: World of Warships' converter (heat3d-wows 0.11.0) puts on a ship's
 * row, the moment it is first seen, one `range` row per range the game gives it - from the ship as fitted in
 * that battle (hull, modules, upgrades, commander skills, signals) and the game's parameter table:
 *
 *   rangeName  the range: `concealSurface`, `mainBattery`, `torpedo:<ammo>`, `aaFar`, `radar`, ...
 *   value      how far, metres (the game's own metres: see `gameUnitsPerMetre`)
 *   inner      where an anti-aircraft aura starts, metres
 *   assumed    empty when every part is read from the game; otherwise the rule it rests on
 *   source     the parameter it comes from
 *   applied    the modifiers multiplied in ("skill DetectionVisibilityRange x0.9", ...)
 *   seconds    a consumable's working time, for the ranges a consumable gives
 *
 * A consumable's range (radar, hydroacoustic search, spotter aircraft, fighters, ...) is there only while it
 * works: a `range_on` row (rangeName, value, seconds) each time it is used, from its time for `seconds`.
 * Smoke has no `range_on` rows: it shows while the ship's `consumable` row of the smoke generator says so.
 *
 * Read once per dataset, a slice a frame (`DataRangeReader.step`), off the frame path; looked up a frame per
 * shown unit only (`activeRanges`).
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { cell, rowReader } from '../data/packed';
import { ANY_MATCH, whoseRows } from '../data/matchRows';

/** The ranges' kinds, in the order the legend lists them. A torpedo's kind is `torpedo`, its name `torpedo:<ammo>`. */
export const DATA_RANGE_KINDS = [
  'concealSurface',
  'concealAir',
  'concealBurning',
  'concealSmokeFiring',
  'mainBattery',
  'mainBatterySpotter',
  'secondary',
  'torpedo',
  'aaNear',
  'aaMedium',
  'aaFar',
  'radar',
  'hydro',
  'hydroTorpedo',
  'subLocator',
  'hydrophone',
  'fighter',
  'smoke',
] as const;
export type DataRangeKind = (typeof DATA_RANGE_KINDS)[number];

/** Shown when nothing was chosen yet: the ranges a player weighs first. */
export const DATA_RANGE_DEFAULTS: Record<DataRangeKind, boolean> = Object.fromEntries(
  DATA_RANGE_KINDS.map((k) => [k, k === 'concealSurface' || k === 'mainBattery' || k === 'torpedo' || k === 'radar' || k === 'hydro']),
) as Record<DataRangeKind, boolean>;

/** Ranges against aircraft: drawn as domes over the water when asked (`RangeSettings.domes`). */
export const AIR_KINDS: ReadonlySet<DataRangeKind> = new Set(['concealAir', 'aaNear', 'aaMedium', 'aaFar', 'fighter']);

/** Each kind's colour, the same on every unit so the legend reads across them (the unit's side shows on the unit). */
export const DATA_RANGE_COLOURS: Record<DataRangeKind, [number, number, number]> = {
  concealSurface: [0.95, 0.95, 0.95],
  concealAir: [0.62, 0.8, 1],
  concealBurning: [1, 0.55, 0.2],
  concealSmokeFiring: [0.7, 0.7, 0.7],
  mainBattery: [1, 0.3, 0.3],
  mainBatterySpotter: [1, 0.55, 0.65],
  secondary: [1, 0.75, 0.3],
  torpedo: [0.3, 1, 0.55],
  aaNear: [0.75, 0.5, 1],
  aaMedium: [0.6, 0.45, 1],
  aaFar: [0.45, 0.4, 1],
  radar: [1, 0.95, 0.25],
  hydro: [0.25, 0.9, 1],
  hydroTorpedo: [0.2, 0.7, 0.85],
  subLocator: [0.3, 0.55, 1],
  hydrophone: [0.4, 0.75, 0.95],
  fighter: [0.9, 0.6, 1],
  smoke: [0.55, 0.6, 0.55],
};

export interface DataRange {
  /** As the data names it (`torpedo:<ammo>` keeps its ammo). */
  name: string;
  kind: DataRangeKind;
  metres: number;
  /** Where it starts (an anti-aircraft aura), metres; 0 from the unit. */
  inner: number;
  /** What it rests on when not all read from the game; '' when it is. */
  assumed: string;
  source: string;
  applied: string[];
  /** A consumable's working time, seconds; NaN for a range that is always there. */
  seconds: number;
}

/** A spell a consumable's range works: from, until (data seconds), how far then. */
export interface RangeSpell {
  name: string;
  from: number;
  until: number;
  metres: number;
}

export interface DataRangeSet {
  /** How many persons there are: a unit is a person, of each match on its own where several are loaded (`unitOf`). */
  persons: number;
  /** Per unit, its range rows in time order: each time a fitting was written, its ranges. */
  byUnit: Map<number, { t: number; ranges: DataRange[] }[]>;
  /** Per unit, its consumables' working spells. */
  spells: Map<number, RangeSpell[]>;
  /** The recording player's units (`own` 1). */
  own: Set<number>;
  /** Kinds any unit has, for the legend. */
  kinds: Set<DataRangeKind>;
}

/** Whose ranges a person's are in a match (`whoseRows`); the person themselves where the data is one. */
export function unitOf(set: DataRangeSet, person: number, match: number): number {
  return match === ANY_MATCH ? person : person + set.persons * match;
}

/** A range name's kind; null for one this viewer does not know. */
export function kindOfRange(name: string): DataRangeKind | null {
  const k = name.split(':')[0];
  return (DATA_RANGE_KINDS as readonly string[]).includes(k) ? (k as DataRangeKind) : null;
}

/** The modifiers of an `applied` value: "('a x0.9', 'b x1.05')" as the converter writes it, or "a x0.9; b x1.05". */
export function parseApplied(text: string): string[] {
  const s = text.trim();
  if (!s || s === '()') return [];
  const quoted = [...s.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)].map((m) => (m[1] ?? m[2]).trim()).filter(Boolean);
  if (quoted.length) return quoted;
  return s
    .replace(/^[([]|[)\]]$/g, '')
    .split(/[;,|]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Consumables whose use shows a range that has no `range_on` rows of its own. */
const SPELL_OF_CONSUMABLE: Record<string, DataRangeKind> = { smokeGenerator: 'smoke' };

const STEP = 1 << 16;

function column(d: Dataset, name: string): AttributeColumn | null {
  return d.attrs.find((a) => a.name === name) ?? null;
}

/** Whether a table has data ranges at all (its `rangeName` column). */
export function hasDataRanges(d: Dataset): boolean {
  return !!column(d, 'rangeName') && !!column(d, 'event');
}

/** The ranges of a dataset, a slice of rows a step; null when it has none. */
export function* dataRangeSteps(d: Dataset): Generator<void, DataRangeSet | null, void> {
  const ev = column(d, 'event');
  const nameCol = column(d, 'rangeName');
  if (!ev?.categories || !nameCol) return null;
  const evIds = rowReader(ev);
  const want = (label: string) => ev.categories!.indexOf(label);
  const RANGE = want('range'), ON = want('range_on'), CONS = want('consumable');
  const txt = (c: AttributeColumn | null) => {
    if (!c) return () => '';
    if (c.kind === 'category' && c.categories) {
      const ids = rowReader(c), cats = c.categories;
      return (r: number) => cats[ids(r)] ?? '';
    }
    const v = rowReader(c);
    return (r: number) => (Number.isFinite(v(r)) ? String(v(r)) : '');
  };
  const num = (c: AttributeColumn | null) => {
    if (!c || c.kind === 'category') return () => NaN;
    const v = rowReader(c);
    return (r: number) => v(r);
  };
  const name = txt(nameCol);
  const value = num(column(d, 'value'));
  const inner = num(column(d, 'inner'));
  const assumed = txt(column(d, 'assumed'));
  const source = txt(column(d, 'source'));
  const applied = txt(column(d, 'applied'));
  const seconds = num(column(d, 'seconds'));
  const reason = txt(column(d, 'reason'));
  const ownCol = column(d, 'own');
  const own = ownCol ? (ownCol.kind === 'category' ? (r: number) => /^(1|true|yes)$/i.test(txt(ownCol)(r)) : (r: number) => cell(ownCol, r) > 0) : () => false;
  const time = d.time;
  const whose = d.personId ? whoseRows(d) : null;
  const out: DataRangeSet = { persons: Math.max(1, d.personLabels?.length ?? 1), byUnit: new Map(), spells: new Map(), own: new Set(), kinds: new Set() };
  const ownSeen = new Set<number>();
  for (let r = 0; r < d.count; r++) {
    if ((r & (STEP - 1)) === STEP - 1) yield;
    const e = evIds(r);
    const p = whose ? whose.at(r) : -1;
    if (p >= 0 && ownCol && !ownSeen.has(p)) {
      ownSeen.add(p);
      if (own(r)) out.own.add(p);
    }
    if (e !== RANGE && e !== ON && e !== CONS) continue;
    if (p < 0) continue;
    const t = time ? time[r] : 0;
    if (e === CONS) {
      const kind = SPELL_OF_CONSUMABLE[reason(r)];
      const s = seconds(r);
      if (!kind || !(s > 0)) continue;
      push(out.spells, p, { name: kind, from: t, until: t + s, metres: NaN });
      continue;
    }
    const n = name(r);
    const kind = kindOfRange(n);
    const m = value(r);
    if (!kind || !(m > 0)) continue;
    if (e === ON) {
      const s = seconds(r);
      if (s > 0) push(out.spells, p, { name: n, from: t, until: t + s, metres: m });
      continue;
    }
    out.kinds.add(kind);
    const list = out.byUnit.get(p) ?? [];
    if (!list.length) out.byUnit.set(p, list);
    let at = list.find((x) => x.t === t);
    if (!at) {
      at = { t, ranges: [] };
      list.push(at);
    }
    const inn = inner(r);
    const sec = seconds(r);
    const range: DataRange = { name: n, kind, metres: m, inner: inn > 0 ? inn : 0, assumed: assumed(r).trim(), source: source(r), applied: parseApplied(applied(r)), seconds: sec > 0 ? sec : NaN };
    // One fitting writes a range once: a later row of the same name at that moment replaces it.
    const same = at.ranges.findIndex((x) => x.name === n);
    if (same >= 0) at.ranges[same] = range;
    else at.ranges.push(range);
  }
  for (const list of out.byUnit.values()) list.sort((a, b) => a.t - b.t);
  for (const list of out.spells.values()) list.sort((a, b) => a.from - b.from);
  return out;
}

function push<T>(m: Map<number, T[]>, k: number, v: T): void {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
}

/** A person's ranges at `t` of a match: the fitting last written by then (its first before that). */
export function rangesOf(set: DataRangeSet, person: number, t: number, match = ANY_MATCH): DataRange[] {
  const list = set.byUnit.get(unitOf(set, person, match));
  if (!list?.length) return [];
  let at = list[0];
  for (const x of list) if (x.t <= t) at = x;
  return at.ranges;
}

/** Whether a range is a consumable's (there only while it works). */
export const isConsumable = (r: DataRange): boolean => Number.isFinite(r.seconds);

/** The working spell of a consumable's range at `t`, or null when it is not working. */
export function spellAt(set: DataRangeSet, person: number, r: DataRange, t: number, match = ANY_MATCH): RangeSpell | null {
  const list = set.spells.get(unitOf(set, person, match));
  if (!list) return null;
  let found: RangeSpell | null = null;
  for (const s of list) {
    if (s.from > t) break;
    if (t <= s.until && (s.name === r.name || (s.name === r.kind && !Number.isFinite(s.metres)))) found = s;
  }
  return found;
}

export interface ActiveRange {
  range: DataRange;
  /** How far now (a consumable's use may say another reach than the fitting). */
  metres: number;
  /** Seconds left of a consumable's spell; NaN for a range always there. */
  left: number;
}

/** A person's ranges shown at `t` of a match: every range always there, a consumable's only while it works. */
export function activeRanges(set: DataRangeSet, person: number, t: number, match = ANY_MATCH): ActiveRange[] {
  const out: ActiveRange[] = [];
  for (const r of rangesOf(set, person, t, match)) {
    if (!isConsumable(r)) {
      out.push({ range: r, metres: r.metres, left: NaN });
      continue;
    }
    const s = spellAt(set, person, r, t, match);
    if (s) out.push({ range: r, metres: Number.isFinite(s.metres) ? s.metres : r.metres, left: s.until - t });
  }
  return out;
}

/** Reads a dataset's ranges a slice a frame; `set` once done. */
export class DataRangeReader {
  private d: Dataset | null = null;
  private job: Generator<void, DataRangeSet | null, void> | null = null;
  set: DataRangeSet | null = null;
  done = true;

  /** One slice for `d` (started again when it changes); true while there is more to read. */
  step(d: Dataset, slices = 4): boolean {
    if (d !== this.d) {
      this.d = d;
      this.set = null;
      this.done = !hasDataRanges(d);
      this.job = this.done ? null : dataRangeSteps(d);
    }
    if (!this.job) return false;
    for (let i = 0; i < slices; i++) {
      const r = this.job.next();
      if (r.done) {
        this.set = r.value;
        this.job = null;
        this.done = true;
        return false;
      }
    }
    return true;
  }
}
