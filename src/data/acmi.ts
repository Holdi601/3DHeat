/**
 * Tacview ACMI recordings (format 2.x, text, or zipped as `.zip.acmi`), read
 * into a table (`acmiTable.ts`) the viewer loads like any other: one row each time an object's
 * position is written, and one row per event at the object's place.
 *
 * The format is Tacview's public "universal" flight-recording format
 * (https://www.tacview.net/documentation/acmi/): a header, global properties on
 * object 0 (ReferenceTime, ReferenceLongitude/Latitude, Title, ...), `#t` lines
 * that set the time in seconds after ReferenceTime, object lines `id,Key=Value,...`
 * (hex ids; only changed properties are written), `-id` when an object is gone,
 * and `0,Event=Kind|id|text`. A line ending in `\` continues on the next; `\,`
 * is a comma inside a value.
 *
 * Positions, `T=`, come in four shapes, empty fields meaning unchanged:
 *   lon|lat|alt
 *   lon|lat|alt|u|v
 *   lon|lat|alt|roll|pitch|yaw
 *   lon|lat|alt|roll|pitch|yaw|u|v|heading
 * lon and lat are offsets from the reference point, degrees; alt in metres.
 * Positions are projected on a plane touching the earth at the reference
 * point - true distances and bearings near it, a drift of under a part in a
 * thousand at 100 km - for every recording, so all share one projection with a
 * backdrop of the real world. U and V, the game's own flat-world metres (DCS
 * writes them), are kept as columns when the whole recording has them.
 *
 * Columns: X east and Y north (metres), Altitude, Time (seconds, or Unix
 * seconds when the recording has a ReferenceTime), Object (name, pilot and
 * id), Coalition, Heading/Pitch/Roll (degrees), Type, Name, Pilot, Group,
 * Country, Color, Event, Latitude, Longitude, EventObjects (every object an
 * event names), RecordingInfo (the recording's own properties - DataSource,
 * DataRecorder, Author, Briefing, Comments... - as JSON, as they stand at
 * that moment), then every other property the recording carries: numeric
 * ones as numbers (IAS, Mach, AOA, FuelWeight, ...), the rest as text
 * (Parent, CallSign, LockedTarget, Label, Shape, ...).
 *
 * Every event is a row: at the first object it names that has been seen,
 * else - a bookmark, a message to all - at the reference point, as the
 * object "(recording)". An object's removal (`-id`) is an event, "Removed",
 * where it was last.
 *
 * Nothing of the file is left out (docs/converters.md): the header's
 * FileType and FileVersion go into the recording's properties, a comment
 * line is an event "Comment" of the recording, an object that never gets a
 * position is a row "Unplaced" at the reference point with all its
 * properties, and U and V are columns whenever any row has them (NaN where
 * not). `completeness` counts the file's lines by kind.
 */

import type { FewNumbers, Words } from './words';

const EARTH = 6378137;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);

export interface AcmiTable {
  columns: string[];
  /** Per column: numbers (NaN for absent) or texts. */
  data: (Float64Array | string[] | Words | FewNumbers)[];
  numeric: boolean[];
  rows: number;
  /** The recording's title, or the file's name. */
  title: string;
  /** Unix seconds of time 0, when the recording says. */
  referenceTime: number | null;
  reference: { lon: number; lat: number };
  /** Whether positions are the game's flat-world U/V. */
  flatWorld: boolean;
  /** The recording's own properties (object 0's), as they stood at its end. */
  globals: Record<string, string>;
  /** The self-check of docs/converters.md: the file's lines by kind, and where each went. */
  completeness: Record<string, { seen: number; decoded: number; partial: number; raw: number; lost: number }>;
}

/** Bytes of a recording read and handed on at a time. */
const PIECE_BYTES = 4 * 1024 * 1024;

/**
 * The text of an ACMI file a piece at a time, unzipping a `.zip.acmi` (or any zip) as it goes: a server's evening is
 * more text than one string can hold.
 */
export async function* acmiPieces(file: Blob): AsyncGenerator<string, void, void> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const zipped = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  // UTF-8 with or without a BOM; Tacview writes UTF-8.
  const decoder = new TextDecoder('utf-8');
  const inner = zipped ? await firstOfZip(file) : { bytes: file, deflated: false };
  if (!inner.deflated) {
    for (let at = 0; at < inner.bytes.size; at += PIECE_BYTES) yield decoder.decode(await inner.bytes.slice(at, at + PIECE_BYTES).arrayBuffer(), { stream: true });
  } else {
    const reader = inner.bytes.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield decoder.decode(value, { stream: true });
    }
  }
  const rest = decoder.decode();
  if (rest) yield rest;
}

