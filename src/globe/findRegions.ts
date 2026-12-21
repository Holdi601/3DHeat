/** Finding a country or province by what was typed: exact names and codes first, then beginnings, then anywhere in the name. */

import { plain, type Region } from './regions';

export function findRegions<R extends Region & { area: number }>(list: R[], text: string): R[] {
  const q = plain(text);
  if (!q) return list;
  const rank = (r: R): number => {
    let best = 9;
    for (const n of [r.name, r.long, r.own]) {
      if (!n) continue;
      const p = plain(n);
      best = Math.min(best, p === q ? 0 : p.startsWith(q) ? 1 : p.includes(` ${q}`) ? 2 : p.includes(q) ? 3 : 9);
    }
    return [r.a2, r.a3, r.code].some((x) => x && plain(x) === q) ? Math.min(best, 1) : best;
  };
  return list
    .map((r) => [rank(r), r] as const)
    .filter(([k]) => k < 9)
    .sort((a, b) => a[0] - b[0] || b[1].area - a[1].area)
    .map(([, r]) => r);
}
