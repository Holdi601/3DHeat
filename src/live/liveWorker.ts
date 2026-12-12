/**
 * The live sessions' tables and their datasets, off the page's thread.
 *
 * Rows arrive as the stream's text (`rows` events) and are parsed and kept
 * here (`LiveTable`); a build writes the table as the Watcher would and reads it
 * with the same reader a picked file goes through (`ingestFiles`), so a live
 * dataset is the dataset the recording will load as. The finished dataset goes
 * to the page by transfer.
 */

/// <reference lib="webworker" />

import type { ColumnMapping, Dataset } from '../state/types';
import { buildDataset } from './build';
import { parseRows, type LiveRow } from './protocol';
import { AheadRows } from './ahead';
import { pack, squeeze, unpack, unsqueeze, type Packet, type RowsText } from './pack';
import { LiveTable } from './table';

export type LiveWorkerRequest =
  | { kind: 'rows'; text: string }
  | { kind: 'rowsOf'; sid: string; from: number; rows: LiveRow[] }
  | { kind: 'build'; id: number; sid: string; hints: Record<string, unknown>; mapping: ColumnMapping; columns: string[]; name: string }
  | { kind: 'parquet'; id: number; sid: string; hints: Record<string, unknown> }
  | { kind: 'drop'; sid: string }
  | { kind: 'snapshot'; id: number; sid: string; relay?: boolean }
  | { kind: 'restore'; id: number; sid: string; bytes: ArrayBuffer }
  | { kind: 'relay'; sid: string | null; from: number }
  | { kind: 'pack'; id: number; max: number }
  | { kind: 'unpack'; z: string };

export interface LiveCounts {
  sid: string;
  received: number;
  rows: number;
  feedRows: number;
  lastTime: number;
  shape: number;
  /** Rows without a position that came with this batch (the feed), the latest few. */
  feed: LiveRow[];
}

export type LiveWorkerResponse =
  | { kind: 'counts'; counts: LiveCounts }
  | { kind: 'gap'; sid: string; expected: number; got: number }
  | { kind: 'bad'; count: number }
  | { kind: 'dataset'; id: number; dataset: Dataset | null; rows: number; received: number; ms: number; error?: string }
  | { kind: 'parquet'; id: number; bytes: ArrayBuffer; rows: number; received: number }
  | { kind: 'snapshot'; id: number; bytes: ArrayBuffer; received: number }
  | { kind: 'restored'; id: number; ok: boolean; received: number }
  | { kind: 'packed'; id: number; packets: Packet[] };

const tables = new Map<string, LiveTable>();
/** The session passed on to a session's members (`session/liveFeed.ts`), its rows from `from`, and those to pack. */
const relay: { sid: string | null; from: number; queue: RowsText[] } = { sid: null, from: 0, queue: [] };
let bad = 0;
const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (r: LiveWorkerResponse, transfer?: Transferable[]) => (transfer ? ctx.postMessage(r, transfer) : ctx.postMessage(r));

/** Rows that came ahead of a gap, by session (`ahead.ts`). */
const ahead = new Map<string, AheadRows>();

function drainAhead(sid: string, t: LiveTable): void {
  const a = ahead.get(sid);
  if (!a) return;
  a.drain(t);
  if (!a.rows) ahead.delete(sid);
}

function take(sid: string, from: number, rows: LiveRow[]): void {
  let t = tables.get(sid);
  if (!t) {
    t = new LiveTable();
    tables.set(sid, t);
  }
  if (from > t.received) {
    let a = ahead.get(sid);
    if (!a) ahead.set(sid, (a = new AheadRows()));
    a.keep(from, rows);
    // The hole: from the rows had up to the first kept ahead.
    post({ kind: 'gap', sid, expected: t.received, got: a.first });
    return;
  }
  if (from + rows.length <= t.received) return;
  const feedBefore = t.feedRows;
  t.add(from, rows);
  drainAhead(sid, t);
  counts(sid, t, t.feedRows - feedBefore);
}

function counts(sid: string, t: LiveTable, fresh: number): void {
  post({
    kind: 'counts',
    counts: {
      sid,
      received: t.received,
      rows: t.rows,
      feedRows: t.feedRows,
      lastTime: t.lastTime,
      shape: t.shape,
      feed: fresh > 0 ? t.feed.slice(-Math.min(fresh, 20)) : [],
    },
  });
}