/** The first file of a zip, stored or deflated: what a `.zip.acmi` holds. */
async function firstOfZip(z: Blob): Promise<{ bytes: Blob; deflated: boolean }> {
  const view = async (from: number, length: number) => new DataView(await z.slice(from, from + length).arrayBuffer());
  // Read sizes from the central directory: a streamed zip leaves them 0 in the local header.
  const tailAt = Math.max(0, z.size - 65557);
  const tail = await view(tailAt, z.size - tailAt);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip: no end of central directory');
  let dirAt = tail.getUint32(eocd + 16, true);
  // Past 4 GB the places are in the zip64 records.
  if (dirAt === 0xffffffff && eocd >= 20 && tail.getUint32(eocd - 20, true) === 0x07064b50) {
    dirAt = Number((await view(Number(tail.getBigUint64(eocd - 20 + 8, true)), 56)).getBigUint64(48, true));
  }
  const cd = await view(dirAt, 46);
  if (cd.byteLength < 46 || cd.getUint32(0, true) !== 0x02014b50) throw new Error('zip central directory not found');
  const method = cd.getUint16(10, true);
  let csize = cd.getUint32(20, true);
  const size = cd.getUint32(24, true);
  let local = cd.getUint32(42, true);
  if (csize === 0xffffffff || size === 0xffffffff || local === 0xffffffff) {
    const extra = await view(dirAt + 46 + cd.getUint16(28, true), cd.getUint16(30, true));
    for (let at = 0; at + 4 <= extra.byteLength; at += 4 + extra.getUint16(at + 2, true)) {
      if (extra.getUint16(at, true) !== 1) continue;
      // Only the ones that did not fit, in this order: size, packed size, place.
      let p = at + 4 + (size === 0xffffffff ? 8 : 0);
      if (csize === 0xffffffff) {
        csize = Number(extra.getBigUint64(p, true));
        p += 8;
      }
      if (local === 0xffffffff) local = Number(extra.getBigUint64(p, true));
      break;
    }
  }
  if (method !== 0 && method !== 8) throw new Error(`zip method ${method} is not supported`);
  const lh = await view(local, 30);
  const start = local + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
  return { bytes: z.slice(start, start + csize), deflated: method === 8 };
}

/**
 * East and north metres on the plane touching the WGS84 ellipsoid at (lat0,
 * lon0): through earth-centred coordinates, so distances and bearings near the
 * reference are true.
 */
export function tangentPlane(lat0: number, lon0: number): (lat: number, lon: number, alt?: number) => [number, number, number] {
  const rad = Math.PI / 180;
  const ecef = (lat: number, lon: number, h: number): [number, number, number] => {
    const sl = Math.sin(lat * rad);
    const cl = Math.cos(lat * rad);
    const N = EARTH / Math.sqrt(1 - E2 * sl * sl);
    return [(N + h) * cl * Math.cos(lon * rad), (N + h) * cl * Math.sin(lon * rad), (N * (1 - E2) + h) * sl];
  };
  const o = ecef(lat0, lon0, 0);
  const sp = Math.sin(lat0 * rad);
  const cp = Math.cos(lat0 * rad);
  const sl = Math.sin(lon0 * rad);
  const cl = Math.cos(lon0 * rad);
  return (lat, lon, alt = 0) => {
    const p = ecef(lat, lon, alt);
    const dx = p[0] - o[0];
    const dy = p[1] - o[1];
    const dz = p[2] - o[2];
    const e = -sl * dx + cl * dy;
    const n = -sp * cl * dx - sp * sl * dy + cp * dz;
    const u = cp * cl * dx + cp * sl * dy + sp * dz;
    return [e, n, u];
  };
}

/** Columns every table has, before the recording's own properties (U and V, when there, count with these). */
export const ACMI_FIXED_COLUMNS = 21;

/** Whether a file name is an ACMI recording. */
export function isAcmiName(name: string): boolean {
  return /\.acmi$/i.test(name) || /\.zip\.acmi$/i.test(name) || /\.txt\.acmi$/i.test(name);
}

/** How the viewer reads the table: the columns' roles, a north-up world, headings in degrees. */
export function acmiHints(t: AcmiTable): {
  axes: { up: 'z'; flipY: boolean };
  columns: Record<string, unknown>;
} {
  // RecordingInfo too: the Match tab reads the recording's title, briefing and comments from it.
  const extra = ['Type', 'Name', 'Pilot', 'Group', 'Country', 'Event', 'Altitude', 'Roll', 'Latitude', 'Longitude', 'EventObjects', 'RecordingInfo', ...t.columns.slice(ACMI_FIXED_COLUMNS)];
  return {
    // Y north becomes the world's -Z, so a heading of 0 looks north as box yaw does.
    axes: { up: 'z', flipY: true },
    columns: {
      x: 'X',
      y: 'Y',
      z: 'Altitude',
      time: 'Time',
      timeUnit: t.referenceTime !== null ? 'unix_seconds' : 'seconds',
      personId: 'Object',
      teamId: 'Coalition',
      sessionId: 'Recording',
      lookMode: 'yawPitch',
      yaw: 'Heading',
      pitch: 'Pitch',
      angleUnit: 'degrees',
      extra,
    },
  };
}
