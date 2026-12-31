/**
 * The search over rows the app's core holds against the page's own, on real recordings: every finding, what was left
 * out, and every number the findings come from. Runs only where a list of files and the core's program are given:
 *
 *   HEAT3D_SEARCH_SERVE=<serve.exe> INSIGHTS_FILES=<text file, one recording a line> INSIGHTS_OUT=<file.json> npx vitest run src/insights/core/realCore.test.ts
 *
 * The report says how much differs and where, no names; the two reports themselves (`.page`, `.core`) stay on the
 * computer they were made on.
 */
import { openAsBlob, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { describe, expect, it } from 'vitest';
import { autoMap } from '../../data/automap';
import { ingestFiles } from '../../data/ingestFiles';
import { tablesOf } from '../../data/loader';
import { previewSource } from '../../data/sourcePreview';
import type { Dataset } from '../../state/types';
import { FULL_SCOPE } from '../../volumes/stats';
import { searchAway } from '../away/run';
import { SEARCH_WORKERS, withThreads } from '../threads.testkit';
import type { InsightReport } from '../types';
import { coreCounts } from './few';
import { asNative, serve, SERVE, written } from './serve.testkit';

const LIST = process.env.INSIGHTS_FILES ?? '';
const OUT = process.env.INSIGHTS_OUT ?? '';

async function load(paths: string[]): Promise<Dataset> {
  const files = await tablesOf(await Promise.all(paths.map(async (p) => new File([await openAsBlob(p)], basename(p)))));
  const p = await previewSource(files[0]);
  const mapping = autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, logicalTypes: p.logicalTypes, hints: p.hints, constant: p.constant, fileCount: files.length });
  return (await ingestFiles({ files, mapping, columns: p.columns, name: 'recordings' })).dataset;
}

const said = (r: InsightReport) => JSON.parse(JSON.stringify({ dataset: r.dataset, insights: r.insights, dropped: r.dropped, rejected: r.rejected, detectors: r.detectors.map(({ ms: _, ...d }) => d), baseline: r.baseline, values: r.values, lens: r.lens }));

/** Where two answers differ: the paths, and how far numbers are apart. */
export function apart(a: unknown, b: unknown, at = '', out: string[] = []): string[] {
  if (Object.is(a, b) || out.length > 200) return out;
  if (typeof a === 'object' && typeof b === 'object' && a && b) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) apart((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`, out);
  } else if (typeof a === 'number' && typeof b === 'number') out.push(`${at}: ${a} / ${b}`);
  else out.push(`${at}: ${typeof a} / ${typeof b}`);
  return out;
}

describe.skipIf(!LIST || !OUT || !SERVE)('the search over real recordings the core holds', () => {
  it('finds what the page finds', async () => {
    const ds = await load(readFileSync(LIST, 'utf8').split(/\r?\n/).filter(Boolean));
    const undo = await withThreads(SEARCH_WORKERS);
    const opts = { pick: { filters: [], session: -1 } };
    const at = written(ds, process.env.INSIGHTS_TEMP);
    try {
      let t0 = performance.now();
      let first = 0;
      const page = await searchAway(ds, FULL_SCOPE, null, opts);
      const pageMs = Math.round(performance.now() - t0);
      const core = asNative(ds);
      expect(coreCounts(core)).toBe(true);
      const s = serve(at);
      t0 = performance.now();
      const counted = await searchAway(core, FULL_SCOPE, null, { ...opts, onPartial: () => (first ||= Math.round(performance.now() - t0)) }, s);
      const [a, b] = [said(page), said(counted)];
      writeFileSync(`${OUT}.page`, JSON.stringify(a));
      writeFileSync(`${OUT}.core`, JSON.stringify(b));
      const diff = apart(a, b);
      writeFileSync(OUT, JSON.stringify({ rows: ds.count, findings: a.insights.length, pageMs, coreMs: Math.round(performance.now() - t0), first, took: s.took, coreMB: s.peak, few: s.few, apart: diff.length, diff: diff.slice(0, 60) }, null, 1));
    } finally {
      undo();
      at.done();
    }
  });
});
