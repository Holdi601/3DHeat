/**
 * The near misses of a Tacview recording, shared vectors (`native/vectors/nearmiss`): made-up recordings and the rows the
 * page adds to each (`acmiTableNearMisses.ts`), written down in `cases.json`. The native core adds them itself for its heat
 * tiles and is held to the same file (`native/crates/core/tests/nearmiss_vectors.rs`), so the two cannot drift apart.
 *
 *   UPDATE_VECTORS=1 npx vitest run src/data/native/nearMissVectors.test.ts
 *
 * rewrites it after a deliberate change; without it the test checks the page still makes exactly what the file says.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AcmiTable } from '../acmi';
import { parseAcmi } from '../acmiTable';
import { withAcmiNearMisses } from '../acmiTableNearMisses';
import { valueAt } from '../words';

const path = join(__dirname, '..', '..', '..', 'native', 'vectors', 'nearmiss', 'cases.json');

interface Case {
  text: string;
  rows: number;
  columns: string[];
  /** The added rows: their place in the table and every column's value (null: not a number). */
  added: { at: number; values: (string | number | null)[] }[];
  /** The `Object` labels by first appearance: a near miss may stand before the row it takes its words from. */
  objects: string[];
}

/** mulberry32: the same numbers everywhere. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const UNITS = ['Ground+Heavy+Armor+Vehicle+Tank', 'Air+FixedWing', 'Air+Rotorcraft', 'Ground+Light+Human+Infantry', 'Sea+Watercraft+Warship', 'Sea+Watercraft', 'Ground+Static+Building', 'Ground+Static+Aerodrome'];
const SHOTS = ['Projectile+Shell', 'Weapon+Missile', 'Weapon+Bomb', 'Misc+Decoy+Flare'];

/** One made-up fight: two sides and a neutral in a few square kilometres, everything fired at someone and a little off. */
function recording(seed: number): string {
  const rnd = rng(seed);
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
  const deg = 1 / 111_320;
  const lines: [number, string][] = [];
  const spread = seed % 2 ? 300 : 2600;
  const place = (p: number[], att?: number[]) => `T=${(p[0] * deg) / Math.cos((42 * Math.PI) / 180)}|${p[1] * deg}|${p[2]}${att ? `|${att[1]}|${att[2]}|${att[0]}` : ''}`;
  const units = Array.from({ length: 14 }, (_, i) => {
    const type = UNITS[i % UNITS.length];
    const air = type.startsWith('Air') && i !== 9;
    const v = type.includes('Static') || i === 3 ? [0, 0, 0] : [(rnd() - 0.5) * (air ? 300 : 20), (rnd() - 0.5) * (air ? 300 : 20), air ? (rnd() - 0.5) * 10 : 0];
    const side = i === 13 ? 'Color=Grey,Coalition=Neutrals' : i % 2 ? 'Color=Red,Coalition=Enemies' : i === 4 ? 'Coalition=Allies' : 'Color=Blue,Coalition=Allies';
    return { id: `u${i}`, type, side, p: [(rnd() - 0.5) * spread, (rnd() - 0.5) * spread, air ? 400 + rnd() * 600 : 12], v, att: [rnd() * 360, (rnd() - 0.5) * 20, (rnd() - 0.5) * 60], end: i === 6 ? 7 : i === 2 ? 9.5 : 99, plain: i === 3 };
  });
  const at = (u: (typeof units)[number], t: number) => u.p.map((c, k) => c + u.v[k] * t);
  for (const u of units) {
    // One stands still and is written once; the others every half second.
    for (let t = 0; t <= Math.min(u.end, 12); t += 0.5) {
      if (t && u.plain) break;
      lines.push([t, `${u.id},${place(at(u, t), u.type.startsWith('Ground+Static') ? undefined : u.att)}${t ? '' : `,Type=${u.type},Name=Unit-${u.id},Pilot=P-${u.id},${u.side}`}`]);
    }
    if (u.end < 12) lines.push([u.end, `-${u.id}`]);
  }
  for (let n = 0; n < 46; n++) {
    const by = pick(units.slice(0, 13)), goal = pick(units.slice(0, 13));
    const type = n % 23 === 22 ? SHOTS[3] : pick(SHOTS.slice(0, 3));
    const shell = type === SHOTS[0];
    const rounds = shell ? 1 + Math.floor(rnd() * 3) : 1;
    const t0 = 0.5 + Math.floor(rnd() * 28) * 0.25;
    const flight = 0.8 + rnd() * 2.2;
    const off = shell ? 60 : 200;
    const aim = [0, 1, 2].map(() => (rnd() - 0.5) * (rnd() < 0.4 ? 12 : off));
    for (let r = 0; r < rounds; r++) {
      const start = t0 + r * 0.25;
      const a = at(by, start).map((c, k) => c + (k === 2 ? 2 : rnd()));
      const b = at(goal, start + flight).map((c, k) => c + aim[k] + (k === 2 && rnd() < 0.5 ? Math.abs(aim[k]) : 0));
      const v = a.map((c, k) => (b[k] - c) / flight);
      const id = `w${n}x${r}`;
      // Some fly on past the one aimed at, some end there, the end written or not.
      const ends = rnd(), last = rnd() < 0.5 ? flight + rnd() * 1.5 : flight - rnd() * 0.2;
      let s = 0;
      for (; s < last; s += 0.25)
        lines.push([start + s, `${id},${place(a.map((c, k) => c + v[k] * s))}${s ? '' : `,Type=${type},Name=Shot-${n % 5}${n % 7 ? `,${by.side}` : ''}`}`]);
      if (ends < 0.4) lines.push([start + last, `${id},${place(a.map((c, k) => c + v[k] * last))}`]);
      lines.push([ends < 0.4 ? start + last : start + s, `-${id}`]);
    }
  }
  lines.sort((x, y) => x[0] - y[0]);
  const out = ['FileType=text/acmi/tacview', 'FileVersion=2.2', '0,ReferenceTime=2026-01-01T10:00:00Z', '0,ReferenceLongitude=41', '0,ReferenceLatitude=42'];
  let now = -1;
  for (const [t, l] of lines) {
    if (t !== now) out.push(`#${t}`);
    now = t;
    out.push(l);
  }
  return out.join('\n');
}

