/**
 * A person's units as figures: a squadron's planes, a torpedo, and what
 * aircraft and ships drop (bombs, rockets, depth charges). The data names a
 * unit by its kind and type (`unitKind` aircraft or torpedo, `unitType`
 * fighter, dive_bomber, ...; a drop row's `ammoType` bomb, rocket,
 * depth_charge), its owner's name stands in its `vehicle` and `type`
 * columns (a carrier's), so the figure comes from these columns, never from
 * the owner's: a carrier's fighter is a fighter, not a carrier.
 *
 * Planes are the built-in figure of their nation and role, at true size (a
 * World of Warships plane name is P, nation, A, role, number:
 * "PJAB508_Kaga_stock" a Japanese torpedo bomber - a B5N). Torpedoes by
 * their diameter. Each kind has its group, for the legend and its on/off
 * switch (`UNIT_GROUPS`).
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { CATALOG } from './catalog';
import { cell } from '../data/packed';
export { UNIT_GROUPS, unitGroupOf, type UnitGroup } from '../data/unitGroups';

/** Roles: fighter, dive bomber, torpedo bomber, skip bomber, scout (and the rest as fighters). */
type Role = 'F' | 'D' | 'B' | 'L' | 'S';

/** Built-in figures by nation (the plane name's letter) and role: a carrier plane of that navy, or its nearest. */
const BY_NATION: Record<string, Partial<Record<Role, string>>> = {
  // USA: Hellcat, Helldiver, Avenger.
  A: { F: 'f6f-hellcat', D: 'sb2c-helldiver', B: 'tbf-avenger', L: 'sb2c-helldiver' },
  // Japan: Zero, Val, Kate, Judy.
  J: { F: 'a6m-zero', D: 'd3a-val', B: 'b5n-kate', L: 'd4y' },
  // Germany: the Bf 109 T (the carrier Bf 109), the Stuka, a biplane torpedo bomber as the Fi 167.
  G: { F: 'bf-109-t', D: 'ju-87-stuka', B: 'swordfish', L: 'ju-87-stuka' },
  // Britain: the Seafire, the Swordfish.
  B: { F: 'seafire-47', D: 'sb2c-helldiver', B: 'swordfish', L: 'sb2c-helldiver' },
  // The Commonwealth flew British types.
  U: { F: 'seafire-47', D: 'sb2c-helldiver', B: 'swordfish', L: 'sb2c-helldiver' },
  // USSR.
  R: { F: 'yak-9', D: 'il-2', B: 'il-2', L: 'il-2' },
  // Italy: the Re.2001, the Stuka as the Picchiatello.
  I: { F: 're-2001', D: 'ju-87-stuka', B: 'tbf-avenger', L: 'ju-87-stuka' },
};
const DEFAULT_PLANE: Record<Role, string> = { F: 'ww2-fighter', D: 'sb2c-helldiver', B: 'tbf-avenger', L: 'sb2c-helldiver', S: 'ar-196' };

/** A World of Warships plane name: P, nation, A, role, number. */
const WOWS_PLANE = /^P([A-Z])A([A-Z])\d/i;

const ROLE_OF_TYPE: Record<string, Role> = { fighter: 'F', dive_bomber: 'D', torpedo_bomber: 'B', skip_bomber: 'L', scout: 'S' };

/** The figure of a plane by its type and name; null when none fits (an airship). */
export function planeFigure(type: string, name: string): string | null {
  const ty = type.trim().toLowerCase();
  // The airship escorted in Airship Escort: a rigid one.
  if (ty === 'airship') return CATALOG['zeppelin'] ? 'zeppelin' : null;
  const m = WOWS_PLANE.exec(name.trim());
  const role: Role = ROLE_OF_TYPE[ty] ?? (m && 'FDBLS'.includes(m[2].toUpperCase()) ? (m[2].toUpperCase() as Role) : 'F');
  // Scouts are float planes whatever their navy.
  const k = role === 'S' ? DEFAULT_PLANE.S : ((m ? BY_NATION[m[1].toUpperCase()]?.[role] : undefined) ?? DEFAULT_PLANE[role]);
  return CATALOG[k] ? k : CATALOG[DEFAULT_PLANE[role]] ? DEFAULT_PLANE[role] : null;
}

