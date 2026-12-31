/**
 * The heat of abilities: which casts (ability, hero, what they hit), and where - where the hero stood, or where the
 * ability landed. The second is a dataset of its own, made from the loaded one: the casts alone, each standing at the
 * point it was aimed at. Only the heat map shows it: in the replay the heroes keep their own places.
 *
 * No table records a miss, so none is claimed: a cast hit a hero or a unit where the table says so, by the target in
 * its row or by damage of that hero with that ability within `HIT_S`; else no hit is recorded.
 */

import { columnsPending } from '../data/columnWant';
import { sliceBudget } from '../data/slices';
import { dataToWorld } from '../render/pose';
import { deriveFrom } from '../state/lineage';
import { matchIdsOf } from '../data/matchRows';
import type { Dataset } from '../state/types';
import { ABILITY_COLUMNS } from './abilityColumns';
import { SHOWN_KINDS } from './abilityShown';
import { abilityUses, placeOf, type Use } from './abilityUses';
import { cell, rowReader, withData } from '../data/packed';

export type Hit = 'hero' | 'unit' | 'none';
export type Place = 'cast' | 'landed';

/** Damage this long after a cast is still its own, seconds: longer adds next to nothing (1,011 casts of a real match). */
export const HIT_S = 3;
const SLACK_S = 0.05;

export interface Cast extends Omit<Use, 'at'> {
  hit: Hit;
  /** Where it landed, in the view's coordinates; null: the table names no point. */
  at: [number, number, number] | null;
}

const cache = new WeakMap<Dataset, Cast[]>();

/** Every cast of a hero's ability or item in time order, with what it hit and where it landed. */
export function castsOf(d: Dataset): Cast[] {
  const known = cache.get(d);
  if (known) return known;
  // Some of the columns still in the files (`abilityColumns.ts`): nothing yet, and nothing kept.
  if (sliceBudget.ms !== Infinity && columnsPending(ABILITY_COLUMNS)) return [];
  const uses = abilityUses(d).filter((u) => SHOWN_KINDS.has(u.kind));
  const col = (name: string) => d.attrs.find((a) => a.name.trim().toLowerCase() === name);
  const numbers = (name: string) => {
    const a = col(name);
    return a && a.kind !== 'category' ? rowReader(a) : null;
  };
  const words = (name: string) => {
    const a = col(name);
    return a?.categories ? (r: number) => (a.categories![cell(a, r)] ?? '').trim() : null;
  };
  // Damage by hero, ability and match (loaded together they run on one clock), in the rows' own order: by time.
  const matchAt = matchIdsOf(d).at;
  const damage = new Map<string, { time: number; hero: boolean }[]>();
  const event = col('event');
  const damageId = event?.categories?.indexOf('damage') ?? -1;
  const text = words('text');
  const other = words('other');
  if (uses.length && damageId >= 0 && text && other && d.time && d.personId) {
    const ev = rowReader(event!);
    for (let r = 0; r < d.count; r++) {
      if (ev(r) !== damageId) continue;
      const key = `${matchAt(r)}|${d.personId[r]}|${text(r)}`;
      const list = damage.get(key);
      const hit = { time: d.time[r], hero: other(r).startsWith('hero_') };
      if (list) list.push(hit);
      else damage.set(key, [hit]);
    }
  }
  const to = [numbers('tox'), numbers('toy'), numbers('toz')];
  const out = uses.map((u): Cast => {
    let hit: Hit = u.target ? (u.target.startsWith('hero_') ? 'hero' : 'unit') : 'none';
    if (hit !== 'hero')
      for (const x of damage.get(`${matchAt(u.row)}|${u.person}|${u.ability}`) ?? []) {
        if (x.time < u.time - SLACK_S) continue;
        if (x.time > u.time + HIT_S) break;
        if (x.hero) {
          hit = 'hero';
          break;
        }
        hit = 'unit';
      }
    // The converter's own point (heat3d-dota 0.12), else the order's row (older tables).
    const p = to[0] && to[1] && to[2] ? { x: to[0](u.row), y: to[1](u.row), z: to[2](u.row) } : null;
    let at: Cast['at'] = null;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) {
      const w = dataToWorld(p, d.axes);
      at = [w.x, w.y, w.z];
    } else {
      const own = placeOf(d, u);
      if (own) at = [...own];
    }
    return { ...u, hit, at };
  });
  cache.set(d, out);
  return out;
}

