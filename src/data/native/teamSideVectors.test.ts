/**
 * Team sides on the core's loads, by the shared vector `native/vectors/teamsides` (made by
 * `native/vectors/make-teamside-vectors.mjs`): matches with and without the converters' `mapSide` /
 * `mapSideFrom` columns, swapped spawns, declared sides, rounds and a diagonal spawn line that the
 * rule of 716c19d6 holds north. The page lines the teams up (`data/teamSides.ts`) and is the one
 * source of the sides: the core packs its chunks by the page's team map and splits heat tiles by its
 * side table. What the page makes is written down in `expected.json`; the core is held to it in
 * `native/crates/core/tests/teamside_vectors.rs` (the chunks' groups, `teamRaw` and `mapSide` as
 * filter columns, a tile pyramid split by the table).
 *
 *   UPDATE_VECTORS=1 npx vitest run src/data/native/teamSideVectors.test.ts
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ingestFiles } from '../ingestFiles';
import { emptyColumnMapping, type AttributeColumn, type ColumnMapping, type Dataset } from '../../state/types';
import { applySideTable, lineUpColumns, MAP_SIDE, MAP_SIDE_FROM, sideTableOf, teamMapOf, withTeamSides, type TeamMapSpec } from '../teamSides';
import { onDemandEligible } from '../columnSource';

const dir = join(__dirname, '..', '..', '..', 'native', 'vectors', 'teamsides');
const file = join(dir, 'sides.parquet');
const expectedPath = join(dir, 'expected.json');
const update = !!process.env.UPDATE_VECTORS;

const mapping = {
  x: 'x',
  y: 'y',
  z: 'z',
  time: 'time',
  personId: 'player',
  teamId: 'team',
  sessionId: 'match',
  extra: ['round', MAP_SIDE, MAP_SIDE_FROM],
  extraNumeric: { round: true, [MAP_SIDE]: true, [MAP_SIDE_FROM]: false },
  axes: { up: 'y', flipX: false, flipY: false, flipZ: false, scale: 1 },
} satisfies Partial<ColumnMapping>;

async function load(m: Partial<ColumnMapping> = mapping): Promise<Dataset> {
  const files = [new File([readFileSync(file)], 'sides.parquet')];
  const { dataset } = await ingestFiles({ files, mapping: { ...emptyColumnMapping(), ...m } as ColumnMapping, columns: [], name: 'sides' });
  return dataset as Dataset;
}

/** Each person's first row and every `k`-th after it, as the core thins the page's copy of a large load. */
function thinned(d: Dataset, k: number): Dataset {
  const seen = new Uint32Array(d.personLabels.length);
  const keep: number[] = [];
  for (let r = 0; r < d.count; r++) if (seen[d.personId![r]]++ % k === 0) keep.push(r);
  const pick = <T extends ArrayLike<number>>(a: T): T => {
    const C = a.constructor as new (n: number) => T & { [i: number]: number };
    const o = new C(keep.length);
    keep.forEach((r, i) => (o[i] = a[r]));
    return o;
  };
  const out: Record<string, unknown> = { ...d, count: keep.length };
  for (const [key, v] of Object.entries(d)) if (ArrayBuffer.isView(v) && (v as unknown as ArrayLike<number>).length === d.count) out[key] = pick(v as unknown as Float32Array);
  out.attrs = d.attrs.map((a): AttributeColumn => ({ ...a, data: pick(a.data) }));
  return out as unknown as Dataset;
}

/** A row's team by a team map, as the core's `TeamMap::shown` gives it. */
function shownBy(spec: TeamMapSpec, d: Dataset, raw: Uint16Array, r: number): number {
  const col = spec.roundColumn ? d.attrs.find((a) => a.name === spec.roundColumn)! : null;
  const v = col ? Number(col.data[r]) : NaN;
  const round = Number.isFinite(v) ? Math.round(v) + 1 : 0;
  const part = spec.parts.find((p) => p.session === d.sessionId![r] && p.round === round);
  return (part ? part.teams : spec.fallback)[raw[r]] ?? raw[r];
}

/** The lined-up side label of each (match, raw team) pair, read off the rows. */
function sidesOf(d: Dataset, lined: Dataset): Record<string, string[]> {
  const out: Record<string, Set<string>> = {};
  for (let r = 0; r < d.count; r++) {
    const k = `${d.sessionLabels[d.sessionId![r]].slice(0, 22)} ${d.teamLabels[d.teamId![r]]}`;
    (out[k] ??= new Set()).add(lined.teamLabels[lined.teamId![r]]);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v].sort()]));
}

