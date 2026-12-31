/**
 * The Charts bar under the view (ui/chartsBar): whether it is open, and the
 * charts it holds - the ones it starts with, chosen by what the data has, and
 * those put there. A starting chart is no sign of the document until it is
 * changed: then a copy of it is, and the starting one goes.
 */

import { create } from 'zustand';
import { CANON } from '../../data/canonical';
import { metaOf } from '../../charts/data';
import { normalizeSpec, type ChartSpec } from '../../charts/types';
import type { Dataset } from '../../state/types';
import { ALL, makeSign, type Sign } from './sign';

const KEY = '3dheat.chartsBar';

interface BarState {
  open: boolean;
  /** The starting charts taken out, by their ids. */
  off: string[];
}

function saved(): BarState {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<BarState> | null;
    return { open: v?.open === true, off: Array.isArray(v?.off) ? v.off.filter((x) => typeof x === 'string') : [] };
  } catch {
    return { open: false, off: [] };
  }
}

export const useBar = create<BarState>(saved);
/** Taken out here, by hand: what the next visit starts without. What others in a session take out is not kept. */
let mine = useBar.getState().off;
let fromOthers = false;
export function takenOutByOthers(off: string[]): void {
  fromOthers = true;
  useBar.setState({ off });
  fromOthers = false;
}
useBar.subscribe((s, p) => {
  if (s.open === p.open && (s.off === p.off || fromOthers)) return;
  if (s.off !== p.off && !fromOthers) mine = [...new Set([...mine.filter((x) => s.off.includes(x) || !p.off.includes(x)), ...s.off.filter((x) => !p.off.includes(x))])];
  try {
    localStorage.setItem(KEY, JSON.stringify({ open: s.open, off: mine }));
  } catch {
    // Private windows and full storage: it lasts this visit.
  }
});

/** The id of a starting chart; its title's message is `chartsBar.start.<name>`. */
export const STARTER = 'bar:';
/** Every starting chart there is, by its name. */
export const STARTERS = ['byClass', 'rowsByClass', 'overTime', 'rowsOverTime', 'distance'] as const;

/** A column that says how far apart a shot and what it hit were. */
const DISTANCE = /^(kill|hit|shot|fight|target|engagement)?[ _]?(distance|dist|range)([ _](to[ _]target|m))?$/i;
const WEAPON_CLASS = /^(weapon|gun|damage)[ _]?(class|type|category)$/i;
const CLASS = /^(class|role|operator|hero|agent|kit)$/i;
const WEAPON = /^weapon([ _]?name)?$/i;

const cache = new WeakMap<Dataset, Sign[]>();

/** The charts the bar starts with on this data: who is knocked out by what, when, and from how far; only what it can say. */
export function starters(ds: Dataset): Sign[] {
  const had = cache.get(ds);
  if (had) return had;
  const meta = metaOf(ds);
  const event = meta.columns.find((c) => c.name === meta.event);
  const kills = meta.kill.map((i) => event?.labels?.[i]).filter((l): l is string => l !== undefined);
  const only: Pick<ChartSpec, 'filter'> = kills.length ? { filter: { column: event!.name, values: kills } } : {};
  const cats = meta.columns.filter((c) => c.kind === 'category' && (c.labels?.length ?? 0) > 1);
  const cat = (test: (n: string) => boolean) => cats.find((c) => test(c.name.trim()))?.name;
  const cls = cat((n) => n === CANON.vehicleClass) ?? cat((n) => WEAPON_CLASS.test(n)) ?? cat((n) => CLASS.test(n)) ?? cat((n) => WEAPON.test(n));
  const teams = meta.teams.length > 1;
  const out: Sign[] = [];
  const add = (name: (typeof STARTERS)[number], spec: Partial<ChartSpec>) => out.push(makeSign(ALL, normalizeSpec({ ...spec, ...only }), 0, { id: `${STARTER}${name}`, bar: true }));
  if (cls || teams) add(kills.length ? 'byClass' : 'rowsByClass', { kind: 'bar', group: cls ? `col:${cls}` : 'team', top: 8 });
  if (ds.time) add(kills.length ? 'overTime' : 'rowsOverTime', { kind: 'line', group: teams ? 'team' : 'none', time: 'match', bins: 40 });
  const far = kills.length ? ds.attrs.find((a) => a.kind === 'number' && a.max > a.min && DISTANCE.test(a.name.trim())) : undefined;
  if (far) add('distance', { kind: 'histogram', x: far.name, group: 'none', bins: 24 });
  cache.set(ds, out);
  return out;
}

/** The bar's charts in their order: the starting ones still there, then those put there. */
export function barSigns(ds: Dataset | null, signs: readonly Sign[], volumes: readonly { id: string }[], off: readonly string[]): Sign[] {
  if (!ds) return [];
  // Changed by anyone in the session: their copy is in the document, for everyone.
  const gone = new Set([...off, ...signs.map((s) => s.from)]);
  return [...starters(ds).filter((s) => !gone.has(s.id)), ...signs.filter((s) => s.bar && (s.volumeId === ALL || volumes.some((v) => v.id === s.volumeId)))];
}
