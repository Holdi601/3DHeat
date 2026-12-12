/**
 * One live session's rows, kept as the Watcher keeps them, and written as the table it writes.
 *
 * The Watcher records a session as one JSON line per row (`events.jsonl`) and,
 * when the session ends, writes the lines that have a position as
 * `heat.parquet` (`write_table` in heat3d_watch/session.py). The live view gets
 * the same lines as they are recorded (`protocol.ts`). This keeps them column by
 * column and writes the same table at any moment: the same columns in the same
 * order, the same types (x, y, z and time as doubles, ms as int64, a column whose
 * every value is a number as doubles, any other as text with "" for a missing
 * value), the same reading instructions in the footer. The live view loads that
 * table exactly as a file is loaded, so what is watched live and the recording
 * opened later are one dataset (`live.test.ts` checks it against a table the
 * Watcher wrote).
 *
 * Rows without a position (a kill feed line, a chat line) are not table rows,
 * as in the Watcher's table: they are counted and the latest kept for the feed.
 */

import { parquetWriteBuffer } from 'hyparquet-writer';
import type { LiveRow } from './protocol';

/** The columns every Watcher table has, in this order (`BASE_COLUMNS` in session.py). */
export const BASE_COLUMNS = ['time', 'ms', 'event', 'x', 'y', 'z', 'player', 'team', 'session'] as const;
const FLOATS = new Set(['x', 'y', 'z', 'time']);
/** Rows without a position kept for the feed. */
export const FEED_KEEP = 400;

/**
 * A value as Python's `json.dumps(v, ensure_ascii=False)` writes it, for a non-text value in a text column
 * (`write_table` keeps text as it is and writes anything else as JSON).
 */
