/**
 * What a hit card says of a hit's kind and damage, the same on the hit-mark tip and the vehicle panel's card.
 *
 * - The hit type where the data names it (`damageKind`): a penetration, an over-penetration, a ricochet...
 * - The part struck where it is named (`damagePart`: bow, midship, stern, citadel).
 * - The damage: the shell's own where it is known; where the converter could only book one number for several
 *   shells, that number and how many shared it; "unknown" where the data has a damage basis but none for this
 *   shell - never a guess.
 */

import { t } from '../i18n';
import type { VehicleHit } from './hits';

const KINDS = new Set(['penetration', 'overpen', 'nopen', 'ricochet', 'shatter', 'explosion', 'torpedo', 'impact', 'ram', 'secondary', 'fire', 'flooding']);
const PARTS = new Set(['bow', 'midship', 'stern', 'citadel', 'superstructure', 'casemate', 'turret']);

const int = (v: number) => Math.round(v).toLocaleString();

export function hitDetailRows(h: VehicleHit): [string, string][] {
  const rows: [string, string][] = [];
  if (h.damageKind) rows.push([t('vehicle.card.hitType'), KINDS.has(h.damageKind) ? t(`vehicle.hitKind.${h.damageKind}`) : h.damageKind]);
  if (h.partName) rows.push([t('vehicle.card.partStruck'), PARTS.has(h.partName) ? t(`vehicle.shipPart.${h.partName}`) : h.partName]);
  if (h.damage !== null) rows.push([t('vehicle.card.damage'), int(h.damage)]);
  else if (h.damageBasis === 'group' && h.groupDamage !== undefined && h.groupShells !== undefined)
    rows.push([t('vehicle.card.damage'), t('vehicle.card.damageShared', { total: int(h.groupDamage), shells: int(h.groupShells) })]);
  else if (h.damageBasis === 'none') rows.push([t('vehicle.card.damage'), '0']);
  else if (h.damageBasis) rows.push([t('vehicle.card.damage'), t('vehicle.card.damageUnknown')]);
  return rows;
}