/** A torpedo's figure by its diameter, millimetres (NaN: the 533 mm). */
export function torpedoFigure(calibre: number): string {
  if (!Number.isFinite(calibre) || calibre <= 0) return 'torpedo-533';
  if (calibre < 500) return 'torpedo-450';
  if (calibre >= 560 && calibre < 590) return 'torpedo-mk13';
  if (calibre >= 590) return 'torpedo-610';
  return 'torpedo-533';
}

/** What a dropped load is drawn as: a bomb, a rocket, a depth charge (an aircraft's: a bomb's shape), an aerial torpedo. */
export function dropFigure(ammo: string, weapon: string, calibre: number): string | null {
  const a = ammo.trim().toLowerCase();
  if (a === 'bomb') return 'ww2-bomb-500';
  if (a === 'rocket') return CATALOG['zuni'] ? 'zuni' : 'rp-3';
  if (a === 'depth_charge') return /aircraft/i.test(weapon) ? 'ww2-bomb-250' : 'depth-charge';
  if (a === 'torpedo') return torpedoFigure(calibre);
  return null;
}

/** The columns a dataset names its units by; null without a `unitKind` column. */
export interface UnitColumns {
  kind: AttributeColumn;
  type: AttributeColumn | null;
  name: AttributeColumn | null;
  calibre: AttributeColumn | null;
}

const cat = (d: Dataset, re: RegExp) => d.attrs.find((a) => a.kind === 'category' && a.categories && re.test(a.name.trim())) ?? null;
const num = (d: Dataset, re: RegExp) => d.attrs.find((a) => a.kind === 'number' && re.test(a.name.trim())) ?? null;

export function unitColumns(d: Dataset): UnitColumns | null {
  const kind = cat(d, /^unit.?kind$/i);
  if (!kind) return null;
  return { kind, type: cat(d, /^unit.?type$/i), name: cat(d, /^vehicle$/i), calibre: num(d, /^calibre$/i) };
}

const label = (a: AttributeColumn | null, row: number) => (a ? (a.categories![cell(a, row)] ?? '') : '');

/** The unit kind and type at a row ('' for a row of no unit). */
export function unitAt(c: UnitColumns, row: number): { kind: string; type: string } {
  return { kind: label(c.kind, row), type: label(c.type, row) };
}

/**
 * A row's unit figure: undefined for a row of no unit (its figure is found as any other's), else the
 * figure (null: none fits). `cache` keeps one answer per kind, type, name and calibre.
 */
export function unitFigureAt(c: UnitColumns, row: number, cache: Map<string, string | null>): string | null | undefined {
  const kind = label(c.kind, row).trim().toLowerCase();
  if (!kind) return undefined;
  const type = label(c.type, row);
  const name = label(c.name, row);
  const cal = c.calibre ? cell(c.calibre, row) : NaN;
  const key = `${kind}\u0001${type}\u0001${name}\u0001${cal}`;
  let k = cache.get(key);
  if (k === undefined) {
    k = kind === 'aircraft' ? planeFigure(type, name) : kind === 'torpedo' ? torpedoFigure(cal) : null;
    if (k && !CATALOG[k]) k = null;
    cache.set(key, k);
  }
  return k;
}

/** A unit row's type text for its symbol class (`classify`): "aircraft+fighter", "torpedo". */
export function unitTypeText(c: UnitColumns, row: number): string | null {
  const kind = label(c.kind, row).trim();
  if (!kind) return null;
  const type = label(c.type, row).trim();
  return type ? `${kind}+${type}` : kind;
}