export function pyJson(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return Number.isNaN(v) ? 'NaN' : v > 0 ? 'Infinity' : '-Infinity';
    return String(v).replace(/e([+-])(\d)$/, 'e$10$2');
  }
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(pyJson).join(', ')}]`;
  if (typeof v === 'object') return `{${Object.entries(v as Record<string, unknown>).map(([k, x]) => `${JSON.stringify(k)}: ${pyJson(x)}`).join(', ')}}`;
  return JSON.stringify(String(v));
}

const GROW = 1.6;

class Column {
  /** Numbers while every value is a number (or missing: NaN); null once a column holds text. */
  num: Float64Array | null = new Float64Array(1024);
  /** Text ids into `labels`, once the column holds text. */
  ids: Uint32Array | null = null;
  labels: string[] = [];
  private index = new Map<string, number>();
  /** Some value was given (a column of nothing but missing values is text, as the Watcher writes it). */
  any = false;
  n = 0;

  constructor(
    readonly name: string,
    /** x, y, z, time, ms: numbers whatever comes. */
    readonly forced: boolean,
  ) {}

  private textId(s: string): number {
    let id = this.index.get(s);
    if (id === undefined) {
      id = this.labels.length;
      this.labels.push(s);
      this.index.set(s, id);
    }
    return id;
  }

  private ensure(cap: number): void {
    if (this.num && this.num.length < cap) {
      const next = new Float64Array(Math.max(cap, Math.ceil(this.num.length * GROW)));
      next.set(this.num.subarray(0, this.n));
      this.num = next;
    } else if (this.ids && this.ids.length < cap) {
      const next = new Uint32Array(Math.max(cap, Math.ceil(this.ids.length * GROW)));
      next.set(this.ids.subarray(0, this.n));
      this.ids = next;
    }
  }

  /** From numbers to text: what was missing becomes "", a number its JSON. */
  private toText(): void {
    const num = this.num!;
    const ids = new Uint32Array(Math.max(1024, num.length));
    for (let i = 0; i < this.n; i++) ids[i] = this.textId(Number.isNaN(num[i]) ? '' : pyJson(num[i]));
    this.ids = ids;
    this.num = null;
  }

  push(v: unknown): void {
    this.ensure(this.n + 1);
    const missing = v === null || v === undefined;
    if (!missing) this.any = true;
    if (this.forced) {
      const x = missing ? NaN : typeof v === 'number' ? v : Number(v);
      this.num![this.n++] = Number.isFinite(x) ? x : NaN;
      return;
    }
    if (this.num) {
      if (missing) {
        this.num[this.n++] = NaN;
        return;
      }
      if (typeof v === 'number' && Number.isFinite(v)) {
        this.num[this.n++] = v;
        return;
      }
      this.toText();
      this.ensure(this.n + 1);
    }
    this.ids![this.n++] = this.textId(missing ? '' : typeof v === 'string' ? v : pyJson(v));
  }

  /** Missing values for the rows before this column first appeared. */
  pad(rows: number): void {
    this.ensure(rows);
    if (this.num) this.num.fill(NaN, this.n, rows);
    else this.ids!.fill(this.textId(''), this.n, rows);
    this.n = rows;
  }

  /** How the Watcher writes it: 'double', 'int64' or 'text'. */
  get kind(): 'double' | 'int64' | 'text' {
    if (this.name === 'ms') return 'int64';
    if (this.forced) return 'double';
    return this.num && this.any ? 'double' : 'text';
  }

  /** The column as it stands, for a snapshot (`LiveTable.snapshot`). */
  save(): { head: ColumnHead; data: Float64Array | Uint32Array } {
    const head: ColumnHead = { name: this.name, forced: this.forced, any: this.any, text: !this.num };
    if (!this.num) head.labels = this.labels;
    return { head, data: this.num ? this.num.slice(0, this.n) : this.ids!.slice(0, this.n) };
  }

  /** A column back from its snapshot. */
  static load(head: ColumnHead, data: Float64Array | Uint32Array): Column {
    const c = new Column(head.name, head.forced);
    c.any = head.any;
    c.n = data.length;
    if (head.text) {
      c.num = null;
      c.ids = new Uint32Array(Math.max(1024, data.length));
      c.ids.set(data as Uint32Array);
      for (const l of head.labels ?? []) c.textId(l);
    } else {
      c.num = new Float64Array(Math.max(1024, data.length));
      c.num.set(data as Float64Array);
    }
    return c;
  }

  /** The value of row `i`, as the table holds it: a number, null, a bigint (ms) or text. */
  value(i: number): number | bigint | string | null {
    const k = this.kind;
    if (k === 'text') {
      if (this.ids) return this.labels[this.ids[i]];
      return '';
    }
    const v = this.num![i];
    if (Number.isNaN(v)) return null;
    return k === 'int64' ? BigInt(Math.trunc(v)) : v;
  }
}

interface ColumnHead {
  name: string;
  forced: boolean;
  any: boolean;
  text: boolean;
  labels?: string[];
}

interface SnapshotHead {
  v: 1;
  received: number;
  rows: number;
  feedRows: number;
  shape: number;
  lastTime: number | null;
  extra: string[];
  feed: LiveRow[];
  cols: ColumnHead[];
}

/** Rows without a position a snapshot carries for the feed. */
const SNAPSHOT_FEED = 50;

/** A session's table, growing as its rows arrive. */
export class LiveTable {
  private readonly cols = new Map<string, Column>();
  /** Extra columns in the order first seen (`write_table`'s `extra`). */
  private readonly extra: string[] = [];
  /** Table rows (rows with a position). */
  rows = 0;
  /** Every row of the session so far, with a position or not: the next row's number in the stream. */
  received = 0;
  /** Rows without a position, the latest `FEED_KEEP`. */
  readonly feed: LiveRow[] = [];
  /** Rows without a position, all of them. */
  feedRows = 0;
  /** Changes whenever the columns do (a new one, one turning to text): the mapping is worked out again. */
  shape = 0;
  /** The newest time a row gave, seconds. */
  lastTime = -Infinity;

  constructor() {
    for (const name of BASE_COLUMNS) this.cols.set(name, new Column(name, FLOATS.has(name) || name === 'ms'));
  }

  /** Rows `from`.. of the session, in order. Returns how many were new (rows already had are skipped). */
  add(from: number, rows: readonly LiveRow[]): number {
    if (from > this.received) throw new Error(`live rows ${this.received}..${from} missing`);
    let added = 0;
    for (let k = this.received - from; k < rows.length; k++) {
      this.addRow(rows[k]);
      added++;
    }
    return added;
  }

  private addRow(r: LiveRow): void {
    this.received++;
    const t = typeof r.time === 'number' ? r.time : NaN;
    if (Number.isFinite(t) && t > this.lastTime) this.lastTime = t;
    if (!('x' in r)) {
      this.feedRows++;
      this.feed.push(r);
      if (this.feed.length > FEED_KEEP) this.feed.splice(0, this.feed.length - FEED_KEEP);
      return;
    }
    for (const k in r) {
      if (this.cols.has(k)) continue;
      const c = new Column(k, false);
      c.pad(this.rows);
      this.cols.set(k, c);
      this.extra.push(k);
      this.shape++;
    }
    for (const c of this.cols.values()) {
      const wasText = !c.num;
      const wasAny = c.any;
      c.push(r[c.name]);
      if (wasText !== !c.num || wasAny !== c.any) this.shape++;
    }
    this.rows++;
  }

  /**
   * The table as it stands, exactly, for another viewer to go on from (a session's member joining late,
   * `session/liveFeed.ts`): a JSON head, then each column's values (doubles, or text ids), 8-byte aligned.
   */
  snapshot(): ArrayBuffer {
    const saved = this.columns().map((name) => this.cols.get(name)!.save());
    const head: SnapshotHead = {
      v: 1,
      received: this.received,
      rows: this.rows,
      feedRows: this.feedRows,
      shape: this.shape,
      lastTime: Number.isFinite(this.lastTime) ? this.lastTime : null,
      extra: this.extra,
      feed: this.feed.slice(-SNAPSHOT_FEED),
      cols: saved.map((c) => c.head),
    };
    const json = new TextEncoder().encode(JSON.stringify(head));
    const start = 8 + Math.ceil(json.length / 8) * 8;
    let size = start;
    for (const c of saved) size += Math.ceil(c.data.byteLength / 8) * 8;
    const out = new ArrayBuffer(size);
    const dv = new DataView(out);
    dv.setUint32(0, 0x4c483348, true); // "H3HL"
    dv.setUint32(4, json.length, true);
    new Uint8Array(out, 8, json.length).set(json);
    let at = start;
    for (const c of saved) {
      new Uint8Array(out, at, c.data.byteLength).set(new Uint8Array(c.data.buffer, c.data.byteOffset, c.data.byteLength));
      at += Math.ceil(c.data.byteLength / 8) * 8;
    }
    return out;
  }

  /** A table back from `snapshot`; null when the bytes are not one. */
  static restore(buf: ArrayBuffer): LiveTable | null {
    if (buf.byteLength < 8) return null;
    const dv = new DataView(buf);
    if (dv.getUint32(0, true) !== 0x4c483348) return null;
    const len = dv.getUint32(4, true);
    if (8 + len > buf.byteLength) return null;
    let head: SnapshotHead;
    try {
      head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, len))) as SnapshotHead;
    } catch {
      return null;
    }
    if (head?.v !== 1 || !Array.isArray(head.cols) || head.cols.length < BASE_COLUMNS.length) return null;
    const t = new LiveTable();
    let at = 8 + Math.ceil(len / 8) * 8;
    const n = head.rows;
    for (const h of head.cols) {
      const bytes = n * (h.text ? 4 : 8);
      if (at + bytes > buf.byteLength) return null;
      const data = h.text ? new Uint32Array(buf.slice(at, at + bytes)) : new Float64Array(buf.slice(at, at + bytes));
      t.cols.set(h.name, Column.load(h, data));
      at += Math.ceil(bytes / 8) * 8;
    }
    t.extra.push(...head.extra);
    t.rows = n;
    t.received = head.received;
    t.feedRows = head.feedRows;
    t.shape = head.shape;
    t.lastTime = head.lastTime ?? -Infinity;
    t.feed.push(...head.feed);
    return t;
  }

  /** A column as the table holds it (`tableBlock` reads them), or null. */
  column(name: string): { kind: 'double' | 'int64' | 'text'; value: (i: number) => number | bigint | string | null } | null {
    const c = this.cols.get(name);
    return c ? { kind: c.kind, value: (i) => c.value(i) } : null;
  }

  /** The column names in the table's order. */
  columns(): string[] {
    return [...BASE_COLUMNS, ...this.extra];
  }

  /** The footer's reading instructions: the session's, with this table's extra columns (`table_hints`). */
  hints(base: Record<string, unknown>): Record<string, unknown> {
    const columns = { ...((base.columns as Record<string, unknown>) ?? {}), extra: ['event', ...this.extra] };
    return { ...base, columns };
  }

  /** The table as `heat.parquet`, the footer's `heat3d` entry from `hints`. */
  parquet(hints: Record<string, unknown>): ArrayBuffer {
    const n = this.rows;
    const columnData = this.columns().map((name) => {
      const c = this.cols.get(name)!;
      const kind = c.kind;
      if (kind === 'text') {
        const data = new Array<string>(n);
        if (c.ids) for (let i = 0; i < n; i++) data[i] = c.labels[c.ids[i]];
        else data.fill('');
        return { name, data, type: 'STRING' as const };
      }
      if (kind === 'int64') {
        const data = new Array<bigint | null>(n);
        for (let i = 0; i < n; i++) data[i] = c.value(i) as bigint | null;
        return { name, data, type: 'INT64' as const };
      }
      const data = new Array<number | null>(n);
      const num = c.num!;
      for (let i = 0; i < n; i++) data[i] = Number.isNaN(num[i]) ? null : num[i];
      return { name, data, type: 'DOUBLE' as const };
    });
    return parquetWriteBuffer({
      columnData,
      kvMetadata: [{ key: 'heat3d', value: JSON.stringify(this.hints(hints)) }],
      rowGroupSize: 1 << 20,
    });
  }
}
