/**
 * Live rows made small for the line to a session's members (`session/liveFeed.ts`), and a table's snapshot.
 *
 * The Watcher's `rows` events (`protocol.ts`) are packed as they came, one per line, deflated and written as
 * base64, so a member feeds them to its own table exactly as the host did; a packet never exceeds `max`
 * characters (the session's view messages are bounded): events are grouped while they fit, and one event too big
 * alone is cut into smaller ones of the same rows. Rows of a match's positions shrink about tenfold.
 */

import { parseRows } from './protocol';

async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<ArrayBuffer> {
  return new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream)).arrayBuffer();
}

/** Bytes gzipped (a snapshot). */
export function squeeze(buf: ArrayBuffer): Promise<ArrayBuffer> {
  return through(new Uint8Array(buf), new CompressionStream('gzip'));
}

export function unsqueeze(buf: ArrayBuffer): Promise<ArrayBuffer> {
  return through(new Uint8Array(buf), new DecompressionStream('gzip'));
}

function toBase64(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  return b;
}

async function deflate(texts: string[]): Promise<string> {
  return toBase64(await through(new TextEncoder().encode(texts.join('\n')), new CompressionStream('deflate-raw')));
}

/** A rows event and the rows it carries: `from` up to, not including, `to`. */
export interface RowsText {
  text: string;
  from: number;
  to: number;
}

/** A packet: rows events deflated, base64, and the rows they carry. */
export interface Packet {
  z: string;
  from: number;
  to: number;
}

/** One rows event cut in two, by its rows; null when it has one row or is not a rows event. */
function halve(t: RowsText): [RowsText, RowsText] | null {
  const r = parseRows(t.text);
  if (!r || r.rows.length < 2) return null;
  const mid = r.rows.length >> 1;
  return [
    { text: JSON.stringify({ id: r.id, from: r.from, rows: r.rows.slice(0, mid) }), from: r.from, to: r.from + mid },
    { text: JSON.stringify({ id: r.id, from: r.from + mid, rows: r.rows.slice(mid) }), from: r.from + mid, to: t.to },
  ];
}

/** Events packed per packet at most (each try deflates the packet so far again). */
const GROUP_MAX = 48;

/** Rows events packed, each packet at most `max` characters of base64 (a one-row event too big alone is dropped). */
export async function pack(texts: RowsText[], max: number): Promise<Packet[]> {
  const out: Packet[] = [];
  const todo = [...texts];
  let group: RowsText[] = [];
  let packed = '';
  const close = () => {
    out.push({ z: packed, from: Math.min(...group.map((g) => g.from)), to: Math.max(...group.map((g) => g.to)) });
    group = [];
    packed = '';
  };
  while (todo.length) {
    const next = todo.shift()!;
    const tried = await deflate([...group, next].map((g) => g.text));
    if (tried.length <= max) {
      group.push(next);
      packed = tried;
      if (group.length >= GROUP_MAX) close();
      continue;
    }
    if (group.length) {
      // Full: what fits goes; this event starts the next packet.
      close();
      todo.unshift(next);
      continue;
    }
    const parts = halve(next);
    if (parts) todo.unshift(...parts);
  }
  if (group.length) close();
  return out;
}

/** A packet's rows events. */
export async function unpack(z: string): Promise<string[]> {
  const text = new TextDecoder().decode(await through(fromBase64(z), new DecompressionStream('deflate-raw')));
  return text ? text.split('\n') : [];
}
