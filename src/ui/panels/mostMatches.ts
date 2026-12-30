import type { Group } from '../../library/api';

/** The map with the most matches, over its modes and types; none below two matches or without a map name (DESIGN.md R3-3). */
export function mostMatchesMap(groups: readonly Pick<Group, 'game' | 'map' | 'count'>[]): { game: string | null; map: string; count: number } | null {
  const by = new Map<string, { game: string | null; map: string; count: number }>();
  for (const g of groups) {
    if (!g.map) continue;
    const k = `${g.game ?? ''}\u0000${g.map}`;
    const m = by.get(k) ?? { game: g.game, map: g.map, count: 0 };
    m.count += g.count;
    by.set(k, m);
  }
  let best: { game: string | null; map: string; count: number } | null = null;
  for (const m of by.values()) if (m.count >= 2 && (!best || m.count > best.count)) best = m;
  return best;
}
