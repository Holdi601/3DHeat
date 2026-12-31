/**
 * The strategy games' figures by name, and what each is: data alone, for the workers (the shapes are in `rts.ts`).
 */

export const RTS_KINDS = [
  'worker', 'trooper', 'caster', 'orb', 'buggy', 'tank', 'walker', 'walker-small', 'mine', 'beast-small', 'beast', 'beast-large',
  'flyer-small', 'flyer', 'ship-small', 'ship', 'ship-large', 'boat', 'eye', 'larva', 'egg',
  'turret', 'supply', 'refinery', 'hall', 'tech', 'addon', 'base', 'tower', 'minerals', 'geyser', 'rocks', 'view',
] as const;
export type RtsKind = (typeof RTS_KINDS)[number];

const FLIES = new Set<string>(['flyer-small', 'flyer', 'ship-small', 'ship', 'ship-large', 'eye']);

/** What a kind moves in. */
export const rtsKindDomain = (kind: RtsKind): 'air' | 'sea' | 'ground' => (FLIES.has(kind) ? 'air' : kind === 'boat' ? 'sea' : 'ground');

/** What a figure's name (`rts-ship`) moves in; null for any other name. */
export function rtsDomain(name: string): 'air' | 'sea' | 'ground' | null {
  const kind = name.startsWith('rts-') ? (name.slice(4) as RtsKind) : null;
  return kind && RTS_KINDS.includes(kind) ? rtsKindDomain(kind) : null;
}
