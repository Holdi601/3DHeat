/**
 * Loaded laps in one file, as a session's host shares them (`session/lapShare.ts`, in parts of some laps each): every lap with the channels it has
 * in memory, whatever game and file it came from, so a member's laps are the host's number for number - ids too, by
 * which the session's view names the reference, the focus and the hidden laps.
 *
 * A gzip member of `H3DLAPS1`, a little-endian uint32 header length, the header as UTF-8 JSON
 * (`{version: 1, frame: "right-handed", laps: [{id, game, track, car, seconds, number, place, complete, count, meta, source, coach, channels: [name, ...]}]}`),
 * then each lap's channels in that order: `count` float32 each, their bytes sorted by place (all first bytes, all
 * second bytes, ...), which gzip packs far better than the numbers as they are.
 */

import { FRAME_MARK, needsTurn } from '../data/frames';
import { turnLap } from './adapters';
import { sharedCoach } from './coach';
import type { CarInfo, LapMeta, LapTrace } from './lap';

const MAGIC = 'H3DLAPS1';
/** What a file may hold at most: it comes from another person's machine. */
const MAX_LAPS = 5000;
const MAX_SAMPLES = 5_000_000;
const MAX_CHANNELS = 200;
const MAX_BYTES = 2 ** 29;

/**
 * A channel's name as its logger wrote it: Assetto Corsa's have spaces ("Best Lap Time"), and a stricter rule here kept
 * every such lap from the members (seen 2026-12-31). Not a name every object has already (`__proto__`, `constructor`).
 */
const isChannel = (n: unknown): n is string => typeof n === 'string' && /^\S[^\p{C}]{0,120}$/u.test(n) && !(n in Object.prototype);

export class UnreadableLaps extends Error {}

/** Lets the page draw between laps, once the work since the last break is felt (a lap is a few milliseconds). */
function breaks(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < 6) return;
    await new Promise((r) => setTimeout(r, 0));
    since = performance.now();
  };
}

async function through(data: Uint8Array, stream: GenericTransformStream, most = Infinity): Promise<Uint8Array> {
  const reader = (new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream) as ReadableStream<Uint8Array>).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > most) {
      void reader.cancel().catch(() => {});
      throw new UnreadableLaps('too large');
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The laps as one file's bytes. */
export async function encodeLaps(laps: readonly LapTrace[]): Promise<Uint8Array> {
  const header = {
    version: 1,
    frame: FRAME_MARK,
    laps: laps.map((l) => ({ id: l.id, game: l.game, track: l.track, car: l.car, seconds: l.seconds, number: l.number, place: l.place, complete: l.complete, count: l.count, meta: l.meta, source: l.source, coach: l.coach, channels: Object.keys(l.channels).filter((n) => l.channels[n].length === l.count) })),
  };
  const head = new TextEncoder().encode(JSON.stringify(header));
  const size = header.laps.reduce((n, l) => n + l.count * l.channels.length * 4, 0);
  const out = new Uint8Array(12 + head.length + size);
  out.set(new TextEncoder().encode(MAGIC));
  new DataView(out.buffer).setUint32(8, head.length, true);
  out.set(head, 12);
  let at = 12 + head.length;
  const rest = breaks();
  for (const [k, l] of header.laps.entries()) {
    for (const name of l.channels) {
      await rest();
      const c = laps[k].channels[name];
      const b = new Uint8Array(c.buffer, c.byteOffset, c.length * 4);
      for (let p = 0; p < 4; p++) for (let i = 0; i < l.count; i++) out[at++] = b[i * 4 + p];
    }
  }
  return through(out, new CompressionStream('gzip'));
}

const text = (v: unknown, most: number): string | undefined => (typeof v === 'string' && v ? v.slice(0, most) : undefined);
const number = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const oneOf = <T extends string>(v: unknown, of: readonly T[]): T | undefined => (of.includes(v as T) ? (v as T) : undefined);
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

function carOf(v: unknown): CarInfo {
  const c = (v ?? {}) as Record<string, unknown>;
  return clean({ ordinal: number(c.ordinal), id: text(c.id, 200), name: text(c.name, 200), driver: text(c.driver, 200), class: text(c.class, 20), pi: number(c.pi), drivetrain: text(c.drivetrain, 20), peakKw: number(c.peakKw) });
}
function metaOf(v: unknown): LapMeta | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const m = v as Record<string, unknown>;
  return clean({
    slip: oneOf(m.slip, ['peak', 'scaled', 'physical', 'index'] as const),
    surface: oneOf(m.surface, ['tarmac', 'loose', 'snow', 'ice', 'mixed'] as const),
    discipline: oneOf(m.discipline, ['circuit', 'rally', 'arcade'] as const),
  });
}

