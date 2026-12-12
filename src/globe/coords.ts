/**
 * A place as people type it, read into latitude and longitude (WGS84,
 * degrees): decimal degrees ("48.8566, 2.3522", "48.8566 N 2.3522 E"),
 * degrees and minutes ("48°51.4'N 2°21.1'E"), degrees, minutes and seconds
 * ("48°51'24\"N 2°21'08\"E", "48 51 24 N 2 21 8 E"), MGRS at any precision
 * ("31U DQ 52 11", "31UDQ5251411932") and UTM with its band letter
 * ("31U 452514 5411932"). Longitude first is understood where nothing else
 * fits (the first number past 90). The way to MGRS is in src/world/mgrs.ts;
 * this adds the way back.
 */

import { fromUtm, mgrsBand, toUtm } from '../world/mgrs';

export type CoordFormat = 'decimal' | 'dms' | 'mgrs' | 'utm';

export interface ParsedCoord {
  lat: number;
  lon: number;
  format: CoordFormat;
  /** Metres the text pins the place to (an MGRS square's side); 0 when exact. */
  precision: number;
  /** Read as longitude, latitude: the first number could not be a latitude. */
  swapped?: boolean;
}

const BANDS = 'CDEFGHJKLMNPQRSTUVWX';
const COLS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
const ROWS = 'ABCDEFGHJKLMNPQRSTUV';

/** Southern edge of an MGRS latitude band, degrees; X runs 72 to 84. */
function bandSouth(band: string): number {
  return -80 + BANDS.indexOf(band) * 8;
}

/**
 * The UTM northing of an MGRS square: the row letter gives it modulo
 * 2,000 km, the band says which 2,000 km. Each candidate is turned back into
 * a latitude, and the one inside the band (with half a degree to spare: a
 * square straddles a band edge) is taken.
 */
function northingIn(zone: number, band: string, rowLetter: string, easting: number, within: number): number | null {
  const r = ROWS.indexOf(rowLetter);
  if (r < 0) return null;
  const shift = zone % 2 === 0 ? 5 : 0;
  const base = (((r - shift) % 20) + 20) % 20;
  const south = band < 'N';
  const lo = bandSouth(band);
  const hi = band === 'X' ? 84 : lo + 8;
  let best: number | null = null;
  let bestMiss = Infinity;
  for (let k = 0; k < 6; k++) {
    const n = base * 100000 + k * 2000000 + within;
    if (n > 10000000) break;
    const [lat] = fromUtm({ zone, south, easting, northing: n });
    const miss = lat < lo ? lo - lat : lat > hi ? lat - hi : 0;
    if (miss < bestMiss) {
      bestMiss = miss;
      best = n;
    }
  }
  return bestMiss <= 0.5 ? best : null;
}

/** An MGRS reference to latitude and longitude: the south-west corner of the square it names. */
export function fromMgrs(text: string): ParsedCoord | null {
  const s = text.toUpperCase().replace(/\s+/g, '');
  const m = /^(\d{1,2})([C-HJ-NP-X])([A-HJ-NP-Z])([A-HJ-NP-V])(\d{0,10})$/.exec(s);
  if (!m) return null;
  const zone = Number(m[1]);
  if (zone < 1 || zone > 60) return null;
  const band = m[2];
  const digits = m[5];
  if (digits.length % 2) return null;
  const d = digits.length / 2;
  const unit = 10 ** (5 - d);
  const e = d ? Number(digits.slice(0, d)) * unit : 0;
  const n = d ? Number(digits.slice(d)) * unit : 0;
  const col = COLS[(zone - 1) % 3].indexOf(m[3]);
  if (col < 0) return null;
  const easting = (col + 1) * 100000 + e;
  const northing = northingIn(zone, band, m[4], easting, n);
  if (northing === null) return null;
  const [lat, lon] = fromUtm({ zone, south: band < 'N', easting, northing });
  if (!Number.isFinite(lat) || mgrsBand(lat) === '') return null;
  return { lat, lon: wrapLon(lon), format: 'mgrs', precision: unit };
}

/** UTM with a band letter, easting then northing in metres: "31U 452514 5411932". */
function fromUtmText(s: string): ParsedCoord | null {
  const m = /^(\d{1,2})\s*([C-HJ-NP-X])\s+(\d{5,7}(?:\.\d+)?)\s*M?\s*E?\s*[,;\s]\s*(\d{1,8}(?:\.\d+)?)\s*M?\s*N?$/.exec(s);
  if (!m) return null;
  const zone = Number(m[1]);
  if (zone < 1 || zone > 60) return null;
  const [lat, lon] = fromUtm({ zone, south: m[2] < 'N', easting: Number(m[3]), northing: Number(m[4]) });
  if (!Number.isFinite(lat) || Math.abs(lat) > 90) return null;
  return { lat, lon: wrapLon(lon), format: 'utm', precision: 0 };
}

const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

interface Part {
  nums: number[];
  neg: boolean;
  hemi: string;
  marked: boolean;
}

