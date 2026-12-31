import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import type { VehicleHit } from './hits';
import { cameraTracks } from '../render/lookAids';
import { findPlaces, findPlacesSteps, LOOKS_STEP } from './places';

/**
 * Hits said by a name that thousands of units bear ("Rifleman" in twenty Arma missions at once): each was looked for
 * among all of them, 256 hits to a step, and a step held the picture for 400 ms (2026-12-31). Synthetic.
 */
const MATCHES = 10;
const UNITS = 400;
const ROWS = 6;

/** `UNITS` riflemen a match, each `ROWS` seconds there from a second of its own; and Ace, one track in every match. */
function crowd(): Dataset {
  const rows: { p: number; s: number; t: number; x: number }[] = [];
  for (let s = 0; s < MATCHES; s++) {
    for (let i = 0; i < UNITS; i++) for (let k = 0; k < ROWS; k++) rows.push({ p: s * UNITS + i, s, t: i + k, x: s * 1e5 + i });
    for (let t = 0; t < UNITS; t++) rows.push({ p: MATCHES * UNITS, s, t, x: -s - 1 });
  }
  rows.sort((a, b) => a.t - b.t);
  const n = rows.length;
  return {
    id: 'x', name: 'x', count: n,
    px: Float32Array.from(rows, (r) => r.x), py: new Float32Array(n), pz: new Float32Array(n), time: Float32Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => r.p), personLabels: [...Array.from({ length: MATCHES * UNITS }, (_, i) => `Rifleman #${i}`), 'Ace'],
    personShared: null, personTeam: null, teamLabels: [], personSlot: null, teamSizes: null,
    sessionId: Uint32Array.from(rows, (r) => r.s), sessionLabels: Array.from({ length: MATCHES }, (_, i) => `m${i}`), lifetime: null, yaw: null, pitch: null,
    timeSorted: true, timeRange: [0, UNITS + ROWS], bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 }, attrs: [] as AttributeColumn[],
  } as unknown as Dataset;
}

/** Hits on a rifleman's own row, their shooter only a name. */
function hitsOf(d: Dataset, shooter: (i: number) => string, n: number): VehicleHit[] {
  const out: VehicleHit[] = [];
  for (let r = 0; r < d.count && out.length < n; r += 7) {
    if (d.personId![r] >= MATCHES * UNITS) continue;
    out.push({ id: out.length, row: r, side: 'victim', time: d.time![r], victim: 'Rifleman', shooter: shooter(out.length), victimPerson: d.personId![r], shooterPerson: -1, distance: null } as unknown as VehicleHit);
  }
  return out;
}

describe('hits said by a name of thousands', () => {
  it('finds a shooter of the same match, there at the time', () => {
    const d = crowd();
    const hits = hitsOf(d, () => 'Rifleman', 300);
    const p = findPlaces(d, hits);
    for (const h of hits) {
      const r = p.rows[h.id * 2 + 1];
      expect(r).toBeGreaterThanOrEqual(0);
      expect(d.sessionId![r]).toBe(d.sessionId![h.row]);
      expect(d.personId![r]).not.toBe(d.personId![h.row]);
      expect(Math.abs(d.time![r] - h.time)).toBeLessThanOrEqual(1);
    }
  });

  it('finds a player who is one track in every match in the match of the hit', () => {
    const d = crowd();
    const hits = hitsOf(d, () => 'Ace', 300);
    const p = findPlaces(d, hits);
    for (const h of hits) expect(p.xyz[h.id * 6 + 3]).toBe(-d.sessionId![h.row] - 1);
  });

  it('never looks at more than a step of tracks at once', () => {
    const d = crowd();
    let reads = 0;
    const time = d.time!;
    (d as { time: unknown }).time = new Proxy(time, { get: (a, k) => (typeof k === 'string' && k >= '0' && k <= '9~' ? (reads++, a[Number(k)]) : Reflect.get(a, k, a)) });
    const hits = hitsOf(d, () => 'Rifleman', 600);
    reads = 0;
    let most = 0;
    let all = 0;
    for (const g = findPlacesSteps(d, hits); ; ) {
      const done = g.next().done;
      // The rows' index and the names read no times.
      most = Math.max(most, reads);
      all += reads;
      reads = 0;
      if (done) break;
    }
    expect(most).toBeLessThan(LOOKS_STEP * 20);
    // Of the 4,000 riflemen those of the match, by their first and last row: not every one searched for every hit.
    expect(all).toBeLessThan(hits.length * UNITS * 4);
  });
});

it('whether any unit is a camera is kept, not looked for each time it is asked', () => {
  const d = crowd();
  const was = cameraTracks(d);
  expect(was.any).toBe(false);
  expect(cameraTracks(d)).toBe(was);
});