/** The laps of such a file; throws `UnreadableLaps` for anything else. Every size is checked against the bytes there. */
export async function decodeLaps(data: Uint8Array): Promise<LapTrace[]> {
  let raw: Uint8Array;
  try {
    raw = await through(data, new DecompressionStream('gzip'), MAX_BYTES);
  } catch (e) {
    throw e instanceof UnreadableLaps ? e : new UnreadableLaps('not a lap file');
  }
  if (raw.length < 12 || new TextDecoder().decode(raw.subarray(0, 8)) !== MAGIC) throw new UnreadableLaps('not a lap file');
  const size = new DataView(raw.buffer).getUint32(8, true);
  if (12 + size > raw.length) throw new UnreadableLaps('cut short');
  let list: unknown;
  let frame: unknown;
  try {
    const h = JSON.parse(new TextDecoder().decode(raw.subarray(12, 12 + size))) as { version?: unknown; frame?: unknown; laps?: unknown };
    frame = h.frame;
    list = h.version === 1 ? h.laps : null;
  } catch {
    list = null;
  }
  if (!Array.isArray(list) || list.length > MAX_LAPS) throw new UnreadableLaps('not a lap file');
  let at = 12 + size;
  const ids = new Set<string>();
  const rest = breaks();
  const out: LapTrace[] = [];
  for (const v of list as unknown[]) {
    const l = (v ?? {}) as Record<string, unknown>;
    const id = text(l.id, 100);
    const count = number(l.count) ?? -1;
    const names = Array.isArray(l.channels) ? l.channels : [];
    if (!id || ids.has(id) || !Number.isInteger(count) || count < 2 || count > MAX_SAMPLES || !names.length || names.length > MAX_CHANNELS || !names.every(isChannel))
      throw new UnreadableLaps('a lap that is none');
    ids.add(id);
    if (at + names.length * count * 4 > raw.length) throw new UnreadableLaps('cut short');
    const channels: Record<string, Float32Array> = {};
    for (const name of names as string[]) {
      await rest();
      const c = new Float32Array(count);
      const b = new Uint8Array(c.buffer);
      for (let p = 0; p < 4; p++) for (let i = 0; i < count; i++) b[i * 4 + p] = raw[at++];
      channels[name] = c;
    }
    if (!channels.time || !channels.x || !channels.z || !channels.distance) throw new UnreadableLaps('a lap without its line');
    // Shared by an older 3DHeat, a game's laps are as its files held them (`data/frames.ts`).
    if (needsTurn(l.game, frame)) turnLap(channels);
    const coach = sharedCoach(l.coach);
    const track = text(l.track, 200);
    const meta = metaOf(l.meta);
    const nth = clean({ number: number(l.number), place: number(l.place) });
    const source = text(l.source, 200) ?? '';
    out.push({ id, label: source, source, game: text(l.game, 100) ?? 'unknown', ...(track ? { track } : {}), car: carOf(l.car), seconds: number(l.seconds) ?? channels.time[count - 1], ...nth, complete: l.complete === true, channels, count, ...(meta ? { meta } : {}), ...(coach ? { coach } : {}) });
  }
  return out;
}