describe('team sides on the core’s loads (shared vector)', () => {
  it('is on disk', () => {
    expect(existsSync(file), 'run: node native/vectors/make-teamside-vectors.mjs').toBe(true);
  });

  it.skipIf(!existsSync(file))('lines teams up by the converter’s columns, the own rule where a match has none', async () => {
    const d = await load();
    const lined = withTeamSides(d, true)!.dataset;
    const m = 'synth_ridge_2026-01-0';
    expect(sidesOf(d, lined)).toEqual({
      // By spawn: the south-east team is side 1 (the diagonal is held north); a third team kept.
      [`${m}1 alpha`]: ['2'],
      [`${m}1 bravo`]: ['1'],
      [`${m}1 gamma`]: ['gamma'],
      [`${m}2 alpha`]: ['1'],
      [`${m}2 bravo`]: ['2'],
      // No columns: the page's own rule gives the same (side 1 south-east; the old rule said west: alpha).
      [`${m}3 alpha`]: ['2'],
      [`${m}3 bravo`]: ['1'],
      // Declared against the spawns: the columns win.
      [`${m}4 alpha`]: ['1'],
      [`${m}4 bravo`]: ['2'],
      // Ends changed at half time: each round its own sides.
      [`${m}5 alpha`]: ['1', '2'],
      [`${m}5 bravo`]: ['1', '2'],
    });
    // Without the columns the declared match goes by its spawns.
    const bare = await load({ ...mapping, extra: ['round'], extraNumeric: { round: true } });
    expect(sidesOf(bare, withTeamSides(bare, true)!.dataset)[`${m}4 alpha`]).toEqual(['2']);
  });

  it.skipIf(!existsSync(file))('hands the core one team map and one side table, the same from a thinned copy', async () => {
    const d = await load();
    const lined = withTeamSides(d, true)!.dataset;
    const spec = teamMapOf(lined)!;
    const raw = d.teamId!;
    for (let r = 0; r < d.count; r++) expect(shownBy(spec, d, raw, r)).toBe(lined.teamId![r]);
    // The core's page copy of a large load: each unit's every k-th row and its first.
    for (const k of [2, 5]) {
      const t = thinned(d, k);
      expect(teamMapOf(withTeamSides(t, true)!.dataset)).toEqual(spec);
      expect(sideTableOf(t)).toEqual(sideTableOf(d));
    }
    // The tile pyramid's table lines rows up as the dataset does.
    const table = sideTableOf(d)!;
    const copy = { ...d, teamId: raw.slice(), teamLabels: [...d.teamLabels] };
    applySideTable(copy, table);
    for (let r = 0; r < d.count; r++) expect(copy.teamLabels[copy.teamId[r]]).toBe(lined.teamLabels[lined.teamId![r]]);

    const side = d.attrs.find((a) => a.name === MAP_SIDE)!;
    const count: Record<string, number> = {};
    for (let r = 0; r < d.count; r++) {
      const l = lined.teamLabels[lined.teamId![r]];
      const key = l === '1' || l === '2' ? l : 'other';
      count[key] = (count[key] ?? 0) + 1;
    }
    const got = {
      file: 'sides.parquet',
      mapping,
      teamLabels: d.teamLabels,
      sessionLabels: d.sessionLabels,
      linedLabels: lined.teamLabels,
      raw: Array.from(raw),
      lined: Array.from(lined.teamId!),
      mapSide: Array.from(side.data, (v) => (Number.isFinite(v) ? v : null)),
      teamMap: spec,
      sideTable: table,
      sideRows: count,
    };
    if (update || !existsSync(expectedPath)) {
      writeFileSync(expectedPath, JSON.stringify(got) + '\n');
      return;
    }
    expect(JSON.parse(JSON.stringify(got))).toEqual(JSON.parse(readFileSync(expectedPath, 'utf8')));
  });

  it('reads the map side columns with every load that lines up: never left for later, in the tiles’ sample too', () => {
    expect(onDemandEligible(MAP_SIDE)).toBe(false);
    expect(onDemandEligible(MAP_SIDE_FROM)).toBe(false);
    expect(onDemandEligible('speed')).toBe(true);
    const cols = ['x', 'y', 'round', 'team', MAP_SIDE, MAP_SIDE_FROM, 'speed'];
    expect(lineUpColumns(cols, { [MAP_SIDE]: true, [MAP_SIDE_FROM]: true })).toEqual({
      extra: ['round', MAP_SIDE, MAP_SIDE_FROM],
      extraNumeric: { round: true, [MAP_SIDE]: true, [MAP_SIDE_FROM]: false },
    });
    expect(lineUpColumns(['x', 'roundNumber'])).toEqual({ extra: ['roundNumber'], extraNumeric: { roundNumber: true } });
  });
});
