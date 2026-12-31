/**
 * What aircraft and ships drop, read from the table's `drop` rows (World of
 * Warships, heat3d-wows 0.11): each bomb, rocket, aerial torpedo and depth
 * charge on its owner's row, `x y z` where it comes down (a ship's depth
 * charge: where it is rolled off), `seconds` how long it falls or sinks,
 * `ammoType` what it is. The aircraft that dropped it is not named; the
 * weapons layer finds it among the owner's squadrons (`unitOwners`,
 * `render/weapons.ts`).
 *
 * Worked out once a dataset; null for a table without such rows.
 */

import type { Dataset } from '../state/types';
import type { UnitGroup } from './unitGroups';
import { cell, rowReader } from './packed';
import { ANY_MATCH, matchIdsOf } from './matchRows';

export interface Drop {
  row: number;
  /** When it is let go, dataset seconds, and how long it falls (or sinks) to where it ends. */
  t: number;
  fall: number;
  /** What it is: its legend group (an aerial torpedo goes with the torpedoes). */
  group: Extract<UnitGroup, 'bomb' | 'rocket' | 'depth_charge' | 'torpedo'>;
  /** Dropped by an aircraft (else rolled off a ship: a depth charge). */
  air: boolean;
  /** The owner's person (its squadrons' owner: `unitOwners`). */
  owner: number;
  /** The match it falls in (`matchRows.ts`). */
  match: number;
  /** Where it comes down (a ship's depth charge: where it starts). */
  x: number;
  y: number;
  z: number;
  /** Its diameter, millimetres (NaN: not given). */
  calibre: number;
}

/** Event labels of a drop. */
const DROP = /^drop$/i;
/** A drop's fall when the data gives none, seconds. */
const DEFAULT_FALL = 1.5;

const cache = new WeakMap<Dataset, Drop[] | null>();

/** A drop's group by its ammunition and the row's reason (`bomb`, `rocket`, `depth_charge`); null for one not known. */
export function dropGroup(ammo: string, reason: string): Drop['group'] | null {
  const a = ammo.trim().toLowerCase();
  if (a === 'bomb' || a === 'rocket' || a === 'depth_charge' || a === 'torpedo') return a;
  const r = reason.trim().toLowerCase();
  if (r === 'bomb' || r === 'skip_bomb' || r === 'skip bomb') return 'bomb';
  if (r === 'rocket' || r === 'depth_charge') return r;
  return null;
}

export function dropsOf(d: Dataset): Drop[] | null {
  if (cache.has(d)) return cache.get(d)!;
  const cat = (re: RegExp) => d.attrs.find((a) => a.kind === 'category' && a.categories && re.test(a.name.trim())) ?? null;
  const num = (re: RegExp) => d.attrs.find((a) => a.kind === 'number' && re.test(a.name.trim())) ?? null;
  const ev = cat(/^events?$/i);
  let out: Drop[] | null = null;
  if (ev && d.time && d.personId && ev.categories!.some((c) => DROP.test(c.trim()))) {
    const ammo = cat(/^ammo.?type$/i);
    const reason = cat(/^reason$/i);
    const weapon = cat(/^weapon$/i);
    const seconds = num(/^seconds$/i);
    const calibre = num(/^calibre$/i);
    const isDrop = ev.categories!.map((c) => DROP.test(c.trim()));
    const ids = rowReader(ev);
    const label = (a: typeof ammo, r: number) => (a ? (a.categories![cell(a, r)] ?? '') : '');
    const value = (a: typeof seconds, r: number) => (a ? cell(a, r) : NaN);
    out = [];
    const matchAt = matchIdsOf(d).at;
    for (let r = 0; r < d.count; r++) {
      if (!isDrop[ids(r)]) continue;
      const group = dropGroup(label(ammo, r), label(reason, r));
      if (!group) continue;
      const fall = value(seconds, r);
      out.push({
        row: r,
        t: d.time[r],
        fall: Number.isFinite(fall) && fall > 0 ? fall : DEFAULT_FALL,
        group,
        air: !/^depth.?charge$/i.test(label(weapon, r).trim()),
        owner: d.personId[r],
        match: matchAt(r),
        x: d.px[r],
        y: d.py[r],
        z: d.pz[r],
        calibre: value(calibre, r),
      });
    }
    out.sort((a, b) => a.t - b.t);
    if (!out.length) out = null;
  }
  cache.set(d, out);
  return out;
}

/** How many drops of a match are falling at `t`, by group. */
export function dropsFalling(drops: readonly Drop[] | null, t: number, match = ANY_MATCH): Partial<Record<Drop['group'], number>> {
  const out: Partial<Record<Drop['group'], number>> = {};
  if (!drops) return out;
  for (const k of drops) {
    if (k.t > t) break;
    if (t <= k.t + k.fall && (match === ANY_MATCH || k.match === match)) out[k.group] = (out[k.group] ?? 0) + 1;
  }
  return out;
}

const owners = new WeakMap<Dataset, Int32Array>();

/**
 * Per person, the person that sent it out (`unitTracks.ts` names a unit "owner · word n"), -1 for none: a
 * squadron's carrier. Only persons whose name is a unit's and whose owner is a person of the data.
 */
export function unitOwners(d: Dataset): Int32Array {
  const hit = owners.get(d);
  if (hit) return hit;
  const n = d.personLabels.length;
  const out = new Int32Array(Math.max(1, n)).fill(-1);
  const byName = new Map<string, number>();
  for (let p = 0; p < n; p++) if (!byName.has(d.personLabels[p])) byName.set(d.personLabels[p], p);
  for (let p = 0; p < n; p++) {
    const m = UNIT_NAME.exec(d.personLabels[p] ?? '');
    if (!m) continue;
    const o = byName.get(m[1]);
    if (o !== undefined && o !== p) out[p] = o;
  }
  owners.set(d, out);
  return out;
}

/** A unit's track name: its owner, " · ", a word and its number (`unitTrackName`). */
const UNIT_NAME = /^(.*) · [^·]+ \d+$/;
