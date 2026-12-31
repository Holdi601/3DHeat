/** Who a target's name in a table of hero abilities means. */

import { rowReader } from '../data/packed';
import type { Dataset } from '../state/types';

const plain = (s: string) => s.toLowerCase().replace(/^npc_dota_/, '').replace(/^hero_/, '').replace(/[^a-z0-9]/g, '');

const heroes = new WeakMap<Dataset, Map<string, number[]>>();

/** The persons who play each hero, by the hero's plain name (column `hero`). */
export function heroPersons(d: Dataset): Map<string, number[]> {
  let out = heroes.get(d);
  if (out) return out;
  out = new Map();
  const col = d.attrs.find((a) => a.kind === 'category' && /^hero$/i.test(a.name.trim()));
  if (col?.categories && d.personId) {
    const ids = rowReader(col);
    const seen = new Set<number>();
    for (let r = 0; r < d.count; r++) {
      const key = d.personId[r] * 65536 + ids(r);
      if (seen.has(key)) continue;
      seen.add(key);
      const name = plain(col.categories[ids(r)] ?? '');
      if (name) out.set(name, [...(out.get(name) ?? []), d.personId[r]]);
    }
  }
  heroes.set(d, out);
  return out;
}

/** Who a target's name means: `nameOf` gives the display name of the game's id. -1: no hero, or several play it. */
export function targetPerson(d: Dataset, target: string, nameOf: (id: string) => string): number {
  if (!target) return -1;
  const by = heroPersons(d);
  const hit = by.get(plain(nameOf(`npc_dota_${target}`))) ?? by.get(plain(target));
  return hit?.length === 1 ? hit[0] : -1;
}
