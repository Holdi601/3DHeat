/**
 * The columns a load adds (`canonical.ts`, `cost.ts`), worked out by the app's
 * core instead of the page (FB12-D1): a load the core builds keeps its rows in
 * the core, out of the tab's 12 GB, and the page could not derive from rows it
 * never holds.
 *
 * Everything decided from names and labels stays here, in the same functions
 * the page's own build calls: which columns feed what, the event taxonomy, the
 * player-or-AI rule, the figure catalogue's vehicle class, the cost tables. The
 * core gets the answers as tables - per label, or per distinct combination of
 * labels across a few columns - and does only the per-row passes (launches,
 * flights, deaths once, prices, fuel, totals) in `native/crates/core/src/derive.rs`,
 * and a Tacview recording's unsaid events and its weapons' launchers in
 * `derive_acmi.rs` (`inferAcmiEvents`, `giveToLaunchers` of `canonical.ts`).
 *
 *   1. `deriveSets(meta)`: the column sets whose label combinations the plan needs
 *   2. the core answers with each set's distinct combinations (`DeriveInputs`)
 *   3. `derivePlan(meta, combos)`: the plan the core applies (`DeriveApply`)
 *
 * Held to the page's own build by `src/data/native/deriveVectors.test.ts`
 * (`native/vectors/derive`, `native/crates/core/tests/derive_vectors.rs`).
 */

import {
  ACTORS,
  CANON,
  actorFrom,
  canonicalSources,
  EVENT_KINDS,
  eventKindOf,
  infersAcmi,
  isCanonical,
  isFlightLabel,
  RANK,
  targetClassOf,
  VEHICLE_CLASSES,
  vehicleClassOf,
  weaponOf,
} from './canonical';
import { earnCodeOf, munitionPrice, normName, parseValueColumn, priceOf, valueNums, valueSetup, victimNameColumn, type Priced } from './cost';
import type { GameCosts, Price } from './costs';
import { COST_ROLES } from './costs/columns';
import { feedsCanonical } from './canonical';
import { MAX_INTERNED, SERIES_CAMPAIGN, SERIES_START } from './builder';
import { ACMI_KINDS, acmiKindOf, isStaticType } from './acmiEvents';
import type { ColumnMapping } from '../state/types';
import { valuesKept } from './values';

/** Columns whose names the added columns are worked out from (`canonical.ts`, `cost.ts`). */
const DERIVES = [
  /^(ai|is.?ai|bot|is.?bot|actor|is.?player|human|user.?id|steam.?id|pilot|group|name|pawn|entity|player|player.?name)$/i,
  /^(other.?vehicle|target.?vehicle|victim.?vehicle|other.?name|other.?type|target.?type|victim.?type|other.?kind|(other|target|victim).?vehicle.?(class|type))$/i,
  /^(cost|earn|net)_/i,
  ...Object.values(COST_ROLES),
];

/** Whether a column may feed the columns a load adds (or be one). */
export function feedsDerived(name: string): boolean {
  const n = name.trim();
  if (n === SERIES_CAMPAIGN || n === SERIES_START) return false;
  return isCanonical(n) || feedsCanonical(n) || !!parseValueColumn(n) || DERIVES.some((re) => re.test(n));
}

/** Whether a load mapped so gets added columns. */
export function derives(mapping: Pick<ColumnMapping, 'extra'>): boolean {
  return mapping.extra.some(feedsDerived);
}

/** The category columns the core keeps even past 4,096 values until the plan has run (`BuildDataset.hold`). */
export function deriveHold(mapping: Pick<ColumnMapping, 'extra' | 'extraNumeric'>): string[] {
  return mapping.extra.filter((c) => !(mapping.extraNumeric[c] ?? true) && feedsDerived(c));
}

/** A category column of the load: its name and labels. */
export interface DeriveCat {
  name: string;
  labels: readonly string[];
}

/** What the plan is made from: the load's columns, as the core holds them. */
export interface DeriveMeta {
  rows: number;
  /** Every category column the load read, in the load's order (those past 4,096 values too). */
  cats: DeriveCat[];
  /** The numeric columns, in the load's order. */
  nums: string[];
  time: boolean;
  person: boolean;
  session: boolean;
  personLabels: readonly string[];
}

/** One answer per distinct combination of a set's labels (indices into each column's labels; past the end is ''). */
export interface ComboTable {
  columns: string[];
  combos: number[][];
  /** The taxonomy index, or -1 for none. */
  values: number[];
}

/** A price in the game's resources, as `[resource, amount]` pairs (`parts` in `cost.ts`). */
type Parts = [string, number][];

export interface LabelPrices {
  column: string;
  /** Per label: an index into `priced`, or -1. */
  prices: number[];
}

