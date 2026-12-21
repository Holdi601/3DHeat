/**
 * Reads days of aircraft traces: archives as published (whole or in parts),
 * or single trace files, in several workers at once. The archive goes through
 * in pieces; at no time is more than a few hundred megabytes of it in memory.
 */

import { missingParts, tarEntries, tarGroups } from './tar';
import { isTrace, LegSink, readTrace, traceRows, type LegBatch } from './traces';

/** Packed trace files, one after the other. */
export interface TracePack {
  bytes: Uint8Array<ArrayBuffer>;
  /** Where each ends. */
  ends: number[];
  tolerance: number;
}
export interface TraceBatch {
  legs: LegBatch;
  files: number;
  failed: number;
}

/** One pack, in whichever worker has it. */
export async function readPack(p: TracePack): Promise<TraceBatch> {
  const sink = new LegSink(p.tolerance);
  let at = 0;
  let failed = 0;
  for (const end of p.ends) {
    const j = await readTrace(p.bytes.subarray(at, end));
    at = end;
    if (!j) {
      failed++;
      continue;
    }
    const { craft, rows, read } = traceRows(j);
    sink.add(craft, rows, read);
  }
  return { legs: sink.done(), files: p.ends.length, failed };
}

export const batchBuffers = (b: TraceBatch): Transferable[] => [b.legs.lat, b.legs.lon, b.legs.alt, b.legs.time, b.legs.gap, b.legs.starts, b.legs.craft, b.legs.source].map((x) => x.buffer as ArrayBuffer);

/** Who works through the packs. */
export interface TraceCrew {
  size: number;
  run(p: TracePack): Promise<TraceBatch>;
  end(): void;
}

/** Workers of their own; without any (tests, an old browser) the packs are done here, one at a time. */
export function traceCrew(): TraceCrew {
  if (typeof Worker === 'undefined') return { size: 1, run: readPack, end: () => undefined };
  // Two cores are left to the view; more than six readers wait for the disk.
  const size = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 2));
  const free: Worker[] = [];
  const all: Worker[] = [];
  return {
    size,
    run(p) {
      let w = free.pop();
      if (!w) all.push((w = new Worker(new URL('./traceWorker.ts', import.meta.url), { type: 'module' })));
      const mine = w;
      return new Promise((resolve, reject) => {
        mine.onmessage = (ev: MessageEvent<{ batch?: TraceBatch; error?: string }>) => {
          free.push(mine);
          if (ev.data.batch) resolve(ev.data.batch);
          else reject(new Error(ev.data.error));
        };
        mine.onerror = (ev) => reject(new RangeError(ev.message));
        mine.postMessage(p, [p.bytes.buffer]);
      });
    },
    end: () => all.forEach((w) => w.terminate()),
  };
}

export interface TracesRead {
  batches: LegBatch[];
  tolerance: number;
  files: number;
  failed: number;
  /** Archive parts that are missing, by name; and archives that stop before their end. */
  missing: string[];
  cut: string[];
  /** Said by the archive itself, or null. */
  from: 'adsb.lol' | null;
}

const PACK = 6 * 1024 * 1024;

/** Whether these files are aircraft traces: archives, or trace files. */
export const areTraces = (files: Array<{ name: string }>) => files.length > 0 && files.some((f) => isTrace(f.name) || /\.tar(\.[a-z]{2}|\.\d{2,4})?$/i.test(f.name));

/** Reads the archives and trace files among `files`. */
export async function readTraces(files: Array<File | { name: string; blob: Blob }>, progress: (share: number) => void, crew: TraceCrew = traceCrew()): Promise<TracesRead> {
  const blobOf = (f: File | { name: string; blob: Blob }): Blob => ('blob' in f ? f.blob : f);
  const groups = tarGroups(files);
  const single = files.filter((f) => isTrace(f.name));
  const size = groups.reduce((a, g) => a + g.parts.reduce((x, p) => x + blobOf(p).size, 0), 0) + single.reduce((a, f) => a + blobOf(f).size, 0);
  // A whole day has a hundred million positions: kept to within 150 metres it fits. A few aircraft are kept nearly as they are.
  const tolerance = size > 150e6 ? 150 : size > 10e6 ? 40 : 5;
  const out: TracesRead = { batches: [], tolerance, files: 0, failed: 0, missing: [], cut: [], from: null };
  const running = new Set<Promise<void>>();
  let error: unknown = null;
  let held: Uint8Array[] = [];
  let bytes = 0;
  const send = async () => {
    if (!held.length) return;
    const p: TracePack = { bytes: new Uint8Array(bytes), ends: [], tolerance };
    let at = 0;
    for (const b of held) {
      p.bytes.set(b, at);
      p.ends.push((at += b.length));
    }
    held = [];
    bytes = 0;
    while (running.size >= crew.size) await Promise.race(running);
    if (error) throw error;
    const job: Promise<void> = crew
      .run(p)
      .then((b) => {
        if (b.legs.lat.length) out.batches.push(b.legs);
        out.files += b.files;
        out.failed += b.failed;
      })
      .catch((e: unknown) => void (error ??= e))
      .finally(() => running.delete(job));
    running.add(job);
  };
  const take = async (data: Uint8Array) => {
    held.push(data.slice());
    bytes += data.length;
    if (bytes >= PACK) await send();
  };
  try {
    let before = 0;
    for (const g of groups) {
      out.missing.push(...missingParts(g.parts).map((e) => `${g.name}.${e}`));
      if (out.missing.length) continue;
      const parts = g.parts.map(blobOf);
      const it = tarEntries(parts, (n) => progress((before + n) / size));
      let r = await it.next();
      for (; !r.done; r = await it.next()) {
        const { name, data } = r.value;
        if (isTrace(name)) await take(data);
        else if (/readme/i.test(name) && /adsb\.lol/i.test(new TextDecoder().decode(data.subarray(0, 65_536)))) out.from = 'adsb.lol';
      }
      if (!r.value.whole) out.cut.push(g.name);
      before += parts.reduce((a, p) => a + p.size, 0);
    }
    for (const f of single) {
      await take(new Uint8Array(await blobOf(f).arrayBuffer()));
      before += blobOf(f).size;
      progress(before / size);
    }
    await send();
    await Promise.all(running);
    if (error) throw error;
  } finally {
    crew.end();
  }
  return out;
}
