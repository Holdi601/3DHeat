/**
 * What the brick worker does (`cloudWorker.ts`), as a plain class so tests (no workers in Node) run it in place.
 */

import type { WorldGrid } from '../worldHeat';
import { decodeBrick, type DecodedBrick } from './brickFormat';
import { cloudSums, type BrickFrame, type BrickPlace } from './cloudGrid';

/** A brick's head, for the source's bookkeeping. */
export interface BrickHead {
  key: string;
  rows: number;
  max: number;
  estimate: boolean;
  ok: boolean;
  /** Bytes the decoded brick holds (its cells and counts). */
  bytes?: number;
}

export type CloudJob =
  | { kind: 'decode'; seq: number; items: { key: string; bytes: Uint8Array }[] }
  | { kind: 'drop'; seq: number; keys: string[] }
  | { kind: 'sums'; seq: number; keys: string[]; grid: WorldGrid; frame: BrickFrame; place: BrickPlace; scale: number };

export type CloudReply = { kind: 'decoded'; seq: number; heads: BrickHead[] } | { kind: 'dropped'; seq: number } | { kind: 'sums'; seq: number; sums: Uint32Array; bricks: number; rows: number };

export class BrickStoreLocal {
  private bricks = new Map<string, DecodedBrick>();

  run(job: CloudJob): CloudReply {
    if (job.kind === 'decode') {
      const heads: BrickHead[] = [];
      for (const it of job.items) {
        try {
          const b = decodeBrick(it.bytes);
          this.bricks.set(it.key, b);
          heads.push({ key: it.key, rows: b.rows, max: b.max, estimate: b.estimate, ok: true, bytes: b.cells.byteLength + b.counts.byteLength });
        } catch {
          heads.push({ key: it.key, rows: 0, max: 0, estimate: false, ok: false });
        }
      }
      return { kind: 'decoded', seq: job.seq, heads };
    }
    if (job.kind === 'drop') {
      for (const k of job.keys) this.bricks.delete(k);
      return { kind: 'dropped', seq: job.seq };
    }
    const set: DecodedBrick[] = [];
    let rows = 0;
    for (const k of job.keys) {
      const b = this.bricks.get(k);
      if (!b) continue;
      set.push(b);
      rows += b.rows;
    }
    return { kind: 'sums', seq: job.seq, sums: cloudSums(job.grid, job.frame, job.place, set, job.scale), bricks: set.length, rows };
  }
}