function caseOf(text: string): Case {
  const t: AcmiTable = withAcmiNearMisses(parseAcmi(text, 'made-up'));
  const column = (name: string) => Array.from({ length: t.rows }, (_, r) => valueAt(t.data[t.columns.indexOf(name)], r));
  const event = column('Event');
  const added: Case['added'] = [];
  for (let r = 0; r < t.rows; r++)
    if (event[r] === 'nearmiss') added.push({ at: r, values: t.data.map((d) => valueAt(d, r)).map((v) => (typeof v === 'number' && !Number.isFinite(v) ? null : v)) });
  return { text, rows: t.rows, columns: t.columns, added, objects: [...new Set(column('Object') as string[])] };
}

describe('the near misses of a Tacview recording, as the core must find them', () => {
  if (process.env.UPDATE_VECTORS) writeFileSync(path, `[\n${[1, 2, 3, 4].map((s) => JSON.stringify(caseOf(recording(s)))).join(',\n')}\n]\n`);
  const cases = JSON.parse(readFileSync(path, 'utf8')) as Case[];
  it('the page makes what the file says', () => {
    for (const c of cases) expect(JSON.parse(JSON.stringify(caseOf(c.text)))).toEqual(c);
  });
  it('the recordings hold every kind of near miss', () => {
    const values = (name: string) => new Set(cases.flatMap((c) => c.added.map((a) => a.values[c.columns.indexOf(name)])));
    expect([...values('missKind')].sort()).toEqual(['beside', 'cover', 'over', 'short', 'under']);
    expect(values('missRole').size).toBe(2);
    expect(values('missCalc').size).toBe(2);
    expect([...values('missLevel')]).toEqual(expect.arrayContaining([0, null]));
    expect(values('other').has('')).toBe(true);
  });
});
