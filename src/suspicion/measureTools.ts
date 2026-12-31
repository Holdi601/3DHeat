/** What the measuring tests (`measure.test.ts`, `games/measure-games.test.ts`) say of a set of verdicts: shares with their range, never names. */

import type { PlayerVerdict } from './types';

/** The share at or above a number, with its 95 % range (Wilson). */
export function share(list: PlayerVerdict[], x: number) {
  const n = list.length;
  const k = list.filter((p) => p.likelihood >= x).length;
  if (!n) return { k, n, pct: NaN, lo: NaN, hi: NaN };
  const z = 1.96;
  const p = k / n;
  const mid = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  const r = (v: number) => Math.round(v * 10000) / 100;
  return { k, n, pct: r(p), lo: r(Math.max(0, mid - half)), hi: r(mid + half) };
}
export const rates = (l: PlayerVerdict[]) => ({ over10: share(l, 0.1), over25: share(l, 0.25), over50: share(l, 0.5), over90: share(l, 0.9) });
export const reasons = (p: PlayerVerdict) => ({ pct: Math.round(p.likelihood * 1000) / 10, range: p.range?.map((x) => Math.round(x * 1000) / 10), matches: p.matches.length, signals: Object.fromEntries(Object.entries(p.signals).filter(([, s]) => s.llr > 0.05).map(([id, s]) => [id, `${s.llr.toFixed(2)}${s.matchesUnusual ? ` (${s.matchesUnusual}/${s.matchesWith})` : ''}`])) });
