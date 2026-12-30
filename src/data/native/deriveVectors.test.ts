/**
 * The columns a load adds, page vs core (FB12-D1), by the shared vector `native/vectors/derive`
 * (made by `native/vectors/make-derive-vectors.mjs`): a jet battle, a shooter's rounds and a
 * strategy game. The page's own build derives Event type, Player or AI, Vehicle class, Target
 * class and the value columns (`canonical.ts`, `cost.ts`); here they are written down with the plan
 * the page gives the core for the same load (`derivePlan.ts`), and the core is held to them in
 * `native/crates/core/tests/derive_vectors.rs`: every row, every category list, every range.
 *
 *   UPDATE_VECTORS=1 npx vitest run src/data/native/deriveVectors.test.ts
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ingestFiles } from '../ingestFiles';
import { deriveProbe, SOURCE_COLUMN, type DeriveProbe } from '../builder';
import { deriveHold, derivePlan, deriveSets, derives, type DeriveMeta } from '../derivePlan';
import { emptyColumnMapping, type ColumnMapping, type Dataset } from '../../state/types';
import { afterBuild, isRefusal, nativeBuildRefusal } from './build';
import { NativeError } from './core';
import { ErrorCode } from './gen/heat3d/v1/heat3d_pb';

const dir = join(__dirname, '..', '..', '..', 'native', 'vectors', 'derive');
const expectedPath = join(dir, 'expected.json');
const update = !!process.env.UPDATE_VECTORS;

const axes = { up: 'y' as const, flipX: false, flipY: false, flipZ: false, scale: 1 };
/** As the ACMI converter's hints map a recording (`tools/acmi-to-parquet.mjs`). */
const tacview: Partial<ColumnMapping> = {
  x: 'X', y: 'Y', z: 'Altitude', time: 'Time', personId: 'Object', teamId: 'Coalition', sessionId: 'Recording',
  extra: ['Type', 'Name', 'Pilot', 'Group', 'Event'],
  extraNumeric: { Type: false, Name: false, Pilot: false, Group: false, Event: false },
  axes: { up: 'z', flipX: false, flipY: true, flipZ: false, scale: 1 },
};
const CASES: Array<{ file: string; mapping: Partial<ColumnMapping> }> = [
  {
    file: 'air.parquet',
    mapping: {
      x: 'x', y: 'y', z: 'z', time: 'time', personId: 'player', teamId: 'team', sessionId: 'match',
      extra: ['event', 'ai', 'kind', 'Vehicle', 'otherVehicle', 'weapon', 'alive', 'fuel', 'throttle', 'afterburner', 'cost_fired_sl', 'earn_sl'],
      extraNumeric: { event: false, ai: false, kind: false, Vehicle: false, otherVehicle: false, weapon: false, alive: true, fuel: true, throttle: true, afterburner: true, cost_fired_sl: true, earn_sl: true },
      axes,
    },
  },
  {
    file: 'shooter.parquet',
    mapping: {
      x: 'x', y: 'y', z: 'z', time: 'time', personId: 'player', teamId: 'team', sessionId: 'match',
      extra: ['event', 'name', 'steamid', 'weapon', 'other', 'damage', 'round', 'equipment', 'cashSpentTotal', 'roundStartEquipment'],
      extraNumeric: { event: false, name: false, steamid: false, weapon: false, other: false, damage: true, round: true, equipment: true, cashSpentTotal: true, roundStartEquipment: true },
      axes,
    },
  },
  {
    file: 'rts.parquet',
    mapping: {
      x: 'x', y: 'y', z: 'z', time: 'time', personId: 'player', sessionId: 'match',
      extra: ['event', 'unit', 'target', 'resource', 'amount'],
      extraNumeric: { event: false, unit: false, target: false, resource: false, amount: true },
      axes,
    },
  },
  { file: 'tacview-old.parquet', mapping: tacview },
  { file: 'tacview-new.parquet', mapping: tacview },
];

afterEach(() => {
  deriveProbe.on = null;
});

