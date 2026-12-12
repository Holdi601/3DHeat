/**
 * Datasets of files the page parses, built by the core (FB12-D1, `docs/native-app.md`).
 *
 * In the app a load the core cannot read whole - CSV, Tacview, OCAP, the geo
 * formats, ISO-8601 times, files made in the page, a mix of formats - is still
 * parsed by the page's worker, one block a file, as in a browser (`ingestFiles`).
 * The blocks are not merged in the page: each goes to a build in the core
 * (`BeginBuild`, `AppendBlock`), which merges them as `DatasetBuilder` does and
 * finishes the dataset as it finishes a Parquet load (`FinishBuild`). The page
 * holds only the blocks in flight, and the rows are the machine's, not the tab's.
 * A CSV file the core can open it scans and turns into its block itself
 * (`ScanCsvBlock`): its rows never pass through the page.
 *
 * Worker-side here (the sink and the CSV scan); the finish is on the page's
 * main thread, where shared memory arrives (`build.ts` `finishBlockBuild`).
 */

import type { SourceBlock } from '../builder';
import type { CsvScanPlan } from '../ingest';
import type { ColumnMapping, GeoReference } from '../../state/types';
import type { Msg } from '../msg';
import { call, type BodyInit, type CoreEndpoint } from './core';
import type { NativeFileRef } from './files';
import { clauseOf } from './readers';
import { datasetMappingOf } from './mapping';

/** The most bytes one request's payload carries: the app's server takes 64 MiB a request. */
export const PART_BYTES = 32 << 20;

/** The most bytes of blocks waiting to be sent before the next file's parse waits for them. */
export const QUEUE_BYTES = 256 << 20;

type Typed = Float32Array | Float64Array | Uint32Array;
interface Buf {
  offset: bigint;
  length: bigint;
}

/** A request's payload, each buffer at an 8-byte boundary. */
class Payload {
  private parts: Array<{ at: number; v: Typed }> = [];
  size = 0;

  add(v: Typed): Buf {
    const at = Math.ceil(this.size / 8) * 8;
    this.parts.push({ at, v });
    this.size = at + v.byteLength;
    return { offset: BigInt(at), length: BigInt(v.byteLength) };
  }

  bytes(): Uint8Array {
    const out = new Uint8Array(this.size);
    for (const { at, v } of this.parts) out.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), at);
    return out;
  }
}

/** Bytes a row of `b` takes in an `AppendBlock`. */
function rowBytes(b: SourceBlock): number {
  let n = 12;
  if (b.time) n += 8;
  if (b.yaw) n += 4;
  if (b.pitch) n += 4;
  if (b.personIds) n += 4;
  if (b.teamIds) n += 4;
  if (b.sessionIds) n += 4;
  return n + 4 * b.attrs.length;
}

/**
 * `AppendBlock` requests for a block: rows `[from, to)` a part, the labels with
 * the first, each payload within `PART_BYTES`.
 */
export function blockRequests(token: string, b: SourceBlock, sourceName?: string, partBytes = PART_BYTES): Array<{ body: BodyInit; payload: Uint8Array }> {
  const rows = b.rows;
  const per = Math.max(1, Math.floor(partBytes / rowBytes(b)));
  const out: Array<{ body: BodyInit; payload: Uint8Array }> = [];
  for (let from = 0; from === 0 || from < rows; from += per) {
    const to = Math.min(rows, from + per);
    const first = from === 0;
    const p = new Payload();
    const part = <T extends Typed>(v: T | null) => (v ? p.add(v.subarray(from, to) as T) : undefined);
    const ids = (v: Uint32Array | null, labels: string[]) => (v ? { ids: part(v), labels: first ? labels : [] } : undefined);
    const body: BodyInit = {
      case: 'appendBlock',
      value: {
        token,
        rows: BigInt(to - from),
        rejected: BigInt(first ? b.rejected : 0),
        timeAbsolute: b.timeIsAbsolute,
        x: part(b.px),
        y: part(b.py),
        z: part(b.pz),
        time: part(b.time),
        yaw: part(b.yaw),
        pitch: part(b.pitch),
        person: ids(b.personIds, b.personLabels),
        team: ids(b.teamIds, b.teamLabels),
        session: ids(b.sessionIds, b.sessionLabels),
        attrs: b.attrs.map((a) =>
          a.kind === 'number'
            ? { name: a.name, numeric: true, values: part(a.data) }
            : { name: a.name, numeric: false, values: part(a.data), categories: first ? a.categories : [] },
        ),
        ...(sourceName !== undefined ? { sourceName } : {}),
        more: to < rows,
      },
    };
    out.push({ body, payload: p.bytes() });
    if (rows === 0) break;
  }
  return out;
}

/** What the page made of a load's files while the core merged them: what `ingestFiles` says of a load. */
export interface StreamedLoad {
  token: string;
  /** Rows the core holds. */
  rows: number;
  /** Files that gave a block. */
  sources: number;
  failures: Array<{ file: string; reason: string; why: Msg | string }>;
  filtered: { files: number; rows: number; kept: number; groups: number; groupsSkipped: number };
  /** As `DatasetBuilder` merges them: undefined before a block, null when blocks differ. */
  geo: GeoReference | null | undefined;
  timeLabel: string | null | undefined;
}

/**
 * Where a load's blocks go, in load order: one request a block part, one after
 * another. The page keeps a block only until it is sent; a parse waits
 * (`room`) while more than `QUEUE_BYTES` of them wait to go.
 */