export interface ValuePlan {
  currency: string;
  /** The resource a plain number is in: the first resource, else the currency. */
  def: string;
  realWorld: boolean;
  spawnIsSpent: boolean;
  /** Per `VEHICLE_CLASSES` entry, or null. */
  classAvg: (Parts | null)[];
  shotByClass: (number | null)[];
  fuel: { perKg: number; kgPerHour: number[]; tankKg: number[] } | null;
  earn: { kill: number | null; plant: number | null; defuse: number | null; roundWin: number | null; roundLoss: number | null };
  priced: { parts: Parts; shot: boolean; use: boolean; reward: number | null }[];
  own: LabelPrices[];
  weapon: LabelPrices[];
  target: LabelPrices[];
  /** Over the weapon columns, then the type columns: per label false (no munition word), null or the price. */
  munition: { column: string; values: (number | null | false)[] }[];
  rawEvent: { column: string; kinds: number[]; earn: number[] } | null;
  nums: ReturnType<typeof valueNums>;
  victim: { column: string; byName: { column: string; match: number[] } | null; person: number[] | null } | null;
  resource: { column: string; res: string[] } | null;
  gatherDefault: string;
  tableWanted: boolean;
  skipEarn: string[];
  multi: boolean;
  resources: string[];
  weights: Record<string, number>;
  fileCols: { name: string; flow: string; kind: string | null; currency: string }[];
  existing: string[];
  /**
   * The source's own Event type / Vehicle class / Target class columns, when it has any (then nothing is derived):
   * per label the taxonomy index, -1 for a blank. Null: the derived ones.
   */
  canon: { event: { column: string; kinds: number[] } | null; vehicle: { column: string; kinds: number[] } | null; target: { column: string; kinds: number[] } | null } | null;
}

/**
 * A Tacview recording converted before its events were worked out (`infersAcmi`): what the core's
 * finder (`AcmiEventFinder`) needs of its labels. Per event label: which is the removal, which a
 * sample; per type label: `ACMI_KINDS` index, whether a fixed object; per `EVENT_KINDS` entry the
 * rank a row's event keeps (`RANK`); per label the finder tells, its taxonomy index.
 */
export interface InferPlan {
  type: string;
  removed: number;
  sample: boolean[];
  kinds: number[];
  fixed: boolean[];
  rank: number[];
  told: Record<string, number>;
}

/** The labels the finder tells on a row of its own (`acmiEvents.ts`; a burst and a damage stand on none). */
const TOLD = ['launch', 'hit', 'miss', 'kill', 'death', 'crash', 'takeoff', 'landing', 'touchdown', 'stop', 'rearm', 'eject', 'spawn'];

export interface DerivePlan {
  canonical: {
    weapon: ComboTable | null;
    event: { column: string; kinds: number[]; launches: boolean; flight: boolean[] | null; repeat: boolean; alive: string | null; infer: InferPlan | null } | null;
    actor: ComboTable | null;
    /** A Tacview weapon's rows take its launcher's player-or-AI (`giveToLaunchers`). */
    launchers: boolean;
    vehicle: ComboTable | null;
    target: ComboTable | null;
  } | null;
  value: ValuePlan | null;
}

/** The categories a plan may use: those past `MAX_INTERNED` values the page's build drops while reading (`builder.ts`). */
function usable(meta: DeriveMeta): DeriveCat[] {
  return meta.cats.filter((c) => c.labels.length <= MAX_INTERNED);
}

/** `perRow`'s limit: a combination must fit a float's integer range. */
function fits(cols: readonly DeriveCat[]): boolean {
  let span = 1;
  for (const c of cols) span *= Math.max(1, c.labels.length + 1);
  return span <= 2 ** 52;
}

interface Sets {
  weapon: DeriveCat[] | null;
  actor: DeriveCat[] | null;
  vehicle: DeriveCat[] | null;
  target: DeriveCat[] | null;
}

function setsOf(meta: DeriveMeta): Sets | null {
  const cats = usable(meta);
  if (meta.rows === 0 || cats.some((c) => isCanonical(c.name))) return null;
  const src = canonicalSources(cats);
  const event = !!src.ev;
  const sourceLaunches = !!src.ev && src.ev.labels.some((l) => eventKindOf(l) === 'launch');
  // The weapon flag counts where a weapon track's first row becomes its launch, and where a Tacview weapon is its launcher's.
  const weaponNeeded = src.types.length > 0 && meta.time && meta.person && ((event && !sourceLaunches) || (!src.ai && !!src.pilot));
  const ok = (cols: DeriveCat[]) => (cols.length && fits(cols) ? cols : null);
  return {
    weapon: weaponNeeded ? ok(src.types) : null,
    actor: ok(src.actorCols),
    vehicle: ok([...src.names, ...src.types]),
    target: ok([src.otherName, src.otherType].filter((c): c is DeriveCat => !!c)),
  };
}

