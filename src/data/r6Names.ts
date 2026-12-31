/**
 * Rainbow Six tables from before `heat3d-r6-replay` 0.21.0 have the names of Buck's two rifles the wrong way round: his
 * C8-SFW is called CAMRS and his CAMRS C8-SFW. Put right as such a table is read, so that nobody has to convert again.
 * Other operators' CAMRS (Brava's) is another item and was always right, so it goes by whose rifle a row names.
 *
 * The converter's version is not in the table; the column `heldItem`, new in the same version, tells them apart.
 */

import type { Dictionary } from './growable';

const BUCK = 'Buck';
const NAMES = ['C8-SFW', 'CAMRS'] as const;
/** The columns that name a rifle, and the column that says whose it is. */
const WHOSE: Readonly<Record<string, string>> = { primary: 'operator', loadout: 'operator', weapon: 'operator', item: 'operator', byItem: 'byOperator' };
/** At a death `weapon` is the one that killed: the other's. */
const AT_DEATH = ['event', 'death', 'otherOperator'] as const;

const other = (label: string): string => label.split('|').map((w) => (w === NAMES[0] ? NAMES[1] : w === NAMES[1] ? NAMES[0] : w)).join('|');

export interface NameColumn {
  name: string;
  d?: Dictionary;
  ids?: Uint32Array;
}

/** The columns that say whose rifle column `name` names, where the table's names (`has`: its columns) are to be put right; none: nothing to do. */
export function rifleOwnerColumns(name: string, has: ReadonlySet<string>): string[] {
  const by = WHOSE[name];
  if (!by || !has.has('pawn') || has.has('heldItem')) return [];
  const need = name === 'weapon' ? [by, AT_DEATH[0], AT_DEATH[2]] : [by];
  return need.every((n) => has.has(n)) ? need : [];
}

/** Puts the names of Buck's rifles right in a table's columns (`has`: every column of the file); how many cells changed. */
export function rightBucksRifles(columns: readonly NameColumn[], has: ReadonlySet<string>): number {
  let changed = 0;
  const read = (name: string | undefined, label: string): ((r: number) => boolean) | null => {
    const c = columns.find((x) => x.name === name);
    if (!c?.d || !c.ids) return null;
    const { ids } = c;
    const id = c.d.labels.indexOf(label);
    return (r) => ids[r] === id;
  };
  for (const c of columns) {
    const owners = rifleOwnerColumns(c.name, has);
    const own = read(owners[0], BUCK);
    const dead = read(owners[1], AT_DEATH[1]);
    const killer = read(owners[2], BUCK);
    if (!own || (owners.length > 1 && !(dead && killer)) || !c.d || !c.ids) continue;
    const to = c.d.labels.map((l, i) => (other(l) === l ? i : -1));
    if (!to.includes(-1)) continue;
    for (let i = 0; i < to.length; i++) if (to[i] < 0) to[i] = c.d.intern(other(c.d.labels[i]));
    for (let r = 0; r < c.ids.length; r++) {
      if (to[c.ids[r]] === c.ids[r] || !(dead?.(r) ? killer! : own)(r)) continue;
      c.ids[r] = to[c.ids[r]];
      changed++;
    }
  }
  return changed;
}