/** The dataset's own columns that hold a value a row (positions apart). */
const ROW_COLUMNS = ['time', 'yaw', 'pitch', 'personId', 'teamId', 'sessionId'] as const;

export interface CastChoice {
  /** The ability's id; '' for all. */
  ability: string;
  /** The person index; -1 for all. */
  person: number;
  hit: Hit | 'any';
}

export function chosen(casts: readonly Cast[], c: CastChoice): Cast[] {
  return casts.filter((x) => (!c.ability || x.ability === c.ability) && (c.person < 0 || x.person === c.person) && (c.hit === 'any' || x.hit === c.hit));
}

/** The abilities used, the most used first. */
export function abilitiesUsed(casts: readonly Cast[]): { ability: string; count: number }[] {
  const n = new Map<string, number>();
  for (const c of casts) n.set(c.ability, (n.get(c.ability) ?? 0) + 1);
  return [...n].map(([ability, count]) => ({ ability, count })).sort((a, b) => b.count - a.count || a.ability.localeCompare(b.ability));
}

/**
 * `casts` as a dataset for the heat map: their rows alone, at the hero or where they landed. `without` counts the
 * casts left out because the table names no point for them: the view says so.
 */
export function castDataset(d: Dataset, casts: readonly Cast[], place: Place): { data: Dataset; without: number } {
  const kept = (place === 'landed' ? casts.filter((c) => c.at) : [...casts]).sort((a, b) => a.row - b.row);
  const rows = Uint32Array.from(kept, (c) => c.row);
  const n = rows.length;
  const pick = <T extends Float32Array | Float64Array | Uint32Array | Uint16Array | Uint8Array | Int32Array>(a: T): T => {
    const out = new (a.constructor as new (n: number) => T)(n);
    for (let i = 0; i < n; i++) out[i] = a[rows[i]];
    return out;
  };
  const at = (axis: 0 | 1 | 2, own: Float32Array) => Float32Array.from(kept, (c) => (place === 'landed' ? c.at![axis] : own[c.row]));
  const px = at(0, d.px);
  const py = at(1, d.py);
  const pz = at(2, d.pz);
  // The columns with a value a row, by name: a list a session or a person can have as many entries by chance.
  const data: Record<string, unknown> = { ...d };
  for (const k of ROW_COLUMNS) {
    const v = d[k];
    if (v) data[k] = pick(v);
  }
  const span = (a: Float32Array): [number, number] => a.reduce<[number, number]>(([lo, hi], v) => [Math.min(lo, v), Math.max(hi, v)], [Infinity, -Infinity]);
  const [[minX, maxX], [minY, maxY], [minZ, maxZ]] = [span(px), span(py), span(pz)];
  Object.assign(data, {
    id: `${d.id}|casts|${place}`, count: n, px, py, pz, pyTrue: undefined, native: undefined, columnSource: undefined, lifetime: null, sessionRows: null,
    attrs: d.attrs.map((a) => {
      const read = rowReader(a);
      const out = a.kind === 'number' ? new Float32Array(n) : new Uint32Array(n);
      for (let i = 0; i < n; i++) out[i] = read(rows[i]);
      return withData(a, out);
    }),
    bounds: n ? { ...d.bounds, minX, maxX, minY, maxY, minZ, maxZ } : d.bounds,
  });
  const out = data as unknown as Dataset;
  deriveFrom(out, d);
  return { data: out, without: casts.length - n };
}
