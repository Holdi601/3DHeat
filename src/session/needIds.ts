/** Short ids for what the host has on screen (`room.ts`), the same on every machine for the same thing. */

import type { NeedKind } from './room';
import { dataKey } from './dataShare';
import { shortHash } from './shortHash';

export { shortHash };

/** A short id for a need (`[a-z0-9_-]`, at most 24: it travels in presence). */
export function needId(kind: NeedKind, key: string): string {
  const pre = { level: 'lv', catalog: 'ct', 'model-pack': 'mp', cars: 'cr', 'figure-pack': 'fg', data: 'dt', laps: 'lp' }[kind];
  return `${pre}${shortHash(`${kind}|${key.toLowerCase()}`)}`;
}

const PICTURE_OR_MODEL = ['glb', 'gltf', 'png', 'jpg', 'jpeg', 'webp'];

/**
 * Whether a level of this machine is the one a room's need is about, told by the need's id: what the host has on screen
 * is called by its name only once it is shared. The same names as `sameLevel` (`levelRequest.ts`) fit.
 */
export const isLevelOf = (id: string, entry: { name: string; path?: string }): boolean => levelNameOf(id, entry) !== null;

/** The name a room's need `id` is made of, for one who has that level as `entry`; null for another level. */
export function levelNameOf(id: string, entry: { name: string; path?: string }): string | null {
  const file = entry.path?.split('/').pop();
  return [entry.name, ...(file ? [file] : []), ...PICTURE_OR_MODEL.map((e) => `${entry.name}.${e}`)].find((n) => !!n && needId('level', n) === id) ?? null;
}

/** The data need's id of a pick: the same for the same files on any machine. */
export function dataNeedId(picked: Parameters<typeof dataKey>[0], links?: Parameters<typeof dataKey>[1]): string {
  return needId('data', dataKey(picked, links));
}