export class CoreBlockSink {
  private chain: Promise<void> = Promise.resolve();
  private waiting = 0;
  private failed: unknown = null;
  private sent = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    readonly core: CoreEndpoint,
    readonly token: string,
    private readonly limit = QUEUE_BYTES,
  ) {}

  /** Starts the build in the core. */
  async begin(expectedRows: number): Promise<void> {
    await call(this.core, { case: 'beginBuild', value: { token: this.token, expectedRows: BigInt(Math.max(0, Math.floor(expectedRows))) } }, 'buildBegun');
  }

  /** The next block, sent once those before it are. */
  append(block: SourceBlock, sourceName?: string): void {
    const bytes = block.coreBlock !== undefined ? 0 : block.rows * rowBytes(block);
    this.waiting += bytes;
    this.chain = this.chain.then(async () => {
      try {
        if (this.failed) return;
        if (block.coreBlock !== undefined) {
          // Read by the core already (`ScanCsvBlock`): committed in its place.
          const r = await call(this.core, { case: 'appendBlock', value: { token: this.token, pending: block.coreBlock, ...(sourceName !== undefined ? { sourceName } : {}) } }, 'blockAppended');
          this.sent = Number(r.body.rows);
          return;
        }
        for (const q of blockRequests(this.token, block, sourceName)) {
          const r = await call(this.core, q.body, 'blockAppended', q.payload);
          this.sent = Number(r.body.rows);
        }
      } catch (e) {
        this.failed ??= e;
      } finally {
        this.waiting -= bytes;
        while (this.waiting <= this.limit && this.waiters.length) this.waiters.shift()!();
      }
    });
  }

  /** Resolves once no more than the limit waits to be sent; throws once a send failed. */
  async room(): Promise<void> {
    if (this.failed) throw this.failed;
    if (this.waiting > this.limit) await new Promise<void>((resolve) => this.waiters.push(resolve));
    if (this.failed) throw this.failed;
  }

  /** Every block sent: the rows the core holds. */
  async flush(): Promise<number> {
    await this.chain;
    if (this.failed) throw this.failed;
    return this.sent;
  }

  /** Gives the build up (a failed load). */
  drop(): Promise<void> {
    return dropBuild(this.core, this.token);
  }
}

export function dropBuild(core: CoreEndpoint, token: string): Promise<void> {
  return call(core, { case: 'dropBuild', value: { token } }, 'closed').then(
    () => {},
    () => {},
  );
}

/** Which slot of a CSV scan feeds which role (`ingestCsv`'s slots); -1 for none. */
export interface CsvRoles {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  time: number;
  isoTime: boolean;
  person: number;
  team: number;
  session: number;
  extra: Array<{ name: string; numeric: boolean; slot: number }>;
}

/** A CSV file scanned into its block in the core: the counts, and with ISO-8601 times its labels to read. */
export interface CoreCsvBlock {
  index: number;
  rows: number;
  rejected: number;
  filtered: NonNullable<SourceBlock['filtered']> | null;
  timeLabels: string[] | null;
  /** The labels' seconds (`Date.parse` / 1000, NaN where none), sent in parts. */
  readTimes(seconds: Float64Array): Promise<void>;
}

export type CoreCsvFn = (plan: CsvScanPlan, roles: CsvRoles, mapping: ColumnMapping) => Promise<CoreCsvBlock>;

/** `ingestCsv`'s scan into the core's build `token`, as file `index` of the load. */
export function coreCsvBlock(core: CoreEndpoint, ref: NativeFileRef, token: string, index: number): CoreCsvFn {
  return async (plan, roles, mapping) => {
    const r = await call(
      core,
      {
        case: 'scanCsvBlock',
        value: {
          token,
          index,
          scan: {
            file: { source: { case: 'token', value: ref.token }, member: ref.member },
            delimiter: plan.delimiter,
            numberColumns: plan.numberColumns,
            wideSlot: plan.wideSlot,
            textColumns: plan.textColumns,
            axisSlots: plan.axisSlots,
            numberTests: plan.numberTests.map((t) => ({ slot: t.slot, clause: clauseOf(t.clause) })),
            textTests: plan.textTests.map((t) => ({ slot: t.slot, clause: clauseOf(t.clause) })),
            stride: plan.stride,
          },
          plan: { ...roles, mapping: datasetMappingOf(mapping) },
        },
      },
      'csvBlockScanned',
    );
    const f = r.body.filtered;
    return {
      index,
      rows: Number(r.body.rows),
      rejected: Number(r.body.rejected),
      filtered: f ? { rows: Number(f.rows), kept: Number(f.kept), rowsSkipped: Number(f.rowsSkipped), groups: Number(f.groups), groupsSkipped: Number(f.groupsSkipped) } : null,
      timeLabels: roles.isoTime && roles.time >= 0 ? r.body.timeLabels : null,
      async readTimes(seconds) {
        const per = PART_BYTES / 8;
        for (let at = 0; at === 0 || at < seconds.length; at += per) {
          const p = new Payload();
          const isoSeconds = p.add(seconds.subarray(at, at + per));
          await call(core, { case: 'scanCsvBlock', value: { token, index, isoSeconds, isoOffset: BigInt(at) } }, 'csvBlockScanned', p.bytes());
          if (seconds.length === 0) break;
        }
      },
    };
  };
}