/** Degrees, minutes and seconds of one part to degrees; null when out of range. */
function degreesOf(p: Part): number | null {
  const [d, m = 0, s = 0] = p.nums;
  if (p.nums.length > 3 || m < 0 || m >= 60 || s < 0 || s >= 60) return null;
  if (p.nums.length > 1 && !Number.isInteger(d)) return null;
  if (p.nums.length > 2 && !Number.isInteger(m)) return null;
  const v = Math.abs(d) + m / 60 + s / 3600;
  const neg = p.neg !== (p.hemi === 'S' || p.hemi === 'W');
  return neg ? -v : v;
}

function fromDegrees(s: string): ParsedCoord | null {
  // Tokens: hemisphere letters, numbers (a sign kept), and the marks after a number.
  const re = /([NSEW])|([-+]?\d+(?:\.\d+)?)\s*([°'"]?)/g;
  const tokens: Array<{ hemi?: string; num?: number; neg?: boolean; mark?: string }> = [];
  let last = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    // Anything between tokens must be a separator.
    if (!/^[\s,;/]*$/.test(s.slice(last, m.index))) return null;
    last = re.lastIndex;
    if (m[1]) tokens.push({ hemi: m[1] });
    else tokens.push({ num: Math.abs(Number(m[2])), neg: m[2].startsWith('-'), mark: m[3] });
  }
  if (!/^[\s,;/]*$/.test(s.slice(last)) || !tokens.length) return null;
  const letters = tokens.filter((t) => t.hemi).length;
  const parts: Part[] = [];
  const fresh = (): Part => ({ nums: [], neg: false, hemi: '', marked: false });
  if (letters) {
    if (letters !== 2) return null;
    const leading = !!tokens[0].hemi;
    let cur = fresh();
    for (const t of tokens) {
      if (t.hemi) {
        if (leading) {
          if (cur.nums.length || cur.hemi) parts.push(cur);
          cur = fresh();
          cur.hemi = t.hemi;
        } else {
          cur.hemi = t.hemi;
          parts.push(cur);
          cur = fresh();
        }
      } else {
        if (!cur.nums.length) cur.neg = !!t.neg;
        else if (t.neg) return null;
        cur.nums.push(t.num!);
      }
    }
    if (leading) parts.push(cur);
    else if (cur.nums.length) return null;
  } else {
    const nums = tokens;
    // Degree marks split the parts where given; else the numbers are halved.
    const marks = nums.filter((t) => t.mark === '°').length;
    if (marks === 2) {
      let cur: Part | null = null;
      for (const t of nums) {
        if (t.mark === '°') {
          if (cur) parts.push(cur);
          cur = fresh();
          cur.neg = !!t.neg;
        } else if (!cur || t.neg) return null;
        cur.nums.push(t.num!);
      }
      if (cur) parts.push(cur);
    } else {
      if (nums.length % 2 || nums.length > 6) return null;
      const half = nums.length / 2;
      for (const group of [nums.slice(0, half), nums.slice(half)]) {
        const p = fresh();
        p.neg = !!group[0].neg;
        if (group.slice(1).some((t) => t.neg)) return null;
        p.nums = group.map((t) => t.num!);
        parts.push(p);
      }
    }
  }
  if (parts.length !== 2 || parts.some((p) => !p.nums.length)) return null;
  const dms = parts.some((p) => p.nums.length > 1);
  let [a, b] = parts;
  let swapped = false;
  if (a.hemi === 'E' || a.hemi === 'W' || b.hemi === 'N' || b.hemi === 'S') {
    if ((a.hemi === 'E' || a.hemi === 'W') && (b.hemi === 'N' || b.hemi === 'S')) [a, b] = [b, a];
    else return null;
  }
  let lat = degreesOf(a);
  let lon = degreesOf(b);
  if (lat === null || lon === null) return null;
  if (!a.hemi && !b.hemi && Math.abs(lat) > 90 && Math.abs(lon) <= 90) {
    [lat, lon] = [lon, lat];
    swapped = true;
  }
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon: lon === 180 ? 180 : wrapLon(lon), format: dms ? 'dms' : 'decimal', precision: 0, ...(swapped ? { swapped } : {}) };
}

/** Reads a typed place; null when it is none of the forms above. */
export function parseCoordinate(text: string): ParsedCoord | null {
  const s = text
    .trim()
    .toUpperCase()
    .replace(/[º˚]/g, '°')
    .replace(/[′’‘`´]/g, "'")
    .replace(/[″”“]|''/g, '"');
  if (!s) return null;
  // Decimal commas only where a semicolon separates the two ("48,85; 2,35").
  const d = s.includes(';') ? s.replace(/(\d),(\d)/g, '$1.$2') : s;
  return fromMgrs(s) ?? fromUtmText(s) ?? fromDegrees(d);
}

/** A place as UTM text with its band, the way `parseCoordinate` reads it back. */
export function toUtmText(lat: number, lon: number): string {
  const band = mgrsBand(lat);
  if (!band) return '';
  const u = toUtm(lat, lon);
  return `${u.zone}${band} ${Math.floor(u.easting)} ${Math.floor(u.northing)}`;
}