/** The page's own build of a case, and what its added columns were worked out from. */
async function load(c: (typeof CASES)[number]): Promise<{ dataset: Dataset; probe: DeriveProbe }> {
  let probe: DeriveProbe | null = null;
  deriveProbe.on = (p) => (probe = p);
  const files = [new File([readFileSync(join(dir, c.file))], c.file)];
  const { dataset } = await ingestFiles({ files, mapping: { ...emptyColumnMapping(), ...c.mapping } as ColumnMapping, columns: [], name: c.file });
  return { dataset: dataset as Dataset, probe: probe! };
}

/** Each set's distinct label combinations, as the core gives them (an index past the labels is the label count). */
function combosOf(p: DeriveProbe, set: string[]): number[][] {
  const cols = set.map((n) => p.cats.find((c) => c.name === n)!);
  const seen = new Map<string, number[]>();
  for (let i = 0; i < p.n; i++) {
    const r = p.order ? p.order[i] : i;
    const k = cols.map((c) => Math.min(c.data[r], c.labels.length));
    seen.set(k.join(','), k);
  }
  return [...seen.values()];
}

function metaOf(p: DeriveProbe): DeriveMeta {
  return { rows: p.n, cats: p.cats.map((c) => ({ name: c.name, labels: c.labels })), nums: p.nums, time: !!p.time, person: !!p.person, session: !!p.session, personLabels: p.personLabels };
}

async function vectorOf(c: (typeof CASES)[number]) {
  const { dataset, probe } = await load(c);
  const meta = metaOf(probe);
  const sets = deriveSets(meta);
  const got = derivePlan(meta, sets.map((s) => combosOf(probe, s)));
  const source = new Set([...(c.mapping.extra ?? []), SOURCE_COLUMN]);
  const added = dataset.attrs.filter((a) => !source.has(a.name));
  return {
    file: c.file,
    mapping: { ...c.mapping },
    hold: deriveHold({ extra: c.mapping.extra ?? [], extraNumeric: c.mapping.extraNumeric ?? {} }),
    rows: dataset.count,
    sets,
    cats: meta.cats,
    plan: got.plan,
    attrs: added.map((a) => ({ name: a.name, numeric: a.kind === 'number', min: a.min, max: a.max, categories: a.categories ?? [], data: Array.from(a.data as ArrayLike<number>) })),
  };
}

