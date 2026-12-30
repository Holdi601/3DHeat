/**
 * Synthetic near-miss tables for the tests and probes (never a real recording): rows as objects, text columns as
 * categories, numbers as numbers (NaN where a row has none).
 */

import type { AttributeColumn, Dataset } from '../state/types';

export type Row = Record<string, string | number> & { time: number; who?: string; x?: number; y?: number; z?: number };

export function datasetOf(rows: Row[], axes: Partial<Dataset['axes']> = {}): Dataset {
  const names = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((n) => !['time', 'who', 'x', 'y', 'z'].includes(n));
  const attrs: AttributeColumn[] = names.map((name) => {
    if (rows.some((r) => typeof r[name] === 'string')) {
      const cats = [''];
      const data = new Uint32Array(
        rows.map((r) => {
          const v = String(r[name] ?? '');
          let i = cats.indexOf(v);
          if (i < 0) i = cats.push(v) - 1;
          return i;
        }),
      );
      return { name, kind: 'category', data, min: 0, max: cats.length - 1, categories: cats };
    }
    const data = new Float32Array(rows.map((r) => (typeof r[name] === 'number' ? (r[name] as number) : NaN)));
    return { name, kind: 'number', data, min: 0, max: 0 };
  });
  const labels: string[] = [];
  const personId = new Uint32Array(
    rows.map((r) => {
      const w = r.who ?? '';
      let i = labels.indexOf(w);
      if (i < 0) i = labels.push(w) - 1;
      return i;
    }),
  );
  return {
    id: 'nm',
    name: 'nm',
    count: rows.length,
    attrs,
    px: new Float32Array(rows.map((r) => r.x ?? 0)),
    py: new Float32Array(rows.map((r) => r.y ?? 0)),
    pz: new Float32Array(rows.map((r) => r.z ?? 0)),
    axes: { up: 'y', flipX: false, flipY: false, flipZ: false, scale: 1, ...axes },
    time: new Float32Array(rows.map((r) => r.time)),
    personId,
    personLabels: labels,
    personTeam: null,
    sessionId: null,
    sessionLabels: [],
  } as unknown as Dataset;
}

/** A small seeded random (mulberry32), so a fixture is the same every run. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A War Thunder-like table: a tank `Target` parked at (0, 0, 0), shot at by `Gunner` from 600 m north-ish and
 * `Far` from 1,000 m; most misses pass 0.5-1.5 m too low, a third land short 5-20 m in front. Metres, y up.
 */
export function tankRows(n = 120, seed = 7): Row[] {
  const rnd = seeded(seed);
  const rows: Row[] = [{ time: 0, event: 'position', who: 'Target', x: 0, y: 0, z: 0, vehicle: 'us_m1_abrams' }];
  for (let i = 0; i < n; i++) {
    const far = i % 4 === 3;
    const shooter = far ? 'Far' : 'Gunner';
    const t = 10 + i * 2 + (i % 3) * 0.3;
    const from = far ? { fromX: 0, fromY: 2, fromZ: 1000 } : { fromX: 50, fromY: 2, fromZ: 600 };
    const short = i % 3 === 0;
    const base = { time: t, event: 'nearmiss', who: 'Target', x: 0, y: 0, z: 0, vehicle: 'us_m1_abrams', other: shooter, weapon: far ? '120mm_gun' : '88mm_gun', ammoType: 'APFSDS', calibre: far ? 120 : 88, missRole: 'target', missCalc: 1, burst: Math.floor(i / 3), ...from };
    if (short) {
      const d = 5 + rnd() * 15;
      rows.push({ ...base, missKind: 'short', missDistance: d, missRight: (rnd() - 0.5) * 2, missUp: -1.2, missFwd: 3.5 + d, missPassUp: 0.4, impactX: 0, impactY: 0, impactZ: 3.5 + d, missNear: Math.min(1, d / 2) });
    } else {
      const d = 0.5 + rnd();
      rows.push({ ...base, missKind: 'under', missDistance: d, missRight: (rnd() - 0.5) * 0.6, missUp: -(1.2 + d), missFwd: (rnd() - 0.5) * 2, missNear: Math.min(1, d / 2) });
    }
  }
  return rows;
}

/** A CS2-like table (Source units, z up, 32 units a person): one shooter's bursts passing 10-40 cm beside the head. */
export function cs2Rows(bursts = 20, perBurst = 4, seed = 11): Row[] {
  const rnd = seeded(seed);
  const rows: Row[] = [];
  for (let b = 0; b < bursts; b++) {
    for (let k = 0; k < perBurst; k++) {
      const d = 0.1 + rnd() * 0.3;
      const right = rnd() < 0.7 ? 1 : -1;
      // CS2's x, y on the ground, z up: rows' y in the fixture is the data's y.
      rows.push({ time: b * 5 + k * 0.1, event: 'nearmiss', who: 'Victim', x: 100, y: 200, z: 64, other: 'Shooter', weapon: 'ak47', missKind: 'beside', missRole: 'target', missDistance: d, missRight: right * (0.15 + d), missUp: 1.5, missFwd: 0, fromX: 100, fromY: 1000, fromZ: 64, missCalc: 0, burst: b, missNear: d / 0.5 });
    }
  }
  return rows;
}
