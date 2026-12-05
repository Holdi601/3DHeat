/**
 * Places a briefing gives as map references, for expected contact
 * (`briefingContacts.ts`), each in the game's own way:
 *
 * - DCS World: MGRS ("37T GG 12345 67890", "GG 1234 5678" - the zone and
 *   band then from the mission's own map) and latitude/longitude
 *   (N42°10'30" E041°40'12", N42 10.500 E041 40.200, 42.175N 41.67E),
 *   onto the theatre by its projection (`world/dcsProjection.ts`).
 * - Arma 3 and Arma Reforger: map grid references of 4, 6, 8 or 10 digits
 *   ("grid 045123", "GR 045 123", "grid 0412"): eastings then northings from
 *   the map's south-west corner, the middle of the square named.
 *
 * Not read: IL-2's map squares and War Thunder's grid letters - their size
 * and origin are the map's, which the mission file does not carry.
 */

import type { MissionState } from './index';
import type { Vec3 } from '../plan';
import { DCS_PROJECTIONS, fromDcs, toDcs } from '../../world/dcsProjection';
import { fromUtm, mgrsBand, toUtm, utmZone } from '../../world/mgrs';

const BANDS = 'CDEFGHJKLMNPQRSTUVWXX';
const COLS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
const ROWS = 'ABCDEFGHJKLMNPQRSTUV';

/** UTM of an MGRS reference: zone, band, 100 km square, digits (an even count up to 10); the middle of the square they name. */
export function mgrsToLatLon(zone: number, band: string, square: string, digits: string): [number, number] | null {
  const b = band.toUpperCase();
  const sq = square.toUpperCase();
  if (zone < 1 || zone > 60 || !BANDS.includes(b) || digits.length % 2 || digits.length > 10) return null;
  const col = COLS[(zone - 1) % 3].indexOf(sq[0]);
  const shift = zone % 2 === 0 ? 5 : 0;
  const rowAt = ROWS.indexOf(sq[1]);
  if (col < 0 || rowAt < 0) return null;
  const half = digits.length / 2;
  const unit = half ? 10 ** (5 - half) : 100000;
  const e = (col + 1) * 100000 + (half ? Number(digits.slice(0, half)) * unit : 0) + unit / 2;
  const n100 = (((rowAt - shift) % 20) + 20) % 20;
  const within = (half ? Number(digits.slice(half)) * unit : 0) + unit / 2;
  // The band's southern edge says which 2,000 km cycle of rows it is.
  const south = b < 'N';
  const latMin = -80 + BANDS.indexOf(b) * 8;
  const lon0 = (zone - 1) * 6 - 180 + 3;
  const edge = toUtm(Math.max(-79.9, latMin), lon0, zone).northing;
  let northing = n100 * 100000 + within;
  while (northing < edge - 100000) northing += 2000000;
  return fromUtm({ zone, south, easting: e, northing });
}

/** Degrees from a text's degrees, minutes, seconds. */
const deg = (d: string, m?: string, s?: string) => Number(d) + (m ? Number(m) / 60 : 0) + (s ? Number(s) / 3600 : 0);

/** Latitude and longitude in a sentence, each with its hemisphere letter; null for none. */
export function latLonIn(text: string): { lat: number; lon: number; by: string } | null {
  const num = String.raw`(\d{1,3})(?:[°\s]\s*(\d{1,2}(?:\.\d+)?)(?:['′\s]\s*(\d{1,2}(?:\.\d+)?)["″]?)?['′]?)?`;
  // Letter first: N42°10'30" E041°40'12", N 42 10.500 E 041 40.200.
  const pre = new RegExp(String.raw`\b([NS])\s?${num}[,;\s]+([EW])\s?${num}`, 'i').exec(text);
  if (pre) {
    const lat = deg(pre[2], pre[3], pre[4]) * (/s/i.test(pre[1]) ? -1 : 1);
    const lon = deg(pre[6], pre[7], pre[8]) * (/w/i.test(pre[5]) ? -1 : 1);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon, by: pre[0].trim() };
  }
  // Letter after: 42°10'30"N 41°40'12"E, 42.175N 41.67E.
  const dec = String.raw`(\d{1,3}(?:\.\d+)?)(?:°\s*(\d{1,2}(?:\.\d+)?)['′]?\s*(?:(\d{1,2}(?:\.\d+)?)["″])?)?`;
  const post = new RegExp(String.raw`\b${dec}\s?([NS])[,;\s]+${dec}\s?([EW])\b`, 'i').exec(text);
  if (post) {
    const lat = deg(post[1], post[2], post[3]) * (/s/i.test(post[4]) ? -1 : 1);
    const lon = deg(post[5], post[6], post[7]) * (/w/i.test(post[8]) ? -1 : 1);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon, by: post[0].trim() };
  }
  return null;
}