describe('derived columns: page vs core (native/vectors/derive)', () => {
  it('every case derives, and the vector on disk is what the page makes now', async () => {
    const cases: Awaited<ReturnType<typeof vectorOf>>[] = [];
    for (const c of CASES) {
      expect(derives({ extra: c.mapping.extra ?? [] })).toBe(true);
      cases.push(await vectorOf(c));
    }
    // What the vectors exercise, so a change that empties them is caught here.
    const names = (f: string) => cases.find((c) => c.file === f)!.attrs.map((a) => a.name);
    expect(names('air.parquet')).toEqual(expect.arrayContaining(['Event type', 'Player or AI', 'Vehicle class', 'Target class', 'cost_fired_usd', 'cost_total_usd', 'net_sl', 'Cost source']));
    expect(names('shooter.parquet')).toEqual(expect.arrayContaining(['Event type', 'Player or AI', 'cost_spent_cs2', 'earn_cs2', 'net_cs2', 'Cost source']));
    expect(names('rts.parquet')).toEqual(expect.arrayContaining(['Event type', 'Vehicle class', 'cost_spent_minerals', 'cost_spent_res', 'earn_res']));
    const air = cases[0].attrs.find((a) => a.name === 'Event type')!;
    expect(air.categories).toEqual(expect.arrayContaining(['launch', 'death', 'other']));
    const shooter = cases[1];
    expect(shooter.cats.find((c) => c.name === 'other')!.labels.length).toBeGreaterThan(4096);
    expect(shooter.plan.value?.victim?.byName?.column).toBe('name');
    expect(shooter.attrs.find((a) => a.name === 'Event type')!.categories).toContain('launch');
    // A Tacview recording whose events the load works out (`acmiEvents.ts`): every kind that stands on a row.
    const old = cases.find((c) => c.file === 'tacview-old.parquet')!;
    expect(old.plan.canonical?.event?.infer).toBeTruthy();
    expect(old.attrs.find((a) => a.name === 'Event type')!.categories).toEqual(
      expect.arrayContaining(['spawn', 'stop', 'takeoff', 'launch', 'hit', 'miss', 'kill', 'death', 'crash', 'eject', 'landing', 'touchdown', 'rearm', 'other']),
    );
    // Each weapon is its launcher's: a player's or the AI's, none left unknown.
    for (const c of [old, cases.find((x) => x.file === 'tacview-new.parquet')!]) {
      expect(c.plan.canonical?.launchers).toBe(true);
      const actor = c.attrs.find((a) => a.name === 'Player or AI')!;
      const cls = c.attrs.find((a) => a.name === 'Vehicle class')!;
      const weapon = cls.categories.indexOf('weapon');
      const of = new Set(actor.data.filter((_, r) => cls.data[r] === weapon).map((v) => actor.categories[v]));
      expect([...of].sort()).toEqual(['ai', 'player']);
    }
    const json = `${JSON.stringify({ note: 'Made by src/data/native/deriveVectors.test.ts (UPDATE_VECTORS=1) from make-derive-vectors.mjs tables.', cases })}\n`;
    if (update || !existsSync(expectedPath)) writeFileSync(expectedPath, json);
    expect(JSON.parse(readFileSync(expectedPath, 'utf8'))).toEqual(JSON.parse(json));
  });

  it('a Tacview recording whose events the load works out is planned for the core, not refused', () => {
    const meta: DeriveMeta = {
      rows: 3,
      cats: [
        { name: 'Event', labels: ['', 'Removed'] },
        { name: 'Type', labels: ['Air+FixedWing', 'Weapon+Missile', 'Ground+Static+Building'] },
        { name: 'Pilot', labels: ['Viper 1-1', ''] },
      ],
      nums: [],
      time: true,
      person: true,
      session: false,
      personLabels: ['a', 'b'],
    };
    const sets = deriveSets(meta);
    const { plan } = derivePlan(meta, sets.map((s) => [s.map(() => 0), s.map(() => 1)]));
    const infer = plan.canonical?.event?.infer;
    expect(infer).toMatchObject({ type: 'Type', removed: 1, sample: [true, false], kinds: [2, 5, 1], fixed: [false, false, true] });
    expect(infer!.told).toMatchObject({ launch: 2, hit: 3, kill: 7, death: 8, crash: 10, eject: 11, spawn: 12, takeoff: 14, landing: 15 });
    expect(plan.canonical?.launchers).toBe(true);
    // A recording with its events written is no second look.
    const written = { ...meta, cats: [{ name: 'Event', labels: ['', 'Removed', 'hit'] }, ...meta.cats.slice(1)] };
    expect(derivePlan(written, deriveSets(written).map((s) => [s.map(() => 0)])).plan.canonical?.event?.infer).toBeNull();
  });

  it('which loads the page builds is decided before the fit check, and nothing falls back after the core built', () => {
    // A Tacview selection (inferred events, pilot-named weapons) builds in the core: `buildsInCore` says so up front.
    const files = [new File([new Uint8Array(4)], 'recording.parquet')];
    const refs = [{ token: 1, member: '' }] as unknown as Parameters<typeof nativeBuildRefusal>[1];
    expect(nativeBuildRefusal(files, refs, { ...emptyColumnMapping(), ...tacview } as ColumnMapping)).toBeNull();
    // A core refusal once the load is built is an error, never a page build against the tab's 12 GB.
    const late = afterBuild(new NativeError(ErrorCode.UNSUPPORTED, 'derived columns: x'));
    expect(isRefusal(late)).toBe(false);
    expect((late as NativeError).code).toBe(ErrorCode.INTERNAL);
    const other = new Error('boom');
    expect(afterBuild(other)).toBe(other);
  });
});
