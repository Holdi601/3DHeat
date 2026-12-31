/** A track's name as people say it, worked out once per dataset. Apart from `replayData.ts`, for the workers. */

import { rowsOf } from '../../state/lineage';
import type { Dataset } from '../../state/types';

const nameCache = new WeakMap<Dataset, (string | undefined)[]>();

/**
 * An OCAP map marker's name to read (`ocap.ts`: "marker <text or type> #M7"): the text its author wrote,
 * or its type in words ("mil_dot" -> "dot"). Null for any other label.
 */
export function markerWords(label: string): string | null {
  const m = /^marker (.+?)\s*#M\d+$/.exec(label);
  if (!m) return null;
  return /^[a-z]+(_\w+)+$/i.test(m[1]) ? m[1].replace(/^(hd|mil|loc|respawn)_/i, '').replace(/_+/g, ' ') : m[1];
}

/**
 * A track's name: its person label, with a Tacview id suffix (" #1a2") taken
 * off; a pilot and their aircraft read "Viper 1 (F-16C_50)".
 */
export function trackName(d: Dataset, person: number, row: number): string {
  // By track number, not by a key made for each call: an overlay of many matches has millions of tracks.
  let cache = nameCache.get(rowsOf(d));
  if (!cache) nameCache.set(rowsOf(d), (cache = []));
  const hit = cache[person];
  if (hit !== undefined) return hit;
  const label = d.personLabels[person] ?? String(person);
  // Without a pilot a Tacview object is "(T-90A) #1a2": the type alone.
  const bare = markerWords(label) ?? label.replace(/\s*#[0-9a-f]+$/i, '');
  const name = (/^\(([^()]*)\)$/.test(bare) ? bare.slice(1, -1) : bare) || label;
  cache[person] = name;
  void row;
  return name;
}