/** The column sets whose distinct label combinations the core is asked for, in order. */
export function deriveSets(meta: DeriveMeta): string[][] {
  const s = setsOf(meta);
  if (!s) return [];
  return [s.weapon, s.actor, s.vehicle, s.target].filter((c): c is DeriveCat[] => !!c).map((c) => c.map((x) => x.name));
}

function table(cols: DeriveCat[], combos: number[][], of: (v: string[]) => number): ComboTable {
  return { columns: cols.map((c) => c.name), combos, values: combos.map((k) => of(k.map((i, j) => cols[j].labels[i] ?? ''))) };
}

/**
 * The plan for a load, from its columns and the combinations the core found
 * (`combos[i]` for `deriveSets(meta)[i]`). Every load the core built gets one:
 * nothing is left for the page to work out after the core built it (a Tacview
 * recording's unsaid events and weapon launchers included).
 */
export function derivePlan(meta: DeriveMeta, combos: number[][][]): { plan: DerivePlan } {
  const s = setsOf(meta);
  let canonical: DerivePlan['canonical'] = null;
  if (s) {
    const cats = usable(meta);
    const src = canonicalSources(cats);
    const asked = [s.weapon, s.actor, s.vehicle, s.target];
    const at = (k: number) => {
      const i = asked.slice(0, k).filter(Boolean).length;
      return combos[i] ?? [];
    };
    const weapon = s.weapon ? table(s.weapon, at(0), (v) => (weaponOf(v) ? 0 : -1)) : null;
    let event: NonNullable<DerivePlan['canonical']>['event'] = null;
    if (src.ev) {
      const sourceLaunches = src.ev.labels.some((l) => eventKindOf(l) === 'launch');
      const flight = src.ev.labels.map(isFlightLabel);
      const alive = meta.nums.find((c) => /^(alive|is_?alive)$/i.test(c.trim())) ?? null;
      event = {
        column: src.ev.name,
        kinds: src.ev.labels.map((l) => EVENT_KINDS.indexOf(eventKindOf(l))),
        launches: !sourceLaunches,
        flight: !sourceLaunches && flight.some(Boolean) ? flight : null,
        repeat: meta.time && meta.person,
        alive,
        infer: src.type && infersAcmi(src.ev, src.type, meta.time, meta.person) ? inferPlan(src.ev, src.type) : null,
      };
    }
    canonical = {
      weapon,
      event,
      actor: s.actor ? table(s.actor, at(1), (v) => ACTORS.indexOf(actorFrom(src.at, v) as (typeof ACTORS)[number])) : null,
      launchers: !!s.actor && !src.ai && !!src.pilot,
      vehicle: s.vehicle ? table(s.vehicle, at(2), (v) => VEHICLE_CLASSES.indexOf(vehicleClassOf(v.slice(0, src.names.length), v.slice(src.names.length)))) : null,
      target: s.target
        ? table(s.target, at(3), (v) => {
            const k = targetClassOf(!!src.otherName, !!src.otherType, v);
            return k === null ? -1 : VEHICLE_CLASSES.indexOf(k);
          })
        : null,
    };
    if (!canonical.weapon && !canonical.event && !canonical.actor && !canonical.vehicle && !canonical.target) canonical = null;
  }
  return { plan: { canonical, value: meta.rows > 0 ? valuePlan(meta) : null } };
}

function inferPlan(ev: DeriveCat, type: DeriveCat): InferPlan {
  return {
    type: type.name,
    removed: ev.labels.indexOf('Removed'),
    sample: ev.labels.map((l) => eventKindOf(l) === 'position'),
    kinds: type.labels.map((l) => ACMI_KINDS.indexOf(acmiKindOf(l))),
    fixed: type.labels.map(isStaticType),
    rank: EVENT_KINDS.map((k) => RANK[k] ?? 0),
    told: Object.fromEntries(TOLD.map((l) => [l, EVENT_KINDS.indexOf(eventKindOf(l))])),
  };
}

/** A canonical column the source has itself, as the value columns read it (`canon` in `builder.ts`, `kindOfLabel`, `clsIdx`). */
function ownCanon(cats: DeriveCat[], rows: number, name: string, taxonomy: readonly string[]): { column: string; kinds: number[] } | null {
  // Kept columns only: one of ids is no attribute of the load.
  const c = cats.find((x) => x.name === name && valuesKept(x.labels.length, rows, false));
  return c ? { column: c.name, kinds: c.labels.map((l) => (taxonomy === EVENT_KINDS && !l.trim() ? -1 : taxonomy.indexOf(l))) } : null;
}

