/**
 * Units a person sends out, as tracks of their own. A table can log a ship's
 * aircraft squadrons and torpedoes on the ship's own rows, told apart only by
 * a `unit` column (World of Warships: `plane:<squadron id>`,
 * `torpedo:<owner>:<n>`) with its `unitKind` (aircraft, torpedo; without it a
 * `unit` column is a unit type, as in a strategy game, and nothing splits) and
 * `unitType` (fighter, dive_bomber, ...). Read as one track, the carrier
 * would fly with its planes.
 *
 * So at load each unit gets a track of its own, named after its owner, what
 * it is and which of the owner's it is: "Smith · dive bomber 2". The owner
 * keeps every row without a unit (its positions, shots, drops).
 *
 * The app's core does the same (`split_unit_tracks`, native/crates/core/src/build.rs):
 * the same names in the same order, so both loads give the same persons.
 */

import type { Dictionary } from './growable';

/** The columns that make a row a unit's (`unit` the unit's id; kind and type name it). */
export const UNIT_COLUMN = 'unit';
export const UNIT_KIND_COLUMN = 'unitKind';
export const UNIT_TYPE_COLUMN = 'unitType';

/** What a unit is called in its track's name: its type ("dive bomber"), else its kind ("torpedo"), else "unit". */
export function unitWord(kind: string, type: string): string {
  const w = (type.trim() || kind.trim() || 'unit').toLowerCase().replace(/[_-]+/g, ' ');
  return w;
}

/** A unit track's name: "owner · word n", or "word n" for no owner. */
export function unitTrackName(owner: string, word: string, n: number): string {
  return `${owner ? `${owner} · ` : ''}${word} ${n}`;
}

/**
 * Moves the rows of every unit (a non-empty `unit` label) onto a track of its
 * own: `personIds` is rewritten in place, new names interned into `persons`.
 * Units are numbered per owner and word in the order they first appear.
 * Returns how many tracks were made.
 */
export function splitUnitTracks(
  personIds: Uint32Array,
  persons: Dictionary,
  unit: { ids: Uint32Array; labels: readonly string[] },
  kind: { ids: Uint32Array; labels: readonly string[] } | null,
  type: { ids: Uint32Array; labels: readonly string[] } | null,
): number {
  const isUnit = unit.labels.map((l) => l.trim() !== '');
  if (!isUnit.some(Boolean)) return 0;
  const counts = new Map<string, number>();
  const tracks = new Map<string, number>();
  const n = personIds.length;
  for (let r = 0; r < n; r++) {
    const u = unit.ids[r];
    if (!isUnit[u]) continue;
    const owner = personIds[r];
    const key = `${owner}\u0001${u}`;
    let id = tracks.get(key);
    if (id === undefined) {
      const word = unitWord(kind ? (kind.labels[kind.ids[r]] ?? '') : '', type ? (type.labels[type.ids[r]] ?? '') : '');
      const ok = `${owner}\u0001${word}`;
      const k = (counts.get(ok) ?? 0) + 1;
      counts.set(ok, k);
      id = persons.intern(unitTrackName(persons.labels[owner] ?? '', word, k));
      tracks.set(key, id);
    }
    personIds[r] = id;
  }
  return tracks.size;
}

/** The `how` of a coarse sample in two dimensions (World of Warships' minimap): its height is not in the data. */
export const HOW_COLUMN = 'how';
export const FLAT_HOW = 'minimap';

/**
 * A unit's samples whose height the data does not have (`how` minimap: x and z only, y written 0) at the
 * height of the unit's nearest sample before that has one, else after, else the middle height of every
 * unit's samples that have one: a squadron seen only on the minimap flies on at its height instead of
 * diving to the sea between its real samples. Run after `splitUnitTracks` (`personIds` the units' own).
 * `vertical` is the data's up axis, raw. Returns how many rows were given a height.
 */
export function fillFlatHeights(
  personIds: Uint32Array,
  unit: { ids: Uint32Array; labels: readonly string[] },
  how: { ids: Uint32Array; labels: readonly string[] },
  vertical: Float32Array,
): number {
  const isUnit = unit.labels.map((l) => l.trim() !== '');
  const flat = how.labels.map((l) => l.trim().toLowerCase() === FLAT_HOW);
  if (!flat.some(Boolean)) return 0;
  const n = Math.min(personIds.length, vertical.length);
  const last = new Map<number, number>();
  const pending: number[] = [];
  const known: number[] = [];
  for (let r = 0; r < n; r++) {
    if (!isUnit[unit.ids[r]]) continue;
    const p = personIds[r];
    if (flat[how.ids[r]]) {
      const h = last.get(p);
      if (h !== undefined) vertical[r] = h;
      else pending.push(r);
    } else if (Number.isFinite(vertical[r])) {
      last.set(p, vertical[r]);
      known.push(vertical[r]);
    }
  }
  let filled = 0;
  for (let r = 0; r < n; r++) if (isUnit[unit.ids[r]] && flat[how.ids[r]]) filled++;
  if (!pending.length) return filled;
  // Those with no height before: the next one's, walking back.
  const next = new Map<number, number>();
  const wanted = new Set(pending);
  for (let r = n - 1; r >= 0; r--) {
    if (!isUnit[unit.ids[r]]) continue;
    const p = personIds[r];
    if (!flat[how.ids[r]]) {
      if (Number.isFinite(vertical[r])) next.set(p, vertical[r]);
    } else if (wanted.has(r)) {
      const h = next.get(p);
      if (h !== undefined) {
        vertical[r] = h;
        wanted.delete(r);
      }
    }
  }
  if (wanted.size && known.length) {
    known.sort((a, b) => a - b);
    const mid = known[(known.length - 1) >> 1];
    for (const r of wanted) vertical[r] = mid;
  } else if (wanted.size) filled -= wanted.size;
  return filled;
}
