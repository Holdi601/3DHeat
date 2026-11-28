/**
 * The heat modes' per-row data, shared vectors (`native/vectors/rowmodes`):
 * synthetic rows, the requests `coreRows.ts` makes of the page's settings, and
 * what the page's `buildLines` / `packLineStarts` / `computeDirections` give, so
 * the native core's port (`native/crates/core/tests/rowmode_vectors.rs`) is held
 * to the same numbers on the same rows.
 *
 *   UPDATE_VECTORS=1 npx vitest run src/render/native/coreRows.test.ts
 *
 * rewrites them after a deliberate change; without it the test checks the page
 * still builds exactly what the files say. Everything in them is made up here.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLines, packLineStarts, type LineSettings } from '../../data/lines';
import type { AttributeColumn, AxisMapping, Dataset } from '../../state/types';
import { computeDirections, type DirSource } from '../direction';
import { coreDirsRequest, coreLinesRequest } from './coreRows';

const dir = join(__dirname, '..', '..', '..', 'native', 'vectors', 'rowmodes');
const update = !!process.env.UPDATE_VECTORS;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const PERSONS = 12;
const SHARED = 9;
const EVENTS = ['position', 'spawn', 'death', 'grenade'];
/** The other party's labels: the persons', an empty one and a name nobody has. */
const OTHERS = ['', ...Array.from({ length: PERSONS }, (_, p) => `u${p}`), 'nobody'];

interface Row {
  p: number;
  s: number;
  t: number;
  x: number;
  y: number;
  z: number;
  life: number;
  yaw: number;
  ax: number;
  ay: number;
  az: number;
  ev: number;
  other: number;
}

/**
 * Two matches interleaved in time, people walking, standing, spawning, dying and
 * teleporting, gaps nothing follows, a shared name, people past the label list,
 * NaN view and aim now and then, grenades thrown far off, kills naming the victim.
 */
function rows(): Row[] {
  const r = rng(11);
  const out: Row[] = [];
  for (let s = 0; s < 2; s++) {
    for (let p = 0; p < PERSONS + 1; p++) {
      let x = p * 40 + s * 7;
      let z = -p * 15;
      let t = s * 0.13 + p * 0.07;
      for (let k = 0; k < 140; k++) {
        t += 0.4 + r() * 0.3 + (k % 50 === 49 ? 14 : 0);
        const still = p === 3 && k % 20 < 6;
        if (!still) {
          x += (r() - 0.3) * 4;
          z += (r() - 0.6) * 3;
        }
        if (k % 37 === 36) x += 400;
        const ev = k === 0 || k % 45 === 44 ? 1 : k % 45 === 43 ? 2 : k % 9 === 4 ? 3 : 0;
        const gx = ev === 3 ? x + 60 + r() * 20 : x;
        const life = k % 67 === 60 ? -1 : 2 + r();
        const yaw = k % 13 === 5 ? NaN : r() * 7 - 1;
        const ax = k % 7 === 2 ? NaN : k % 11 === 3 ? 0 : r() - 0.5;
        const ay = k % 11 === 3 ? 0 : r() - 0.5;
        const other = ev === 2 || k % 10 === 7 ? (k % 23 === 0 ? OTHERS.length - 1 : 1 + ((p + 1 + (k % 4)) % PERSONS)) : 0;
        out.push({ p, s, t, x: gx, y: 2 + r(), z, life, yaw, ax, ay, az: r() - 0.5, ev, other });
      }
    }
  }
  out.sort((a, b) => a.t - b.t || a.s - b.s || a.p - b.p);
  return out;
}

function dataset(rs: Row[], axes?: AxisMapping): Dataset {
  const n = rs.length;
  const cat = (name: string, labels: string[], data: Uint32Array): AttributeColumn => ({ name, kind: 'category', data, min: 0, max: labels.length - 1, categories: labels }) as AttributeColumn;
  const num = (name: string, data: Float32Array): AttributeColumn => ({ name, kind: 'number', data, min: -1, max: 1 }) as AttributeColumn;
  return {
    id: 'v',
    name: 'v',
    count: n,
    px: Float32Array.from(rs, (r) => r.x),
    py: Float32Array.from(rs, (r) => r.y),
    pz: Float32Array.from(rs, (r) => r.z),
    time: Float32Array.from(rs, (r) => r.t),
    lifetime: Float32Array.from(rs, (r) => r.life),
    yaw: Float32Array.from(rs, (r) => r.yaw),
    pitch: null,
    personId: Uint32Array.from(rs, (r) => r.p),
    // One person past the labels: never on a route, never a bearing by movement.
    personLabels: Array.from({ length: PERSONS }, (_, p) => `u${p}`),
    personShared: Uint8Array.from({ length: PERSONS }, (_, p) => (p === SHARED ? 1 : 0)),
    sessionId: Uint32Array.from(rs, (r) => r.s),
    axes,
    bounds: { minX: -1e4, minY: -1e4, minZ: -1e4, maxX: 1e4, maxY: 1e4, maxZ: 1e4 },
    timeRange: [rs[0].t, rs[n - 1].t],
    attrs: [
      cat('Event', EVENTS, Uint32Array.from(rs, (r) => r.ev)),
      cat('victim', OTHERS, Uint32Array.from(rs, (r) => r.other)),
      num('aim_x', Float32Array.from(rs, (r) => r.ax)),
      num('aim_y', Float32Array.from(rs, (r) => r.ay)),
      num('aim_z', Float32Array.from(rs, (r) => r.az)),
    ],
    warnings: [],
  } as unknown as Dataset;
}

