import type { Dataset } from '../state/types';
import { sourceBuffers } from './columnSource';

/**
 * Every distinct ArrayBuffer in a dataset, for the transfer list.
 *
 * Deduplicated because transferring the same buffer twice is a hard error, and
 * the axis remap deliberately aliases arrays instead of copying them.
 */
export function collectBuffers(d: Dataset): Transferable[] {
  const seen = new Set<ArrayBufferLike>();
  const add = (v: ArrayBufferView | null | undefined) => {
    if (v) seen.add(v.buffer);
  };
  add(d.px);
  add(d.py);
  add(d.pz);
  add(d.time);
  add(d.yaw);
  add(d.pitch);
  add(d.personId);
  add(d.teamId);
  add(d.personTeam);
  add(d.personSlot);
  add(d.teamSizes);
  // Per-row columns that were being left off this list, and so were structured-
  // cloned instead: `lifetime` and `sessionId` are four bytes a row each, which
  // is another 340MB copied on a 43M-row load, at the exact moment the tab is
  // holding both the worker's arrays and the main thread's. Anything per-row
  // added to `Dataset` from here on belongs in this list.
  add(d.lifetime);
  add(d.sessionId);
  add(d.sessionRows);
  add(d.sessionStart);
  add(d.sessionEnd);
  add(d.personShared);
  for (const a of d.attrs) add(a.data);
  // The row map for the columns read later (`columnSource.ts`): a byte to four a row.
  if (d.columnSource) for (const b of sourceBuffers(d.columnSource)) seen.add(b);
  return [...seen] as Transferable[];
}
