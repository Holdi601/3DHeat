/** Who a target's name in a table of hero abilities means. */

import { matchIdsOf, matchOfRow, whoseRows } from '../data/matchRows';
import { rowReader } from '../data/packed';
import type { Dataset } from '../state/types';

const plain = (s: string) => s.toLowerCase().replace(/^npc_dota_/, '').replace(/^hero_/, '').replace(/[^a-z0-9]/g, '');

const heroes = new WeakMap<Dataset, Map<string, number[]>>();

/** The persons who play each hero in each match, by the match and the hero's plain name (column `hero`): `heroKey`. */
export function heroPersons(d: Dataset): Map<string, number[]> {
  let out = heroes.get(d);
  if (out) return out;
  out = new Map();
  const col = d.attrs.find((a) => a.kind === 'category' && /^hero$/i.test(a.name.trim()));
  if (col?.categories && d.personId) {
    const ids = rowReader(col);
    const { at: match } = matchIdsOf(d);
    const { at: whose, count } = whoseRows(d);
    const seen = new Set<number>();
    for (let r = 0; r < d.count; r++) {
      const key = whose(r) + count * ids(r);
      if (seen.has(key)) continue;
      seen.add(key);
      const name = plain(col.categories[ids(r)] ?? '');
      const at = heroKey(match(r), name);
      if (name) out.set(at, [...(out.get(at) ?? []), d.personId[r]]);
    }
  }
  heroes.set(d, out);
  return out;
}

const heroKey = (match: number, name: string) => `${match}:${name}`;

/** Who a target's name on a row means: `nameOf` gives the display name of the game's id. -1: no hero, or several play it in that match. */
export function targetPerson(d: Dataset, target: string, nameOf: (id: string) => string, row: number): number {
  if (!target) return -1;
  const by = heroPersons(d);
  const match = matchOfRow(d, row);
  const hit = by.get(heroKey(match, plain(nameOf(`npc_dota_${target}`)))) ?? by.get(heroKey(match, plain(target)));
  return hit?.length === 1 ? hit[0] : -1;
}