function concat(parts: ArrayBufferView[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), at);
    at += p.byteLength;
  }
  return out;
}

/** n, persons, then px py pz time lifetime yaw aim_x aim_y aim_z (f32), person session Event victim (u32), the shared flags. */
function rowsFile(d: Dataset): Uint8Array {
  const a = (k: number) => d.attrs[k].data as ArrayBufferView;
  return concat([new Uint32Array([d.count, PERSONS]), d.px, d.py, d.pz, d.time!, d.lifetime!, d.yaw!, a(2), a(3), a(4), d.personId!, d.sessionId!, a(0), a(1), d.personShared!]);
}

const LINE_CASES: { name: string; s: LineSettings }[] = [
  { name: 'lines-tracks', s: { column: null, starts: [], ends: [], points: [] } },
  { name: 'lines-events', s: { column: 'Event', starts: ['spawn'], ends: ['death'], points: ['position', 'spawn', 'death'], maxJump: 50 } },
  { name: 'lines-ends', s: { column: 'Event', starts: ['nothing'], ends: ['death'], points: [], maxJump: 30 } },
  { name: 'lines-nostart', s: { column: 'Event', starts: [], ends: ['death', 'grenade'], points: [], maxJump: null } },
];

const DIR_CASES: { name: string; source: DirSource; by?: Record<string, DirSource>; axes?: AxisMapping }[] = [
  { name: 'dirs-auto', source: 'auto' },
  { name: 'dirs-movement', source: 'movement' },
  { name: 'dirs-other', source: 'other' },
  { name: 'dirs-by', source: 'view', by: { grenade: 'aim', death: 'other', spawn: 'auto' } },
  { name: 'dirs-aim', source: 'aim', axes: { up: 'z', flipX: false, flipY: true, flipZ: false, scale: 0.5 } },
];

/** A line case's answer: counts, max seconds, the box (f64), every row's link, flags (to the word), segment starts. */
function linesFile(d: Dataset, s: LineSettings): Uint8Array {
  const l = buildLines(d, s);
  const flags = new Uint8Array((d.count + 3) & ~3);
  flags.set(l.flags);
  return concat([new Uint32Array([l.segments, l.routes, l.ended, l.jumps]), new Float64Array([l.maxSeconds, ...l.min, ...l.size]), l.from, flags, packLineStarts(d, l, 0, d.count, 3)]);
}

async function dirsFile(d: Dataset, source: DirSource, by?: Record<string, DirSource>): Promise<Uint8Array> {
  const r = (await computeDirections(d, source, { by }))!;
  const angles = new Uint8Array((d.count + 3) & ~3).fill(255);
  angles.set(r.angles);
  return concat([new Uint32Array([r.counts.view, r.counts.aim, r.counts.movement, r.counts.other]), angles]);
}

function check(name: string, bytes: Uint8Array): void {
  const p = join(dir, name);
  if (update) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(p, bytes);
  }
  expect(existsSync(p)).toBe(true);
  expect(Buffer.compare(readFileSync(p), Buffer.from(bytes))).toBe(0);
}

describe('core rows: the heat modes vectors', () => {
  const rs = rows();

  it('rows on disk are the generator`s', () => {
    check('rows.bin', rowsFile(dataset(rs)));
  });

  it('requests and answers are the page`s', async () => {
    const cases: unknown[] = [];
    for (const c of LINE_CASES) {
      const d = dataset(rs);
      const l = buildLines(d, c.s);
      // A start nobody's rows are: no route opens at all.
      if (c.name === 'lines-ends') expect(l.segments).toBe(0);
      else expect(l.segments).toBeGreaterThan(100);
      cases.push({ name: c.name, kind: 'lines', req: coreLinesRequest(d, c.s) });
      check(`${c.name}.bin`, linesFile(d, c.s));
    }
    for (const c of DIR_CASES) {
      const d = dataset(rs, c.axes);
      cases.push({ name: c.name, kind: 'dirs', req: coreDirsRequest(d, c.source, c.by) });
      check(`${c.name}.bin`, await dirsFile(d, c.source, c.by));
    }
    // Compared as JSON: a checkout may turn its line ends.
    const p = join(dir, 'cases.json');
    if (update) writeFileSync(p, JSON.stringify(cases, null, 1) + '\n');
    expect(JSON.parse(readFileSync(p, 'utf8'))).toEqual(JSON.parse(JSON.stringify(cases)));
  });
});
