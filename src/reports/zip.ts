/**
 * The ZIP of a report, as a `Blob`: small files deflated, large ones (a match file) stored and only read once for
 * their checksum, never held in memory. The developer's side takes plain names and a few kinds of files only
 * (`checkName`), so nothing else is ever put in.
 */

import { crc32, dosTime } from '../data/zipWrite';

export interface Item {
  path: string;
  data: Blob;
}

/** Files up to this size are deflated in memory. */
const DEFLATE_MAX = 32 << 20;
export const MAX_ZIP = 2 * 1024 ** 3;

export function checkName(path: string): boolean {
  return /^[A-Za-z0-9 ._()/-]{1,150}$/.test(path) && !/(^|\/)\.{1,2}(\/|$)|^\/|\/$/.test(path) && /\.(txt|log|json|jsonl|md|tsv|csv|jpg|png|dmp|bin)$/.test(path);
}

async function deflated(b: Blob): Promise<Blob | null> {
  if (typeof CompressionStream !== 'function') return null;
  const out = await new Response(b.stream().pipeThrough(new CompressionStream('deflate-raw'))).blob();
  return out.size < b.size ? out : null;
}

/** `said`: how many bytes of all are done, now and then. */
export async function packZip(items: Item[], when = new Date(), said: (done: number, all: number) => void = () => {}, signal?: AbortSignal): Promise<Blob> {
  const all = items.reduce((n, i) => n + i.data.size, 0);
  const body: BlobPart[] = [];
  const central: BlobPart[] = [];
  const { time, date } = dosTime(when);
  let offset = 0;
  let centralSize = 0;
  let done = 0;
  for (const item of items) {
    if (!checkName(item.path)) throw new Error('a file name the report cannot hold');
    let crc = 0;
    const reader = item.data.stream().getReader();
    for (;;) {
      signal?.throwIfAborted();
      const { done: end, value } = await reader.read();
      if (end) break;
      crc = crc32(value, crc);
      said((done += value.length), all);
    }
    const packed = item.data.size && item.data.size <= DEFLATE_MAX ? await deflated(item.data) : null;
    const data = packed ?? item.data;
    const name = new TextEncoder().encode(item.path);
    const fields = (v: DataView, at: number) => {
      v.setUint16(at, 20, true);
      v.setUint16(at + 2, 0x0800, true);
      v.setUint16(at + 4, packed ? 8 : 0, true);
      v.setUint16(at + 6, time, true);
      v.setUint16(at + 8, date, true);
      v.setUint32(at + 10, crc, true);
      v.setUint32(at + 14, data.size, true);
      v.setUint32(at + 18, item.data.size, true);
      v.setUint16(at + 22, name.length, true);
    };
    const l = new DataView(new ArrayBuffer(30));
    l.setUint32(0, 0x04034b50, true);
    fields(l, 4);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    fields(c, 6);
    c.setUint32(42, offset, true);
    body.push(l.buffer as ArrayBuffer, name, data);
    central.push(c.buffer as ArrayBuffer, name);
    offset += 30 + name.length + data.size;
    centralSize += 46 + name.length;
    if (offset + centralSize > MAX_ZIP) throw new RangeError('too large');
  }
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, items.length, true);
  e.setUint16(10, items.length, true);
  e.setUint32(12, centralSize, true);
  e.setUint32(16, offset, true);
  return new Blob([...body, ...central, e.buffer as ArrayBuffer], { type: 'application/zip' });
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (b: BufferSource) => hex(await crypto.subtle.digest('SHA-256', b));

/** The checksum of each part and of all of them (of the parts' checksums, one after the other). */
export async function sums(zip: Blob, part: number, said: (done: number, all: number) => void = () => {}): Promise<{ sha256: string[]; total: string }> {
  const sha256: string[] = [];
  for (let at = 0; at < zip.size; at += part) {
    sha256.push(await sha(await zip.slice(at, at + part).arrayBuffer()));
    said(Math.min(zip.size, at + part), zip.size);
  }
  return { sha256, total: await sha(new TextEncoder().encode(sha256.join(''))) };
}
