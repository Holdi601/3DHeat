/**
 * What a person holds in their hands, row by row, from a table's item column (`HELD_ITEM_COLUMNS`: Ready or Not's
 * `item`) and the model pack's weapons and gadgets (`figurepack.ts` `packItems`): which model each person's figure
 * holds (`holdItem.ts`), and at which rows the hands are empty.
 *
 * A game names its items otherwise than its pack's units (`G3A4` for `Primary_G3A4`, `Suspect_Makarov2Handed` for
 * `Secondary_Makarov_2Handed`): `matchItem` takes the names apart from case, punctuation and the slot words, and finds the
 * unit whose name is the item's or holds it whole. An item no unit matches is drawn as nothing - never another weapon in
 * its place - and counted (`HeldItems.missing`).
 *
 * An empty cell says nothing (an event's row): the person holds what their row before says; empty hands are named (`None`).
 *
 * v1: one item a person, the one they hold most over the recording (in the hands, not holstered); at the rows where
 * they hold another, nothing (`EMPTY_HANDS` on the row's arm code). Holstered, cowering, hands up or bound: put away
 * (`personRig.ts` `itemAway`).
 */

import { drop as dropPart, missing as missingPart } from '../load/register';
import { t } from '../i18n';
import { ATTACHMENT_COLUMNS, HELD_ITEM_COLUMNS } from '../data/postureColumns';
import { whoseColumn } from '../data/matchRows';
import { rowReader, rowsIn } from '../data/packed';
import type { Dataset } from '../state/types';
import { fittedItem, modelPackIndexStamp, packItems, type PackItem } from './figurepack';
import { armCodes } from './personActions';
import { EMPTY_HANDS, WEAPON } from './personRig';

/** Words of a pack unit's or a game's item name that say its slot, not the item, at its start. */
const SLOT_WORDS = new Set(['primary', 'secondary', 'launcher', 'suspect']);
/** A version word at its end. */
const VERSION = /^v\d+$/;
/** Names that say the hands hold nothing. */
const EMPTY = new Set(['', 'none', 'null', 'nothing', 'empty', 'unarmed', 'hands', 'fists', 'noweapon', 'na']);
/** Shorter than this, a name is no item's (no containment on it). */
const MIN_NAME = 3;

/** An item's name as it is matched: lower case, letters and digits alone, without the slot words and the version. */
export function normItem(name: string): string {
  const words = String(name ?? '')
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  while (words.length > 1 && SLOT_WORDS.has(words[0])) words.shift();
  while (words.length > 1 && VERSION.test(words[words.length - 1])) words.pop();
  return words.join('');
}

/** Whether an item name says the hands hold nothing (`None`, an empty cell). */
export function emptyItem(name: string): boolean {
  return EMPTY.has(normItem(name));
}

/**
 * The pack item an item name is (`normItem` on both): the one named the same, else the one whose name holds the item's
 * whole (or is held whole in it) with the fewest letters over; a mesh's file name (`SK_...`) only when the same. Null
 * for none, and for an empty hand.
 */
export function matchItem(name: string, items: readonly PackItem[]): PackItem | null {
  const n = normItem(name);
  if (EMPTY.has(n) || n.length < MIN_NAME) return null;
  let best: PackItem | null = null;
  let score = Infinity;
  for (const it of items) {
    for (const raw of [it.id, ...it.names]) {
      const k = normItem(raw);
      if (k.length < MIN_NAME) continue;
      let s: number;
      if (k === n) s = 0;
      else if (/^s[km]_/i.test(raw)) continue;
      else if (k.includes(n) || n.includes(k)) s = 1 + Math.abs(k.length - n.length);
      else continue;
      // A tie: the shorter unit id (the plain one before its variants), then the first by name.
      if (s < score || (s === score && best && (it.id.length < best.id.length || (it.id.length === best.id.length && it.id < best.id)))) {
        best = it;
        score = s;
      }
    }
  }
  return best;
}

