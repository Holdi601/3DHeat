/**
 * What a session needs of the packs on the host's machine, so only that is shared: for the loaded data, which units of
 * which game's model pack and which figures of the figure pack the viewer draws it with, and for the loaded laps which
 * cars of which game's car file. Worked out by the renderer's own lookups (`FigureReplay.kindsUsed`, `matchCar`), over
 * every row: a player's agent of a later round, a hero picked in another match, a stance only a few rows have. What no
 * pack has a body for is drawn as a simple stand-in; a member's panel says which, and why.
 *
 * Where this page has no packs of its own to draw with (a browser on `3dheat serve`), the data's unit names are
 * matched against the pack's own list of units (`neededByNames`): its ids, aliases and vehicle names.
 */

import { create } from 'zustand';
import { personRows } from '../data/flight';
import { inFrames, slicing, type SliceJob } from '../data/slices';
import { modelPackIndexStamp, packFigureIndexed } from '../figures/figurepack';
import { modelChoiceStamp } from '../figures/modelChoice';
import { vehicleKey } from '../figures/modelpack';
import { FigureReplay, NAME_COLUMN } from '../figures/replay';
import { matchCar, type CarMatch } from '../race/carMatch';
import type { CarPack } from '../race/carPack';
import { carLabel, type LapTrace } from '../race/lap';
import type { Dataset } from '../state/types';
import { packListing, type PackListing } from './assets';
import { cell } from '../data/packed';

export interface ModelNeeds {
  /** Game -> the pack unit ids drawn as that game's model. */
  byGame: Map<string, Set<string>>;
  /** Figures of the figure pack the data is drawn with. */
  figures: Set<string>;
  /** Units drawn as a simple figure (no game model): their names, as the data names them. */
  standIns: string[];
}

const MODEL = '@model:';
/** The needs worked out, by dataset; `whole` once every row was looked at (before: each unit's first). */
/** `asked`: the pass over every row was asked for (`modelNeedsOf` with `whole`). */
const memo = new WeakMap<Dataset, { key: string; needs: ModelNeeds; whole: boolean; asked?: boolean }>();
/** Rows looked at in one go, in a view that draws: more are done a slice a frame. */
const AT_ONCE = 20_000;

/** Counts the needs worked out later, a slice a frame: the room and the panels take them up (`modelNeedsOf`). */
export const useNeedsStamp = create<{ n: number }>(() => ({ n: 0 }));

/** A figure name's pack model, `[game, unit id]`, or null for a built-in figure. */
export function modelOfKind(kind: string | null | undefined): [string, string] | null {
  const at = kind ? kind.indexOf(MODEL) : -1;
  if (at <= 0) return null;
  const rest = kind!.slice(at + MODEL.length);
  const c = rest.indexOf(':');
  return c > 0 && c < rest.length - 1 ? [rest.slice(0, c), rest.slice(c + 1).toLowerCase()] : null;
}

/** The data's name labels for a row: what a unit is called in the recording. */
function nameOf(cols: Dataset['attrs'], row: number): string {
  for (const a of cols) {
    const v = a.categories?.[cell(a, row)];
    if (v) return v;
  }
  return '';
}

/** The names of a data's units: its name columns; a Siege table names each player's operator. */
const nameColumns = (d: Dataset) => {
  const cats = d.attrs.filter((a) => a.kind === 'category' && a.categories);
  return [...cats.filter((a) => NAME_COLUMN.test(a.name.trim())), ...cats.filter((a) => /^operator$/i.test(a.name.trim()))];
};

/** The needs of `d`'s rows; of `rows` only, where given. */
function* needsJob(d: Dataset, rows?: readonly number[]): SliceJob<ModelNeeds> {
  const needs: ModelNeeds = { byGame: new Map(), figures: new Set(), standIns: [] };
  const fr = new FigureReplay();
  const names = nameColumns(d);
  const stand = new Set<string>();
  yield* fr.kindsUsed(
    d,
    (own, row, kinds) => {
      let drawn = false;
      for (const kind of kinds) {
        const m = modelOfKind(kind);
        if (m) {
          let s = needs.byGame.get(m[0]);
          if (!s) needs.byGame.set(m[0], (s = new Set()));
          s.add(m[1]);
        } else if (packFigureIndexed(kind)) needs.figures.add(kind);
        else continue;
        drawn = true;
      }
      if (drawn) return;
      // A soldier with a gun, a drone a player sent out: no unit the data names, nothing a pack would have.
      if (own ? fr.closeQuarters(d) && !own.startsWith('op-') : !fr.namesAgents(d)) return;
      const n = nameOf(names, row);
      if (n) stand.add(n);
    },
    rows,
  );
  needs.standIns = [...stand].sort((a, b) => a.localeCompare(b));
  return needs;
}

