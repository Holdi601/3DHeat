/**
 * The figure overlay's blocks on their way to a worker (`overlayWorker.ts`), and the worker's side:
 * the page reads the loaded rows a step at a time and sends each block over (`encodeOverlayBlock`);
 * the worker appends them (`OverlaySink`) and, at the end, sorts and finishes the dataset there,
 * the longest part of the build (capacity benchmark 2026-12-13: 48 s at 200M rows, all of it on the page).
 */

import { EVERY_COLUMN, DatasetBuilder, type BlockAttr, type SourceBlock } from '../data/builder';
import type { Dataset } from '../state/types';

/** A block as sent: its arrays copied (transferred), the labels new since the last block. */
export interface OverlayBlockMessage {
  kind: 'block';
  /** The overlay's rows in all (the builder's size), sent with every block. */
  total: number;
  rows: number;
  px: Float32Array;
  py: Float32Array;
  pz: Float32Array;
  time: Float64Array;
  yaw: Float32Array | null;
  pitch: Float32Array | null;
  personIds: Uint32Array;
  teamIds: Uint32Array;
  attrs: Array<{ name: string; kind: 'number' | 'category'; data: Float32Array | Uint32Array }>;
  from?: SourceBlock['from'];
  /** Labels added since the block before: persons (person · group), teams, and each category column's. */
  personLabels: string[];
  teamLabels: string[];
  categories: Record<string, string[]>;
}

export type OverlayWorkerRequest = OverlayBlockMessage | { kind: 'finish'; name: string };

export type OverlayWorkerResponse =
  /** A block appended: the page may send another. */
  | { kind: 'took' }
  | { kind: 'phase'; key: string; done?: number; total?: number }
  | { kind: 'done'; dataset: Dataset }
  | { kind: 'error'; message: string };

/** The page's side: what of each label list it has sent. */
export class OverlayBlockEncoder {
  private persons = 0;
  private teams = 0;
  private readonly cats = new Map<string, number>();

  /** `block` as a message and its transfer list: every array copied, so the loaded columns stay the page's. */
  encode(block: SourceBlock, total: number): { message: OverlayBlockMessage; transfer: Transferable[] } {
    const transfer: Transferable[] = [];
    const copy = <T extends Float32Array | Float64Array | Uint32Array>(a: T): T => {
      const c = a.slice() as T;
      transfer.push(c.buffer as ArrayBuffer);
      return c;
    };
    const time = block.time ? Float64Array.from(block.time) : new Float64Array(block.rows);
    transfer.push(time.buffer);
    const categories: Record<string, string[]> = {};
    const attrs = block.attrs.map((a: BlockAttr) => {
      if (a.kind === 'category') {
        const had = this.cats.get(a.name) ?? 0;
        categories[a.name] = a.categories.slice(had);
        this.cats.set(a.name, a.categories.length);
      }
      return { name: a.name, kind: a.kind, data: copy(a.data) };
    });
    const message: OverlayBlockMessage = {
      kind: 'block',
      total,
      rows: block.rows,
      px: copy(block.px),
      py: copy(block.py),
      pz: copy(block.pz),
      time,
      yaw: block.yaw ? copy(block.yaw) : null,
      pitch: block.pitch ? copy(block.pitch) : null,
      personIds: copy(block.personIds ?? new Uint32Array(block.rows)),
      teamIds: copy(block.teamIds ?? new Uint32Array(block.rows)),
      attrs,
      ...(block.from ? { from: { ...block.from, rows: copy(block.from.rows), kind: copy(block.from.kind) } } : {}),
      personLabels: block.personLabels.slice(this.persons),
      teamLabels: block.teamLabels.slice(this.teams),
      categories,
    };
    this.persons = block.personLabels.length;
    this.teams = block.teamLabels.length;
    return { message, transfer };
  }
}

/** The worker's side: the blocks appended as they come, the dataset finished at the end. */
export class OverlaySink {
  private builder: DatasetBuilder | null = null;
  private readonly persons: string[] = [];
  private readonly teams: string[] = [];
  private readonly cats = new Map<string, string[]>();

  append(m: OverlayBlockMessage): void {
    this.builder ??= new DatasetBuilder(m.total);
    this.builder.byHand = EVERY_COLUMN;
    this.persons.push(...m.personLabels);
    this.teams.push(...m.teamLabels);
    for (const [name, add] of Object.entries(m.categories)) {
      const list = this.cats.get(name) ?? [];
      list.push(...add);
      this.cats.set(name, list);
    }
    this.builder.append({
      rows: m.rows,
      px: m.px,
      py: m.py,
      pz: m.pz,
      time: m.time,
      timeIsAbsolute: false,
      yaw: m.yaw,
      pitch: m.pitch,
      personIds: m.personIds,
      personLabels: this.persons,
      teamIds: m.teamIds,
      teamLabels: this.teams,
      sessionIds: null,
      sessionLabels: [],
      attrs: m.attrs.map((a) =>
        a.kind === 'number'
          ? { name: a.name, kind: 'number', data: a.data as Float32Array }
          : { name: a.name, kind: 'category', data: a.data as Uint32Array, categories: this.cats.get(a.name) ?? [] },
      ),
      ...(m.from ? { from: m.from } : {}),
      rejected: 0,
    });
  }

  /** The dataset of every block appended; null when none came. */
  finish(name: string, onPhase?: (key: string, done?: number, total?: number) => void): Dataset | null {
    const b = this.builder;
    this.builder = null;
    if (!b) return null;
    return b.finish(name, (m) => {
      const v = m.values as Record<string, unknown> | undefined;
      const num = (x: unknown) => (typeof x === 'number' ? x : x && typeof x === 'object' && 'int' in x ? Number((x as { int: number }).int) : undefined);
      onPhase?.(m.key, num(v?.done), num(v?.total));
    });
  }
}
