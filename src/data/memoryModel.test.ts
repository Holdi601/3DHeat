import { describe, expect, it } from 'vitest';
import { ingestFiles } from './ingestFiles';
import { bytesPerRow, derivedColumns, DERIVED_FROM, estimateFootprint } from './memory';
import { feedsCanonical } from './canonical';
import { emptyColumnMapping, type ColumnMapping, type Dataset } from '../state/types';

/**
 * The memory model against what a load really holds.
 *
 * The fit check decides how many matches a load takes and whether it says
 * "fits"; an estimate below what the load holds is how a tab dies mid-load
 * (FB12-R4: a load of War Thunder matches). Measured on 20 real matches the
 * dataset held 331 bytes a row against 292 modelled: the columns the load adds
 * (event type, player or AI, vehicle and target class, the value columns) were
 * not counted. This builds a synthetic table of the same shape and checks the
 * steady figure covers every array the dataset keeps, and stays close to it.
 */

const COLUMNS = ['time', 'x', 'y', 'z', 'player', 'team', 'match', 'event', 'ai', 'Vehicle', 'weapon', 'otherVehicle', 'speed', 'kind', 'mission'];
const EVENTS = ['position', 'fire', 'hit', 'kill', 'death', 'damage'];
const VEHICLES = ['us_m1a2_sep_v2', 'germ_leopard_2a6', 'ussr_t_80u', 'uk_challenger_2', 'jp_type_10'];
const WEAPONS = ['120mm_m829a4', '125mm_3bm60', '120mm_dm53', 'mg_7_62'];

function syntheticCsv(rows: number, matchId: number): string {
  const lines = [COLUMNS.join(',')];
  for (let i = 0; i < rows; i++) {
    const p = i % 32;
    lines.push(
      [
        (matchId * 10_000 + i * 0.05).toFixed(2),
        ((i * 7) % 2000).toFixed(1),
        ((i * 13) % 2000).toFixed(1),
        (i % 50).toFixed(1),
        `p${matchId}_${p}`,
        p < 16 ? 'A' : 'B',
        `m${matchId}`,
        EVENTS[i % 7 === 0 ? 1 + (i % 5) : 0],
        p % 3 === 0 ? '1' : '0',
        VEHICLES[p % VEHICLES.length],
        WEAPONS[i % WEAPONS.length],
        i % 11 === 0 ? VEHICLES[(p + 1) % VEHICLES.length] : '',
        (i % 60).toFixed(1),
        p % 4 === 0 ? 'tank' : 'spaa',
        'conquest',
      ].join(','),
    );
  }
  return lines.join('\n');
}

function wtMapping(): ColumnMapping {
  const m = emptyColumnMapping();
  return {
    ...m,
    x: 'x',
    y: 'y',
    z: 'z',
    time: 'time',
    timeUnit: 'seconds',
    personId: 'player',
    teamId: 'team',
    sessionId: 'match',
    extra: ['event', 'ai', 'Vehicle', 'weapon', 'otherVehicle', 'speed', 'kind', 'mission'],
    extraNumeric: { speed: true, ai: false },
  };
}

/** Bytes of every array a dataset keeps per row, whatever its name. */
function heldPerRow(ds: Dataset): number {
  let bytes = 0;
  for (const v of Object.values(ds as unknown as Record<string, unknown>)) if (ArrayBuffer.isView(v) && v.byteLength >= ds.count) bytes += v.byteLength;
  for (const a of ds.attrs) bytes += a.data.byteLength;
  return bytes / ds.count;
}

describe('memory model', () => {
  it('counts the columns a load adds from War Thunder-like columns', () => {
    const m = wtMapping();
    // event type, player or AI, vehicle class, target class, and the value columns.
    expect(derivedColumns(m)).toBe(4 + 9);
    expect(derivedColumns({ ...m, extra: ['speed'] })).toBe(0);
    // A load that already carries the added columns adds none.
    expect(derivedColumns({ ...m, extra: [...m.extra, 'Event type'] })).toBe(0);
  });

  it("names the same columns as canonical.ts's own patterns", () => {
    for (const name of ['event', 'Events', 'event_type', 'Vehicle', 'vehicleName', 'type', 'kind', 'name', 'unit', 'aircraft']) {
      const ours = DERIVED_FROM.event.test(name) || DERIVED_FROM.vehicle.test(name);
      expect(ours, name).toBe(feedsCanonical(name));
    }
  });

  it('steady bytes a row cover what the dataset really holds', async () => {
    const files = [0, 1, 2].map((k) => new File([syntheticCsv(40_000, k)], `match${k}.csv`, { type: 'text/csv' }));
    const m = wtMapping();
    const { dataset } = await ingestFiles({ files, mapping: m, columns: COLUMNS, name: 'synthetic' });
    expect(dataset.count).toBe(120_000);
    const held = heldPerRow(dataset);
    const model = bytesPerRow(m, files.length).steady;
    // Never under: an under-estimate is a crashed tab.
    expect(held).toBeLessThanOrEqual(model);
    // And over by no more than the added columns' allowance (they are added only where they say
    // something; real War Thunder names add all 13): every byte over is a match left out (FB12-D2).
    expect(held).toBeGreaterThanOrEqual(model - derivedColumns(m) * 4);
    const fp = estimateFootprint(m, dataset.count, files.length);
    expect(fp.steadyBytes).toBeGreaterThanOrEqual(held * dataset.count);
  }, 60_000);
});