function partsOf(game: GameCosts, p: Price): [string, number][] {
  return typeof p === 'number' ? [[game.resources?.[0] ?? game.currency, p]] : Object.entries(p);
}

function valuePlan(meta: DeriveMeta): ValuePlan | null {
  const cats = usable(meta);
  const setup = valueSetup(cats, meta.nums);
  if (!setup) return null;
  const { game } = setup;
  const nums = valueNums(meta.nums);
  const priced: ValuePlan['priced'] = [];
  const index = new Map<string, number>();
  const pricesOf = (cols: DeriveCat[]): LabelPrices[] =>
    cols.map((c) => ({
      column: c.name,
      prices: c.labels.map((l) => {
        const p: Priced | null = priceOf(game, l ?? '');
        if (!p) return -1;
        const key = JSON.stringify(p);
        let i = index.get(key);
        if (i === undefined) {
          i = priced.push({ parts: partsOf(game, p.price), shot: p.shot, use: p.use, reward: p.reward }) - 1;
          index.set(key, i);
        }
        return i;
      }),
    }));
  const raw = setup.rawEvent;
  let victim: ValuePlan['victim'] = null;
  if (setup.victimCol && meta.person && nums.equip) {
    const v = setup.victimCol;
    const nameCol = victimNameColumn(cats, v);
    if (nameCol) {
      const at = new Map(nameCol.labels.map((l, i) => [l, i]));
      victim = { column: v.name, byName: { column: nameCol.name, match: v.labels.map((l) => at.get(l) ?? -1) }, person: null };
    } else {
      const person = new Map<string, number>();
      meta.personLabels.forEach((l, i) => person.set(l, i));
      victim = { column: v.name, byName: null, person: v.labels.map((l) => person.get(l) ?? -1) };
    }
  }
  const byClass = <T>(of: (k: (typeof VEHICLE_CLASSES)[number]) => T) => VEHICLE_CLASSES.map(of);
  const earn = game.earn ?? {};
  const known = (res: string) => (game.resources?.includes(res) ? res : game.resources?.[0] ?? game.currency);
  return {
    currency: game.currency,
    def: game.resources?.[0] ?? game.currency,
    realWorld: game.realWorld,
    spawnIsSpent: !!game.spawnIsSpent,
    classAvg: byClass((k) => {
      const p = game.classAvg[k];
      return p === undefined ? null : partsOf(game, p);
    }),
    shotByClass: byClass((k) => game.shotByClass?.[k] ?? null),
    fuel: game.fuel ? { perKg: game.fuel.perKg, kgPerHour: byClass((k) => game.fuel!.kgPerHour[k] ?? 0), tankKg: byClass((k) => game.fuel!.tankKg[k] ?? 0) } : null,
    earn: { kill: earn.kill ?? null, plant: earn.plant ?? null, defuse: earn.defuse ?? null, roundWin: earn.roundWin ?? null, roundLoss: earn.roundLoss?.[0] ?? null },
    priced,
    own: pricesOf(setup.ownCols),
    weapon: pricesOf(setup.weaponCols),
    target: pricesOf(setup.targetCols),
    munition: game.munitionAvg
      ? [...setup.weaponCols, ...setup.typeCols].map((c) => ({ column: c.name, values: c.labels.map((l) => munitionPrice(game, l ?? '') ?? false) }))
      : [],
    rawEvent: raw ? { column: raw.name, kinds: raw.labels.map((l) => (!l.trim() ? -1 : EVENT_KINDS.indexOf(eventKindOf(l)))), earn: raw.labels.map((l) => earnCodeOf(game, !!nums.amount, l)) } : null,
    nums,
    victim,
    resource: setup.resourceCol ? { column: setup.resourceCol.name, res: setup.resourceCol.labels.map((l) => known(normName(l ?? ''))) } : null,
    gatherDefault: known(''),
    tableWanted: setup.tableWanted,
    skipEarn: [...setup.skipEarn],
    multi: setup.multi,
    resources: [...setup.resources],
    weights: setup.weights,
    fileCols: setup.fileCols.map((c) => ({ name: c.name, flow: c.flow, kind: c.kind, currency: c.currency })),
    existing: [...setup.existing],
    canon: cats.some((c) => isCanonical(c.name)) ? { event: ownCanon(cats, meta.rows, CANON.event, EVENT_KINDS), vehicle: ownCanon(cats, meta.rows, CANON.vehicleClass, VEHICLE_CLASSES), target: ownCanon(cats, meta.rows, CANON.targetClass, VEHICLE_CLASSES) } : null,
  };
}