/** A DCS mission's theatre projection, from its map ("DCS: Caucasus"). */
function dcsProjection(m: MissionState) {
  const name = m.map.replace(/^DCS:\s*/i, '').trim();
  return DCS_PROJECTIONS[name] ?? Object.entries(DCS_PROJECTIONS).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] ?? null;
}

/** The point a sentence gives as a map reference, on the board; null for none the game's maps have. */
export function gridPlaceIn(sentence: string, m: MissionState, side: string | null): { at: Vec3; by: string } | null {
  if (m.format === 'dcs-miz') {
    const proj = dcsProjection(m);
    if (!proj) return null;
    const onMap = (lat: number, lon: number) => {
      const p = toDcs(proj, lat, lon);
      return { x: p.x, y: 0, z: p.z };
    };
    // Full MGRS: zone, band, square, digits (together or split in two).
    const full = /\b(\d{1,2})\s?([C-HJ-NP-X])\s?([A-HJ-NP-Z]{2})\s?(\d{1,5}\s\d{1,5}|\d{2,10})\b/.exec(sentence);
    if (full) {
      const ll = mgrsToLatLon(Number(full[1]), full[2], full[3], full[4].replace(/\s/g, ''));
      if (ll) return { at: onMap(ll[0], ll[1]), by: full[0] };
    }
    // The square and digits only ("MGRS GH 1234 5678"): the zone and band of the side's map - its bullseye, else the theatre's middle.
    const short = /\b(?:MGRS\s*:?\s*)?([A-HJ-NP-Z]{2})\s?(\d{2,5}\s\d{2,5}|\d{4,10})\b/.exec(sentence);
    // Without the word MGRS only as two even groups ("GH 1234 5678"): "FL 2500" is a flight level, not a square.
    const groups = short?.[2].split(/\s/);
    if (short && (/MGRS/i.test(short[0]) || (groups?.length === 2 && groups[0].length === groups[1].length))) {
      const digits = short[2].replace(/\s/g, '');
      const bull = m.places.find((p) => p.kind === 'bullseye' && p.side === side);
      const [lat, lon] = fromDcs(proj, bull?.at.x ?? 0, bull?.at.z ?? 0);
      const zone = utmZone(lat, lon);
      const ll = mgrsToLatLon(zone, mgrsBand(lat), short[1], digits);
      // A reference that lands far off the theatre was no reference (some other code of two letters and digits).
      if (ll) {
        const at = onMap(ll[0], ll[1]);
        if (Math.hypot(at.x - (bull?.at.x ?? 0), at.z - (bull?.at.z ?? 0)) < 600000) return { at, by: short[0] };
      }
    }
    const ll = latLonIn(sentence);
    if (ll) {
      const at = onMap(ll.lat, ll.lon);
      // On the theatre only: a coordinate a thousand kilometres away is no place of this map.
      if (Math.hypot(at.x, at.z) < 1500000) return { at, by: ll.by };
    }
    return null;
  }
  if (m.format === 'arma-sqm' || m.format === 'reforger-layer') {
    // "grid 045123", "GR 045 123", "grid 0412", "Planquadrat 045123": digits split in half, eastings first.
    const g = /\b(?:grid(?:\s*ref(?:erence)?)?|GR|Planquadrat|carr[ée]|cuadr[íi]cula|квадрат)\s*:?\s*(?:(\d{2,5})\s*[-\s/]\s*(\d{2,5})|(\d{4,10}))\b/i.exec(sentence);
    if (!g) return null;
    const digits = g[3] ?? g[1] + g[2];
    if (digits.length % 2 || digits.length < 4 || digits.length > 10 || (!g[3] && g[1].length !== g[2].length)) return null;
    const half = digits.length / 2;
    const unit = 10 ** (5 - half);
    const e = Number(digits.slice(0, half)) * unit + unit / 2;
    const n = Number(digits.slice(half)) * unit + unit / 2;
    // Arma 3's board: x east, z south (`arma.ts`); Reforger's: x east, z north.
    return { at: { x: e, y: 0, z: m.format === 'reforger-layer' ? n : -n }, by: g[0] };
  }
  return null;
}
