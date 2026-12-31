/**
 * A CS2 shot's spread and what made it so, as rows for its card: the server's own total (recorded, exact), and where
 * the file splits it, the parts with where each comes from. Movement is never worked out: it is the rest, the total
 * less the known parts ("movement and the rest"). See the CS2 converter's docs/aim.md.
 */

import type { ShotInaccuracy } from './volleys';

export type InaccuracySource = 'recorded' | 'files' | 'worked' | 'rest';

export interface InaccuracyPart {
  /** i18n key under `salvo.inacc.`. */
  key: 'total' | 'base' | 'scope' | 'air' | 'fire' | 'rest';
  /** Tangent: metres off per metre of range. */
  value: number;
  source: InaccuracySource;
}

/** The card's rows: the total first, then the parts the file has (a zero scope or air left out). */
export function inaccuracyParts(i: ShotInaccuracy | null): InaccuracyPart[] {
  if (!i || !Number.isFinite(i.total)) return [];
  const out: InaccuracyPart[] = [{ key: 'total', value: i.total, source: 'recorded' }];
  if (!Number.isFinite(i.base)) return out;
  out.push({ key: 'base', value: i.base, source: 'files' });
  if (Number.isFinite(i.scope) && i.scope !== 0) out.push({ key: 'scope', value: i.scope, source: 'files' });
  if (Number.isFinite(i.air) && i.air !== 0) out.push({ key: 'air', value: i.air, source: 'files' });
  if (Number.isFinite(i.fire)) out.push({ key: 'fire', value: i.fire, source: 'worked' });
  if (Number.isFinite(i.rest)) out.push({ key: 'rest', value: i.rest, source: 'rest' });
  return out;
}

/** The file was converted without the game installed: the total only, the parts not known. */
export function inaccuracyPartsMissing(i: ShotInaccuracy | null): boolean {
  return !!i && Number.isFinite(i.total) && !Number.isFinite(i.base);
}
