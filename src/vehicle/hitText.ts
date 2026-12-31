/**
 * What a hit card says of a hit's kind and damage, the same on the hit-mark tip and the vehicle panel's card.
 *
 * - The hit type where the data names it (`damageKind`): a penetration, an over-penetration, a ricochet...
 * - The part struck where it is named (`damagePart`: bow, midship, stern, citadel).
 * - The damage: the shell's own where it is known; where the converter could only book one number for several
 *   shells, that number and how many shared it; "unknown" where the data has a damage basis but none for this
 *   shell - never a guess.
 * - The speed it struck at: recorded, or measured from the weapon's own places (said so); "not recorded for this hit"
 *   where the game writes it for some hits only. The hit analysis' estimate (`mass/store.ts`) is not shown here.
 * - The crew and parts it knocked out, and those it damaged with what they had left; "none" only where the vehicle's
 *   parts are followed, else "not in this file".
 */

import { int, t } from '../i18n';
import { partLabel, partList } from '../damage/partName';
import type { VehicleHit } from './hits';
import type { HitPart } from './hitParts';

const KINDS = new Set(['penetration', 'overpen', 'nopen', 'ricochet', 'shatter', 'explosion', 'torpedo', 'impact', 'ram', 'secondary', 'fire', 'flooding']);
const SHIP_PARTS = new Set(['bow', 'midship', 'stern', 'citadel', 'superstructure', 'casemate', 'turret']);

export function hitDetailRows(h: VehicleHit): [string, string][] {
  const rows: [string, string][] = [];
  if (h.damageKind) rows.push([t('vehicle.card.hitType'), KINDS.has(h.damageKind) ? t(`vehicle.hitKind.${h.damageKind}`) : h.damageKind]);
  if (h.partName) rows.push([t('vehicle.card.partStruck'), SHIP_PARTS.has(h.partName) ? t(`vehicle.shipPart.${h.partName}`) : h.partName]);
  if (h.damage !== null) rows.push([t('vehicle.card.damage'), int(h.damage)]);
  else if (h.damageBasis === 'group' && h.groupDamage !== undefined && h.groupShells !== undefined)
    rows.push([t('vehicle.card.damage'), t('vehicle.card.damageShared', { total: int(h.groupDamage), shells: int(h.groupShells) })]);
  else if (h.damageBasis === 'none') rows.push([t('vehicle.card.damage'), '0']);
  else if (h.damageBasis) rows.push([t('vehicle.card.damage'), t('vehicle.card.damageUnknown')]);
  if (h.speedBasis && h.kind === 'hit') rows.push([t('vehicle.card.speed'), speedText(h)]);
  rows.push(...partRows(h));
  return rows;
}

function speedText(h: VehicleHit): string {
  if (h.speed === undefined) return t('vehicle.card.speedNone');
  return t(h.speedBasis === 'measured' ? 'vehicle.card.speedMeasured' : 'vehicle.card.speedRecorded', { v: int(h.speed) });
}

/** Parts named at most, the rest counted: a killing hit can take twenty. */
const MOST = 6;

/** The damaged parts of a kind with the least each had left: "Ammunition ×2 (40 % left), Turret turning (89 % left)". */
function leftList(parts: readonly HitPart[]): string {
  const by = new Map<string, { n: number; left: number | null }>();
  for (const p of parts) {
    const l = partLabel(p.name);
    const a = by.get(l);
    if (!a) by.set(l, { n: 1, left: p.left });
    else {
      a.n++;
      if (p.left !== null) a.left = a.left === null ? p.left : Math.min(a.left, p.left);
    }
  }
  // The worst first: the rest may only be counted.
  const all = [...by].sort((a, b) => (a[1].left ?? 2) - (b[1].left ?? 2)).map(([l, a]) => `${l}${a.n > 1 ? ` ×${a.n}` : ''}${a.left !== null ? ` (${t('vehicle.card.left', { v: Math.round(a.left * 100) })})` : ''}`);
  return all.length <= MOST ? all.join(', ') : `${all.slice(0, MOST).join(', ')} ${t('damage.part.more', { n: all.length - MOST })}`;
}

/** The crew and parts a hit knocked out and damaged, or that the file does not say. */
export function partRows(h: VehicleHit): [string, string][] {
  if (!h.partsBasis || !h.parts || h.kind !== 'hit') return [];
  const rows: [string, string][] = [];
  const pick = (crew: boolean, out: boolean) => h.parts!.filter((p) => p.crew === crew && p.out === out);
  const out = (key: string, l: HitPart[]) => l.length && rows.push([t(key), partList(l.map((p) => p.name), MOST)]);
  const hurt = (key: string, l: HitPart[]) => l.length && rows.push([t(key), leftList(l)]);
  out('vehicle.card.crewOut', pick(true, true));
  hurt('vehicle.card.crewHurt', pick(true, false));
  out('vehicle.card.partsOut', pick(false, true));
  hurt('vehicle.card.partsHurt', pick(false, false));
  if (rows.length) return rows;
  if (h.partsBasis === 'all') return [[t('vehicle.card.partsAny'), t('vehicle.card.partsNone')]];
  if (h.partsBasis === 'out') return [[t('vehicle.card.partsAny'), t('vehicle.card.partsNoneOut')]];
  // A hit that did no damage and says no more: "not in this file" would only raise a question it answers.
  return h.outcome === 'nodamage' ? [] : [[t('vehicle.card.partsAny'), t('vehicle.card.partsUnknown')]];
}
