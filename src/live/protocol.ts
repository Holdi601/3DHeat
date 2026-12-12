/**
 * The Watcher's live stream, as the viewer reads it (heat3d_watch/live.py, docs/live.md).
 *
 * Server-Sent Events from http://127.0.0.1:41980/live/stream, each `data` one JSON object:
 *
 *   hello    {v, watcher}
 *   session  {id, game, adapter, source, multiplayer, started, axes, hints, meta, geo, mapImage}
 *   rows     {id, from, rows: [<events.jsonl line>, ...]}
 *   end      {id}
 *
 * Everything here is checked before it is used: the stream is local, but it is
 * still input, and a malformed event is dropped with a count rather than taken.
 */

/** The protocol's major version this viewer reads. */
export const LIVE_PROTOCOL = 1;
/** The Watcher's live server, unless the person set another. */
export const DEFAULT_LIVE_URL = 'http://127.0.0.1:41980';

/** One row as the Watcher records it (events.jsonl): time, ms, event, x/y/z when placed, player, team, ... */
export type LiveRow = Record<string, unknown> & { time?: number; event?: string };

export interface LiveSessionInfo {
  id: string;
  game: string;
  adapter: string;
  source: string;
  multiplayer: boolean;
  /** Unix seconds. */
  started: number;
  /** The footer's reading instructions, without the extra columns (the table adds them). */
  hints: Record<string, unknown>;
  meta: Record<string, unknown>;
  geo: { lat0: number; lon0: number } | null;
  mapImage: boolean;
}

export interface LiveRowsEvent {
  id: string;
  from: number;
  rows: LiveRow[];
}

const str = (v: unknown, max = 400): string => (typeof v === 'string' ? v.slice(0, max) : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function parseHello(text: string): { v: number; watcher: string } | null {
  const d = obj(json(text));
  return typeof d.v === 'number' ? { v: d.v, watcher: str(d.watcher, 40) } : null;
}

export function parseSession(text: string): LiveSessionInfo | null {
  const d = obj(json(text));
  const id = str(d.id);
  if (!id) return null;
  const geo = obj(d.geo);
  const lat0 = Number(geo.lat0);
  const lon0 = Number(geo.lon0);
  return {
    id,
    game: str(d.game, 120) || 'Game',
    adapter: str(d.adapter, 80),
    source: str(d.source),
    multiplayer: d.multiplayer === true,
    started: typeof d.started === 'number' && Number.isFinite(d.started) ? d.started : Date.now() / 1000,
    hints: obj(d.hints),
    meta: obj(d.meta),
    geo: Number.isFinite(lat0) && Number.isFinite(lon0) && d.geo ? { lat0, lon0 } : null,
    mapImage: d.mapImage === true,
  };
}

export function parseRows(text: string): LiveRowsEvent | null {
  const d = obj(json(text));
  const id = str(d.id);
  const from = d.from;
  if (!id || typeof from !== 'number' || !Number.isInteger(from) || from < 0 || !Array.isArray(d.rows)) return null;
  const rows: LiveRow[] = [];
  for (const r of d.rows) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
    rows.push(r as LiveRow);
  }
  return { id, from, rows };
}

export function parseEnd(text: string): string | null {
  return str(obj(json(text)).id) || null;
}

/**
 * Server-Sent Events from a text stream, a chunk at a time (`EventSource` does the same in a page; this one also
 * runs in Node and in a worker, and reads a recorded stream in the tests).
 */
export class SseReader {
  private buf = '';
  private event = '';
  private data: string[] = [];

  constructor(private readonly on: (event: string, data: string) => void) {}

  feed(text: string): void {
    this.buf += text;
    for (;;) {
      const nl = this.buf.indexOf('\n');
      if (nl < 0) break;
      let line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line === '') {
        if (this.data.length) this.on(this.event || 'message', this.data.join('\n'));
        this.event = '';
        this.data = [];
      } else if (line.startsWith(':')) {
        continue;
      } else {
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') this.event = value;
        else if (field === 'data') this.data.push(value);
      }
    }
  }
}

/** The level a live session is on, from what the Watcher knows of it: game and map (null when it names none). */
export function sessionPlace(s: LiveSessionInfo): { game: string; map: string | null } {
  const m = s.meta;
  const map = str(m.map, 120) || str(m.theatre, 120) || null;
  return { game: s.game, map };
}
