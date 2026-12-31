/** Short ids for what the host has on screen (`room.ts`), the same on every machine for the same thing. */

import type { NeedKind } from './room';
import { dataKey } from './dataShare';

/** A short id for a need (`[a-z0-9_-]`, at most 24: it travels in presence). */
export function needId(kind: NeedKind, key: string): string {
  const pre = { level: 'lv', catalog: 'ct', 'model-pack': 'mp', cars: 'cr', 'figure-pack': 'fg', data: 'dt', laps: 'lp' }[kind];
  return `${pre}${shortHash(`${kind}|${key.toLowerCase()}`)}`;
}

/** FNV-1a, 32 bits, in base 36. */
export function shortHash(s: string): string {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h.toString(36);
}

/** The data need's id of a pick: the same for the same files on any machine. */
export function dataNeedId(picked: Parameters<typeof dataKey>[0], links?: Parameters<typeof dataKey>[1]): string {
  return needId('data', dataKey(picked, links));
}
