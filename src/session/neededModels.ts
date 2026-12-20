/**
 * The unit models a session needs: for the loaded data, which units of which game's model pack the viewer draws
 * them with (`FigureReplay.kindOf`, each unit by its first row, as `figures/modelUse.ts` counts them), and which
 * units are drawn as simple stand-in figures. The host shares only those models of a pack (with what it adds by
 * hand), not the whole pack; a member's panel says which units still stand in, and why.
 *
 * Where this page has no packs of its own to draw with (a browser on `3dheat serve`), the data's unit names are
 * matched against the pack's own list of units (`neededByNames`): its ids, aliases and vehicle names.
 */

import { create } from 'zustand';
import { personRows } from '../data/flight';
import { modelPackIndexStamp } from '../figures/figurepack';
import { modelChoiceStamp } from '../figures/modelChoice';
import { vehicleKey } from '../figures/modelpack';
import { FigureReplay, NAME_COLUMN } from '../figures/replay';
import type { Dataset } from '../state/types';
import { packListing, type PackListing } from './assets';

export interface ModelNeeds {
  /** Game -> the pack unit ids drawn as that game's model. */
  byGame: Map<string, Set<string>>;
  /** Units drawn as a simple figure (no game model): their names, as the data names them. */
  standIns: string[];
  /** Units with a figure at all. */
  units: number;
}

const MODEL = '@model:';
const memo = new WeakMap<Dataset, { key: string; needs: ModelNeeds }>();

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
    const v = a.categories?.[(a.data as Uint32Array)[row]];
    if (v) return v;
  }
  return '';
}

/** What the loaded data needs of the model packs, under the unit models chosen now. Memoised per dataset. */
export function modelNeedsOf(d: Dataset | null): ModelNeeds {
  const empty: ModelNeeds = { byGame: new Map(), standIns: [], units: 0 };
  if (!d) return empty;
  const key = `${modelChoiceStamp()}|${modelPackIndexStamp()}`;
  const had = memo.get(d);
  if (had?.key === key) return had.needs;
  const needs = empty;
  const fr = new FigureReplay();
  const pr = d.personId && fr.namesUnits(d) ? personRows(d) : null;
  const names = d.attrs.filter((a) => a.kind === 'category' && a.categories && NAME_COLUMN.test(a.name.trim()));
  const stand = new Set<string>();
  const take = (row: number) => {
    const kind = fr.kindOf(d, row);
    if (!kind) return;
    needs.units++;
    const m = modelOfKind(kind);
    if (m) {
      let s = needs.byGame.get(m[0]);
      if (!s) needs.byGame.set(m[0], (s = new Set()));
      s.add(m[1]);
    } else {
      const n = nameOf(names, row);
      if (n) stand.add(n);
    }
  };
  if (pr) {
    for (let p = 0; p + 1 < pr.start.length; p++) if (pr.start[p + 1] > pr.start[p]) take(pr.rows[pr.start[p]]);
  } else if (fr.namesUnits(d) && names.length) {
    // No people in the data (a table of rows): each distinct unit name once, by its first row.
    const seen = new Set<string>();
    const cols = names.map((a) => a.data as Uint32Array);
    for (let r = 0; r < d.count; r++) {
      let key = '';
      for (const c of cols) key += `${c[r]},`;
      if (seen.has(key)) continue;
      seen.add(key);
      take(r);
    }
  }
  needs.standIns = [...stand].sort((a, b) => a.localeCompare(b));
  memo.set(d, { key, needs });
  return needs;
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

/** The host's model packs' unit lists by their place in the catalogue folder, as read from its server. */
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
