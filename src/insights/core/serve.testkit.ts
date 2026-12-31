/**
 * The app core's counts in tests, without the app: a dataset's columns written to files and read back by a small
 * program over the same Rust (native/crates/search/examples/serve.rs). Only where `HEAT3D_SEARCH_SERVE` names it:
 *
 *   cargo build --release -p heat3d-search --example serve
 */

import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { copyRows } from '../../data/packed';
import type { Dataset } from '../../state/types';
import type { Bag, BagEntry } from './bag';
import type { CoreSearch } from './few';

export const SERVE = process.env.HEAT3D_SEARCH_SERVE ?? '';
/** Rows written at once. */
const STEP = 1 << 20;

/** `ds` as if the core had built it. */
export const asNative = (ds: Dataset): Dataset => ({ ...ds, native: { handle: 1, rows: ds.count, pageStep: 1, chunks: [], shared: false, onDemand: [] } as unknown as Dataset['native'] });

/** A dataset's columns in a folder, and how to be rid of it. */
export function written(ds: Dataset, under = tmpdir()): { dir: string; done: () => void } {
  mkdirSync(under, { recursive: true });
  const dir = mkdtempSync(join(under, 'heat3d-search-'));
  const columns: [string, string, string][] = [];
  const put = (name: string, type: string, part: (lo: number, hi: number) => ArrayBufferView) => {
    const file = `${columns.length}.bin`;
    const f = openSync(join(dir, file), 'w');
    for (let lo = 0; lo < ds.count; lo += STEP) {
      const v = part(lo, Math.min(ds.count, lo + STEP));
      writeSync(f, new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    }
    closeSync(f);
    columns.push([name, type, file]);
  };
  const role = (name: string, a: Float32Array | Uint32Array | Uint16Array | null) => a && put(name, a instanceof Float32Array ? 'f32' : a instanceof Uint16Array ? 'u16' : 'u32', (lo, hi) => a.subarray(lo, hi));
  role('@px', ds.px);
  role('@py', ds.py);
  role('@pz', ds.pz);
  role('@time', ds.time);
  role('@lifetime', ds.lifetime);
  role('@yaw', ds.yaw);
  role('@person', ds.personId);
  role('@team', ds.teamId);
  role('@session', ds.sessionId);
  for (const a of ds.attrs) put(a.name, a.categories ? 'u32' : 'f32', (lo, hi) => copyRows(a, lo, hi));
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ rows: ds.count, columns }));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

export interface Served extends CoreSearch {
  /** Seconds each question took, and the most memory the program held (MB). */
  took: [cmd: string, seconds: number][];
  peak: number;
  /** Rows kept, and those added around the fights. */
  few: number[];
}

/** The program over such a folder. */
export function serve(at: { dir: string }): Served {
  const child = spawn(SERVE, [at.dir], { stdio: ['pipe', 'pipe', 'inherit'] });
  let next = 1;
  const open = new Map<number, { ok: (b: Bag) => void; no: (e: Error) => void; onProgress?: (f: number) => void; out: string }>();
  const end = (e: Error) => {
    for (const q of open.values()) q.no(e);
    open.clear();
  };
  child.on('exit', () => end(new DOMException('aborted', 'AbortError')));
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line) as { id: number; done?: number; of?: number; error?: string; head?: BagEntry[]; peak?: number };
    const q = open.get(m.id);
    if (!q) return;
    if (m.done !== undefined) return q.onProgress?.(m.done / m.of!);
    open.delete(m.id);
    if (m.error) return q.no(new Error(m.error));
    const b = readFileSync(q.out);
    rmSync(q.out);
    me.peak = m.peak!;
    q.ok({ head: m.head!, bytes: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer });
  });
  const ask = (cmd: string, more: object, onProgress?: (f: number) => void) => {
    const id = next++;
    const out = join(at.dir, `answer${id}`);
    const t0 = performance.now();
    return new Promise<Bag>((ok, no) => {
      open.set(id, { ok, no, onProgress, out });
      child.stdin.write(`${JSON.stringify({ id, cmd, out, ...more })}\n`);
    }).then((b) => {
      me.took.push([cmd, (performance.now() - t0) / 1000]);
      if (cmd === 'keep' || cmd === 'duels') me.few.push(b.head.find((h) => h[0] === 'rows')![3]);
      return b;
    });
  };
  const me: Served = {
    took: [],
    peak: 0,
    few: [],
    keep: (plan, onProgress) => ask('keep', { plan }, onProgress),
    gather: (names, added) => ask('gather', { names, added }),
    count: (plan, onProgress) => ask('count', { plan }, onProgress),
    duels: (plan) => ask('duels', { plan }),
    close: () => void child.kill(),
  };
  return me;
}