/** Knives and things thrown, by the game's own name; what fires them is none (`oneHanded`). */
const ONE_HAND = /knife|bayonet|karambit|dagger|machete|tomahawk|hatchet|grenade|molotov|flash_?bang|cs_?gas|decoy/i;
const FIRES = /launcher|gl\b|m203|m320|m32/i;
/** Whether an item is held in one hand, the other arm free: a knife, a grenade. By its name; one not known so is held in both. */
export function oneHanded(name: string): boolean {
  return ONE_HAND.test(name) && !FIRES.test(name);
}

export interface HeldItems {
  /** Per person (`Dataset.personId`): the model of the item their figure holds (`PackItem.model`), '' none. */
  model: string[];
  /**
   * Per row: the arm code (`personActions.ts` `armCodes`), with `EMPTY_HANDS` added where the person's figure holds an
   * item and the row's hands do not hold it (another item, none, one the pack has no model of).
   */
  codes: Uint8Array;
  /**
   * Per row as `codes`, for people drawn with the item of each row (`at`): `EMPTY_HANDS` added only where the row's
   * hands hold no item the pack has.
   */
  rowCodes: Uint8Array;
  /** The model of the item a row's hands hold, '' none (or none the pack has). */
  at: (row: number) => string;
  /** Whether a row's item is held in one hand (`oneHanded`). */
  single: (row: number) => boolean;
  /** The item names no pack unit matches, and at how many rows (drawn as empty hands). */
  missing: Map<string, number>;
  /** The item names matched, and the unit each is. */
  matched: Map<string, string>;
}

interface ItemTable {
  attrs: Dataset['attrs'];
  personId: ArrayLike<number> | null;
  /** How many persons (`personLabels`). */
  persons: number;
  /** Whose each row is, for what goes on from row to row: each person's in each match (`data/matchRows.ts`); absent: the person's. */
  whose?: () => { data: ArrayLike<number> | null; count: number };
}

/** A table's item column (`HELD_ITEM_COLUMNS`, the first there is), a category column. */
export function itemColumn(attrs: Dataset['attrs']): Dataset['attrs'][number] | null {
  for (const name of HELD_ITEM_COLUMNS) {
    const a = attrs.find((x) => x.kind === 'category' && x.categories && x.name.trim().toLowerCase() === name);
    if (a) return a;
  }
  return null;
}

