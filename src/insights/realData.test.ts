/**
 * "Find what stands out" on real recordings, as the panel runs it: the loader's
 * mapping, the search's own worker code, the panel's sentences. Runs only where
 * a list of files is given, and writes only where it is told to:
 *
 * (INSIGHTS_COLUMNS, a pattern, keeps only those extra columns. INSIGHTS_OVERLAY=1 looks at the matches laid over
 * each other, as the players' view has them.)
 *
 *   INSIGHTS_FILES=<text file, one recording a line> INSIGHTS_OUT=<file.json> npx vitest run src/insights/realData.test.ts
 *
 * The report names players and maps: it stays on the computer it was made on.
 */
import { openAsBlob, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { describe, expect, it } from 'vitest';
import { autoMap } from '../data/automap';
import { ingestFiles } from '../data/ingestFiles';
import { tablesOf } from '../data/loader';
import { previewSource } from '../data/sourcePreview';
import type { Dataset } from '../state/types';
import { plainInsight } from '../ui/insights/plain';
import { FULL_SCOPE } from '../volumes/stats';
import { matchesOf } from '../match/matches';
import { buildOverlay } from '../match/overlay';
import { runInsights } from './run';
import { SEARCH_WORKERS, withThreads } from './threads.testkit';

/* eslint-disable no-console */
const LIST = process.env.INSIGHTS_FILES ?? '';
const KEEP = process.env.INSIGHTS_COLUMNS ? new RegExp(process.env.INSIGHTS_COLUMNS, 'i') : null;
const OUT = process.env.INSIGHTS_OUT ?? '';

async function load(paths: string[]): Promise<Dataset> {
  const picked = await Promise.all(paths.map(async (p) => new File([await openAsBlob(p)], basename(p))));
  const files = await tablesOf(picked);
  const p = await previewSource(files[0]);
  const mapping = autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, logicalTypes: p.logicalTypes, hints: p.hints, constant: p.constant, fileCount: files.length });
  // A game with a hundred columns and a hundred matches: only what the search reads.
  if (KEEP) mapping.extra = mapping.extra.filter((c) => KEEP.test(c));
  const { dataset, failures } = await ingestFiles({ files, mapping, columns: p.columns, name: 'recordings' });
  for (const f of failures) console.warn('not read:', f.reason);
  return dataset;
}

describe.skipIf(!LIST || !OUT)('what stands out in the recordings given', () => {
  it('is found, counted again, and written down', async () => {
    const paths = readFileSync(LIST, 'utf8').split(/\r?\n/).filter(Boolean);
    const loaded = await load(paths);
    const ds = process.env.INSIGHTS_OVERLAY ? buildOverlay(loaded, { groups: null, colour: 'team', only: null })! : loaded;
    // The search's own threads, not the loader's.
    const undo = await withThreads(SEARCH_WORKERS);
    try {
      await look(ds, paths.length);
    } finally {
      undo();
    }
  }, 900_000);
});

async function look(ds: Dataset, files: number): Promise<void> {
  const t0 = performance.now();
  /** When how many findings were there, and which parts had run. */
  const seen: { ms: number; found: number; kinds: string[]; said: string[] }[] = [];
  let peak = 0;
  const watch = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 100);
  const before = process.memoryUsage().rss;
  const r = await runInsights(ds, FULL_SCOPE, null, { onPartial: (q) => seen.push({ ms: Math.round(performance.now() - t0), found: q.insights.length, kinds: [...new Set(q.insights.map((i) => i.detector))], said: q.insights.map((i) => plainInsight(i, q, false).what) }) });
  clearInterval(watch);
  const ms = Math.round(performance.now() - t0);
  const said = r.insights.map((i) => ({
    kind: i.kind,
    ...plainInsight(i, r, false),
    place: i.place,
    time: i.time,
    team: i.subject.team,
    params: i.sentence.params,
    confidence: i.confidence,
    effect: i.effect,
    spread: i.spread,
    evidence: i.evidence,
    filters: i.filters,
    usefulness: i.usefulness,
  }));
  writeFileSync(
    OUT,
    JSON.stringify(
      {
        files,
        rows: ds.count,
        matches: r.dataset.matches,
        ms,
        seen,
        megabytes: { before: Math.round(before / 1e6), peak: Math.round(peak / 1e6) },
        said,
        detectors: r.detectors,
        columns: {
          via: matchesOf(ds).via,
          set: matchesOf(ds).entries.length,
          session: ds.roleColumns,
          sessions: ds.sessionLabels.length,
          teams: ds.teamLabels,
          attrs: ds.attrs.map((a) => `${a.name}:${a.categories?.length ?? 'n'}`),
        },
        dropped: r.dropped,
        rejected: r.rejected,
      },
      null,
      1,
    ),
  );
  expect(ds.count).toBeGreaterThan(0);
}