/** Every distinct buffer of a dataset, for the transfer list. */
function buffers(d: Dataset): Transferable[] {
  const seen = new Set<ArrayBufferLike>();
  const add = (v: ArrayBufferView | null | undefined) => v && seen.add(v.buffer);
  for (const v of [d.px, d.py, d.pz, d.time, d.yaw, d.pitch, d.personId, d.teamId, d.personTeam, d.personSlot, d.teamSizes, d.lifetime, d.sessionId, d.sessionRows, d.sessionStart, d.sessionEnd, d.personShared])
    add(v as ArrayBufferView | null);
  for (const a of d.attrs) add(a.data);
  return [...seen] as Transferable[];
}

ctx.onmessage = async (ev: MessageEvent<LiveWorkerRequest>) => {
  const req = ev.data;
  switch (req.kind) {
    case 'rows': {
      const r = parseRows(req.text);
      if (!r) {
        post({ kind: 'bad', count: ++bad });
        return;
      }
      take(r.id, r.from, r.rows);
      const to = r.from + r.rows.length;
      if (r.id === relay.sid && to > relay.from) {
        relay.queue.push({ text: req.text, from: r.from, to });
        // Not packed for long (the host's page in the background): the oldest go, the members ask for them again.
        if (relay.queue.length > 4000) relay.queue.splice(0, relay.queue.length - 4000);
      }
      return;
    }
    case 'rowsOf':
      take(req.sid, req.from, req.rows);
      return;
    case 'build': {
      const t = tables.get(req.sid);
      const began = performance.now();
      if (!t || t.rows === 0) {
        post({ kind: 'dataset', id: req.id, dataset: null, rows: 0, received: t?.received ?? 0, ms: 0 });
        return;
      }
      try {
        const rows = t.rows;
        const { dataset } = await buildDataset(t, req.hints, req.mapping, req.columns, req.name);
        post({ kind: 'dataset', id: req.id, dataset, rows, received: t.received, ms: performance.now() - began }, buffers(dataset));
      } catch (e) {
        post({ kind: 'dataset', id: req.id, dataset: null, rows: t.rows, received: t.received, ms: performance.now() - began, error: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    case 'parquet': {
      const t = tables.get(req.sid);
      const bytes = t ? t.parquet(req.hints) : new ArrayBuffer(0);
      post({ kind: 'parquet', id: req.id, bytes, rows: t?.rows ?? 0, received: t?.received ?? 0 }, [bytes]);
      return;
    }
    case 'drop':
      tables.delete(req.sid);
      ahead.delete(req.sid);
      return;
    case 'snapshot': {
      const t = tables.get(req.sid);
      const raw = t ? t.snapshot() : null;
      const received = t?.received ?? 0;
      // Passed on from the snapshot's last row: nothing between the two is missed (rows go on coming meanwhile).
      if (req.relay) {
        relay.sid = req.sid;
        relay.from = received;
        relay.queue = relay.queue.filter((q) => q.to > received);
      }
      const bytes = raw ? await squeeze(raw) : new ArrayBuffer(0);
      post({ kind: 'snapshot', id: req.id, bytes, received }, [bytes]);
      return;
    }
    case 'restore': {
      // Taken only when it is ahead of what is here (rows that came meanwhile go on from it, or are asked again).
      const had = tables.get(req.sid);
      const t = LiveTable.restore(await unsqueeze(req.bytes).catch(() => new ArrayBuffer(0)));
      const ok = !!t && t.received > (had?.received ?? -1);
      if (ok) {
        tables.set(req.sid, t);
        drainAhead(req.sid, t);
        counts(req.sid, t, Math.min(t.feed.length, 20));
      }
      post({ kind: 'restored', id: req.id, ok, received: tables.get(req.sid)?.received ?? 0 });
      return;
    }
    case 'relay':
      relay.sid = req.sid;
      relay.from = req.from;
      relay.queue = [];
      return;
    case 'pack': {
      const texts = relay.queue.filter((t) => t.to > relay.from);
      relay.queue = [];
      const packets = texts.length ? await pack(texts, req.max) : [];
      if (packets.length) relay.from = Math.max(relay.from, ...packets.map((p) => p.to));
      post({ kind: 'packed', id: req.id, packets });
      return;
    }
    case 'unpack': {
      const texts = await unpack(req.z).catch(() => null);
      if (!texts) {
        post({ kind: 'bad', count: ++bad });
        return;
      }
      for (const text of texts) {
        const r = parseRows(text);
        if (r) take(r.id, r.from, r.rows);
        else post({ kind: 'bad', count: ++bad });
      }
      return;
    }
  }
};
