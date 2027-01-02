/**
 * What went off in recordings of one's own, counted by device: its reach, where that is from, how many were caught.
 * Runs only where files are given (and a levels folder, for the games' own radii):
 *
 *   EFFECT_FILES="a.3dheat;b.parquet" HEAT3D_LEVELS=<levels> npx vitest run src/data/effectZones.real.test.ts
 *
 * With EFFECT_TIMES=1 also when each went off (seconds), the ones that caught somebody first.
 *
 * What it prints names players and maps: it stays on the computer it was made on.
 */
import { existsSync, openAsBlob, readdirSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { describe, it } from 'vitest';
import { catalogDevices, catalogIndexItem } from '../figures/packIndexFiles';
import { installUnitCatalogs, type CatalogUnit } from '../figures/unitcatalog';
import type { Dataset } from '../state/types';
import { autoMap } from './automap';
import { effectUnits, effectZones, hasEffectZones } from './effectZones';
import { ingestFiles } from './ingestFiles';
import { tablesOf } from './loader';
import { previewSource } from './sourcePreview';

/* eslint-disable no-console */
const FILES = (process.env.EFFECT_FILES ?? '').split(';').filter(Boolean);
const LEVELS = process.env.HEAT3D_LEVELS ?? '';

async function load(path: string): Promise<Dataset> {
  const files = await tablesOf([new File([await openAsBlob(path)], basename(path))]);
  const p = await previewSource(files[0]);
  const mapping = autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, logicalTypes: p.logicalTypes, hints: p.hints, constant: p.constant, fileCount: 1 });
  return (await ingestFiles({ files, mapping, columns: p.columns, name: 'recording' })).dataset;
}

describe.skipIf(!FILES.length)('what went off in the recordings given', () => {
  it.each(FILES)('%s', async (path) => {
    const games = !LEVELS ? [] : readdirSync(LEVELS).filter((g) => existsSync(`${LEVELS}/${g}/catalog.json`)).map((g) => {
      const doc = JSON.parse(readFileSync(`${LEVELS}/${g}/catalog.json`, 'utf8')) as { game?: string; items: Record<string, unknown>[] };
      return { game: doc.game ?? g, items: doc.items.map((i) => catalogIndexItem(i)).filter((i): i is CatalogUnit => i !== null), devices: catalogDevices(doc.items) ?? undefined };
    });
    installUnitCatalogs({ version: 1, games });
    const d = await load(path);
    const t0 = performance.now();
    const z = effectZones(d);
    const ms = performance.now() - t0;
    const by = new Map<string, { zones: number; count: number; caught: Map<string, number>; paths: number; e: (typeof z.list)[number]['device'] }>();
    for (const q of z.list) {
      const key = `${q.device.kind} ${q.device.name || `${q.device.mm} mm`}`;
      const b = by.get(key) ?? by.set(key, { zones: 0, count: 0, caught: new Map(), paths: 0, e: q.device }).get(key)!;
      b.zones++;
      b.count += q.count;
      if (q.path) b.paths++;
      for (const c of q.caught) for (const w of c.does) b.caught.set(w, (b.caught.get(w) ?? 0) + 1);
    }
    console.log(`${basename(path)}: game ${d.axes?.game}, ${d.count} rows, ${z.list.length} zones in ${ms.toFixed(0)} ms, switch ${hasEffectZones(d)}, units/m ${effectUnits(d)}, longest ${z.longest.toFixed(1)} s, ahead ${z.ahead.toFixed(1)} s`);
    for (const [k, b] of by) console.log(`  ${k}: ${b.count} in ${b.zones} zones, r ${b.e.radius.toFixed(1)}/${b.e.inner.toFixed(1)} m (${b.e.source}), ${b.e.seconds} s, ways ${b.paths}, caught ${[...b.caught].map(([w, n]) => `${w} ${n}`).join(', ') || 'none'}`);
    if (process.env.EFFECT_TIMES) {
      for (const k of by.keys()) console.log(`  ${k} at ${z.list.filter((q) => `${q.device.kind} ${q.device.name || `${q.device.mm} mm`}` === k).sort((a, b) => b.caught.length + +!!b.path - a.caught.length - +!!a.path).slice(0, 12).map((q) => `${q.t.toFixed(1)}${q.caught.length ? `(${q.caught.length})` : ''}`).join(' ')}`);
    }
  }, 900_000);
});