/** The attachments a cell names: one after the other with `|` (or `+`) between, an empty place for a slot with nothing on it. */
export function attachmentNames(cell: string): string[] {
  return cell
    .split(/[|+]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * What each person holds (`HeldItems`) by a table's item column and a pack's items; null where it has no item column or
 * the pack no items. `fit`: a weapon's model with the attachments the row names on it (`weaponParts.ts`); a row that
 * names none (an empty cell) has the weapon as the game builds it.
 */
export function heldItems(d: ItemTable, items: readonly PackItem[], fit?: (model: string, parts: string[]) => string): HeldItems | null {
  const col = itemColumn(d.attrs);
  if (!col || !items.length || !d.personId) return null;
  const cats = col.categories ?? [];
  const read = rowReader(col);
  const rows = rowsIn(col);
  const arm = armCodes(d.attrs);
  // Each item name once: its unit (an index into `units`), -1 none.
  const units: PackItem[] = [];
  const unitOf = new Int32Array(cats.length).fill(-1);
  const matched = new Map<string, string>();
  for (let c = 0; c < cats.length; c++) {
    const it = matchItem(String(cats[c] ?? ''), items);
    if (!it) continue;
    let u = units.indexOf(it);
    if (u < 0) u = units.push(it) - 1;
    unitOf[c] = u;
    matched.set(String(cats[c]), it.id);
  }
  // Per row its unit: an empty cell goes on with the person's last one.
  const persons = Math.max(1, d.persons);
  const unsaid = cats.map((c) => !String(c ?? '').trim());
  const rowsOf = d.whose?.();
  const whose = rowsOf?.data ?? d.personId;
  const all = rowsOf?.count ?? persons;
  const carry = new Int32Array(all).fill(-1);
  const unit = new Int16Array(rows);
  // A weapon with what the row says is on it: a unit of its own for each set of attachments, made where first met.
  const fitCol = fit ? d.attrs.find((x) => x.kind === 'category' && x.categories && ATTACHMENT_COLUMNS.includes(x.name.trim().toLowerCase())) : undefined;
  const readFit = fitCol ? rowReader(fitCol) : null;
  const named = (fitCol?.categories ?? []).map((c) => attachmentNames(String(c ?? '')));
  const fitted = new Map<number, number>();
  const withFit = (r: number, u: number): number => {
    const a = u >= 0 && readFit ? readFit(r) : -1;
    if (a < 0 || !named[a]?.length) return u;
    const key = u * named.length + a;
    let v = fitted.get(key);
    if (v === undefined) {
      const model = fit!(units[u].model, named[a]);
      v = model === units[u].model ? u : units.findIndex((q) => q.model === model);
      if (v < 0) v = units.push({ ...units[u], model }) - 1;
      fitted.set(key, v);
    }
    return v;
  };
  for (let r = 0; r < rows; r++) {
    const p = whose[r];
    const c = read(r);
    const own = unsaid[c] ? -1 : withFit(r, unitOf[c] ?? -1);
    if (!unsaid[c] && p < all) carry[p] = own;
    unit[r] = p < all ? carry[p] : own;
  }
  // The rows each person holds each item in the hands (not put away).
  const nu = Math.max(1, units.length);
  const count = new Uint32Array(persons * nu);
  const missing = new Map<string, number>();
  const unmatched = new Uint32Array(cats.length);
  for (let r = 0; r < rows; r++) {
    const c = read(r);
    if ((unitOf[c] ?? -1) < 0) {
      unmatched[c]++;
      continue;
    }
    const u = unit[r];
    if (u < 0) continue;
    const st = arm ? arm[r] & 7 : 0;
    if (st === WEAPON.holstered || st === WEAPON.cower) continue;
    const p = d.personId[r];
    if (p < persons) count[p * nu + u]++;
  }
  for (let c = 0; c < cats.length; c++) if (unmatched[c] && !emptyItem(String(cats[c] ?? ''))) missing.set(String(cats[c]), unmatched[c]);
  const own = new Int32Array(persons).fill(-1);
  const model: string[] = new Array(persons).fill('');
  for (let p = 0; p < persons; p++) {
    let top = 0;
    for (let u = 0; u < units.length; u++)
      if (count[p * nu + u] > top) {
        top = count[p * nu + u];
        own[p] = u;
      }
    if (own[p] >= 0) model[p] = units[own[p]].model;
  }
  const codes = new Uint8Array(rows);
  const rowCodes = new Uint8Array(rows);
  for (let r = 0; r < rows; r++) {
    const a = arm ? arm[r] : 0;
    const p = d.personId[r];
    const mine = p < persons ? own[p] : -1;
    codes[r] = mine >= 0 && unit[r] !== mine ? (a & 7) + EMPTY_HANDS : a;
    rowCodes[r] = mine >= 0 && unit[r] < 0 ? (a & 7) + EMPTY_HANDS : a;
  }
  const one = units.map((u) => [u.id, ...u.names].some(oneHanded));
  return { model, codes, rowCodes, at: (r) => units[unit[r]]?.model ?? '', single: (r) => one[unit[r]] ?? false, missing, matched };
}

const cache = new WeakMap<object, { key: string; value: HeldItems | null }>();

/** `heldItems` of a dataset with the items of `game`'s pack, kept until the packs change. */
export function heldItemsFor(d: Dataset, game: string | null): HeldItems | null {
  if (!game || !d.personId) return null;
  const key = `${modelPackIndexStamp()}:${game}`;
  const hit = cache.get(d);
  if (hit && hit.key === key) return hit.value;
  const value = heldItems({ attrs: d.attrs, personId: d.personId, persons: d.personLabels.length, whose: () => whoseColumn(d) }, packItems(game), (model, parts) => fittedItem(model, game, parts));
  cache.set(d, { key, value });
  // Weapons without a model on this PC: said in the load line until the data goes (load/register.ts).
  if (value?.missing.size) missingPart('weapons-missing', 'weapons', t('load.why.weaponsMissing', { count: value.missing.size }));
  else dropPart('weapons-missing');
  return value;
}