function drained<T>(g: Generator<unknown, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** Each unit's first row. */
function firstRows(d: Dataset): number[] {
  const pr = d.personId ? personRows(d) : null;
  const out: number[] = [];
  if (pr) for (let p = 0; p + 1 < pr.start.length; p++) if (pr.start[p + 1] > pr.start[p]) out.push(pr.rows[pr.start[p]]);
  return out;
}

/**
 * What the loaded data needs of the packs, under the unit models chosen now. Memoised per dataset. Large data in a
 * view that draws: at once what each unit's first row needs, and every row's a slice a frame (`useNeedsStamp` says when).
 * Without `whole` (a host alone in its room) only the first rows': the pass over every row waits for a member, so a
 * host on its own does not read 18 million rows again whenever a model pack comes while a match plays.
 */
export function modelNeedsOf(d: Dataset | null, whole = true): ModelNeeds {
  if (!d) return { byGame: new Map(), figures: new Set(), standIns: [] };
  const key = `${modelChoiceStamp()}|${modelPackIndexStamp()}`;
  const had = memo.get(d);
  if (had?.key === key && (had.whole || had.asked || !whole)) return had.needs;
  if (!slicing() || d.count <= AT_ONCE) {
    const needs = drained(needsJob(d));
    memo.set(d, { key, needs, whole: true });
    return needs;
  }
  // What was known stands until the new is worked out, where it is still of this data (a pack came).
  const needs = had?.whole || had?.key === key ? had.needs : drained(needsJob(d, firstRows(d)));
  memo.set(d, { key, needs, whole: false, asked: whole });
  if (!whole) return needs;
  void inFrames(needsJob(d)).then((all) => {
    if (memo.get(d)?.key !== key) return;
    memo.set(d, { key, needs: all, whole: true });
    useNeedsStamp.setState((s) => ({ n: s.n + 1 }));
  });
  return needs;
}

export interface CarNeeds {
  /** Game (as the car file names it) -> the keys of its cars the laps are drawn as, lower case. */
  byGame: Map<string, Set<string>>;
  /** Cars drawn as the viewer's own bodies: their names. */
  standIns: string[];
}

const carMemo = new WeakMap<LapTrace, { packs: CarPack[]; label: string; match: CarMatch }>();

/** The cars the loaded laps are drawn as, found as the race replay finds them (`matchCar`). */
export function carNeedsOf(laps: readonly LapTrace[], packs: CarPack[]): CarNeeds {
  const byGame = new Map<string, Set<string>>();
  const stand = new Set<string>();
  for (const lap of laps) {
    const label = `${lap.car.name ?? ''}|${lap.car.ordinal ?? ''}|${lap.car.id ?? ''}`;
    let m = carMemo.get(lap);
    if (m?.packs !== packs || m.label !== label) carMemo.set(lap, (m = { packs, label, match: matchCar(lap.car, lap.game, packs) }));
    const { pack, car } = m.match;
    // A car of a shared pack that is not here yet is both: drawn as the viewer's own body, and wanted.
    if (!pack || !car || car.absent) stand.add(carLabel(lap.car));
    if (!pack || !car) continue;
    let s = byGame.get(pack.game);
    if (!s) byGame.set(pack.game, (s = new Set()));
    s.add(car.key.toLowerCase());
  }
  return { byGame, standIns: [...stand].filter(Boolean).sort((a, b) => a.localeCompare(b)) };
}

/** The data's unit names (its name columns' labels), lower case. */
export function dataUnitNames(d: Dataset | null): Set<string> {
  const out = new Set<string>();
  if (!d) return out;
  for (const a of d.attrs) if (a.kind === 'category' && a.categories && NAME_COLUMN.test(a.name.trim())) for (const c of a.categories) if (c) out.add(c.trim().toLowerCase());
  return out;
}

/** The pack's units a data's names name: by id, alias or vehicle name (for a page that draws with no packs). */
export function neededByNames(listing: PackListing, names: Set<string>): Set<string> {
  const out = new Set<string>();
  if (!names.size) return out;
  const keys = new Set([...names].map(vehicleKey).filter(Boolean));
  for (const u of listing.units) {
    const ids = [u.id, ...(u.aliases ?? [])].map((x) => x.toLowerCase());
    const vehicle = [u.name, ...(u.names ?? [])].filter((x): x is string => !!x).map(vehicleKey);
    if (ids.some((x) => names.has(x)) || vehicle.some((x) => x && keys.has(x))) out.add(u.id);
  }
  return out;
}

/** Bytes a share of these units of a pack sends: the pack's own files, and each model file once. */
export function unitsBytes(listing: PackListing, units: Iterable<string>): number {
  const want = new Set(units);
  const files = new Map<string, number>();
  for (const u of listing.units) if (want.has(u.id)) files.set(u.file, u.size);
  let n = listing.base;
  for (const s of files.values()) n += s;
  return n;
}

/** The units of a pack in `units` it really has (ids it lacks are dropped), sorted. */
export function knownUnits(listing: PackListing, units: Iterable<string>): string[] {
  const have = new Set(listing.units.map((u) => u.id));
  return [...new Set(units)].filter((u) => have.has(u)).sort();
}

// ------------------------------------------------------------ the host's pack lists

type ListingState = PackListing | 'loading' | 'failed';

/** The host's packs' lists (units, cars, figures) by their place in the catalogue folder, as read from its server. */
export const usePackListings = create<{ by: Record<string, ListingState> }>(() => ({ by: {} }));

/** A pack's unit list: read once (and again after a failure only when asked); `then` runs when it arrives. */
export function packListingOf(path: string, then?: () => void): ListingState {
  const had = usePackListings.getState().by[path];
  if (had) return had;
  usePackListings.setState((s) => ({ by: { ...s.by, [path]: 'loading' } }));
  void packListing(path).then(
    (l) => {
      const ok = l && Array.isArray(l.units) && typeof l.base === 'number';
      usePackListings.setState((s) => ({ by: { ...s.by, [path]: ok ? l : 'failed' } }));
      then?.();
    },
    () => {
      usePackListings.setState((s) => ({ by: { ...s.by, [path]: 'failed' } }));
      then?.();
    },
  );
  return 'loading';
}

/** Forgets the lists (the folder changed, a new session): read again when next needed. */
export function resetPackListings(): void {
  usePackListings.setState({ by: {} });
}

/** Seconds a download of `bytes` takes at `mbit` megabits a second. */
export function downloadSeconds(bytes: number, mbit = 20): number {
  return (bytes * 8) / (mbit * 1e6);
}
