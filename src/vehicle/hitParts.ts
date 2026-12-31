/** What a hit's row says it damaged. Apart from `hits.ts`: the mass analysis' worker reads it too. */

import { moduleGroup } from '../damage/model';

/**
 * How much a hit's list of parts says: 'all' the vehicle's parts are followed, so none listed means none damaged;
 * 'listed' the ones the game reported; 'out' the file names only what was knocked out; 'none' this file does not say
 * what this hit damaged.
 */
export type PartsBasis = 'all' | 'listed' | 'out' | 'none';

/** A part or crew member a hit damaged. */
export interface HitPart {
  /** The game's own name for it (`driver_dm`, `main gun breech`); in words: `damage/partName.ts`. */
  name: string;
  /** What it had left after the hit, 0..1; null where the data does not say. */
  left: number | null;
  /** Out of action after it. */
  out: boolean;
  crew: boolean;
}

/**
 * The parts a hit's row lists (`damagedParts`, with the per cent left in `damagedHealth`; `destroyedParts` those it
 * destroyed), and how much that says (`damagedFrom`: 'health' the vehicle's parts were followed, 'destroyed' the list
 * is the destroyed ones).
 */
export function partsOfHit(damaged: string, left: string, destroyed: string, from: string): { parts: HitPart[]; basis: PartsBasis } {
  const words = (s: string) => s.split(',').map((x) => x.trim());
  const health = words(left);
  const lost = new Set(words(destroyed).filter(Boolean));
  const parts: HitPart[] = [];
  words(damaged).forEach((name, i) => {
    if (!name) return;
    const pc = health[i] ? Number(health[i]) : NaN;
    const gone = lost.delete(name) || from === 'destroyed';
    parts.push({ name, left: Number.isFinite(pc) ? pc / 100 : gone ? 0 : null, out: gone || pc === 0, crew: moduleGroup(name) === 'crew' });
  });
  for (const name of lost) parts.push({ name, left: 0, out: true, crew: moduleGroup(name) === 'crew' });
  return { parts, basis: from === 'health' ? 'all' : !parts.length ? 'none' : damaged && from !== 'destroyed' ? 'listed' : 'out' };
}

/** For a game whose files say neither how fast a shell or weapon struck nor what it damaged: said on the card. */
export function notSaid(): { speedBasis: 'none'; parts: HitPart[]; partsBasis: 'none' } {
  return { speedBasis: 'none', parts: [], partsBasis: 'none' };
}
