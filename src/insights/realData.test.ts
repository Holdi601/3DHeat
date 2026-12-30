/**
 * "Find what stands out" on real recordings, as the panel runs it: the loader's
 * mapping, the search's own worker code, the panel's sentences. Runs only where
 * a list of files is given, and writes only where it is told to:
 *
 * (INSIGHTS_COLUMNS, a pattern, keeps only those extra columns.)
 *
 *   INSIGHTS_FILES=<text file, one recording a line> INSIGHTS_OUT=<file.json> npx vitest run src/insights/realData.test.ts
 *
 * The report names players and maps: it stays on the computer it was made on.
 */
import { openAsBlob, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { rolldown } from 'rolldown';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { autoMap } from '../data/automap';
import { ingestFiles } from '../data/ingestFiles';
import { tablesOf } from '../data/loader';
import { previewSource } from '../data/sourcePreview';
import type { Dataset } from '../state/types';
import { plainInsight } from '../ui/insights/plain';
import { FULL_SCOPE } from '../volumes/stats';
import { matchesOf } from '../match/matches';
import { runInsights } from './run';

/* eslint-disable no-console */
const LIST = process.env.INSIGHTS_FILES ?? '';
const KEEP = process.env.INSIGHTS_COLUMNS ? new RegExp(process.env.INSIGHTS_COLUMNS, 'i') : null;
const OUT = process.env.INSIGHTS_OUT ?? '';

/** A worker's own bundle run beside the test, messages copied over as between threads. */
class BundledWorker {
  static code = new Map<string, string>();
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: unknown = null;
  private readonly inner: { onmessage: ((e: { data: unknown }) => void) | null; postMessage: (m: unknown) => void };
  private open = true;
  constructor(url: URL | string) {
    const name = String(url).includes('cqb') ? 'cqb/worker.ts' : 'worker.ts';
    this.inner = { onmessage: null, postMessage: (m) => this.pass(m, () => this.onmessage) };
    new Function('self', BundledWorker.code.get(name)!)(this.inner);
  }
  private pass(m: unknown, to: () => ((e: { data: unknown }) => void) | null): void {
    const data = structuredClone(m);
    setImmediate(() => this.open && to()?.({ data }));
  }
  postMessage(m: unknown): void {
    this.pass(m, () => this.inner.onmessage);
  }
  terminate(): void {
    this.open = false;
  }
}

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
  beforeAll(async () => {
    for (const name of ['worker.ts', 'cqb/worker.ts']) {
      // The catalogs Vite's glob brings in are the page's: a worker says nothing.
      const plugins = [{ name: 'no-glob', transform: (code: string) => (code.includes('import.meta.glob') ? code.replace(/import\.meta\.glob(<[^(]*>)?\(/g, '(() => ({}))(') : null) }];
      const b = await rolldown({ input: join(__dirname, name), logLevel: 'silent', plugins, transform: { define: { 'import.meta.env': '({})' } } });
      const { output } = await b.generate({ format: 'iife' });
      BundledWorker.code.set(name, output[0].code);
    }
    vi.stubGlobal('Worker', BundledWorker);
  });
  afterAll(() => vi.unstubAllGlobals());

  it('is found, counted again, and written down', async () => {
    const paths = readFileSync(LIST, 'utf8').split(/\r?\n/).filter(Boolean);
    const ds = await load(paths);
    const t0 = performance.now();
    const r = await runInsights(ds, FULL_SCOPE, null);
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
          files: paths.length,
          rows: ds.count,
          matches: r.dataset.matches,
          ms,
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
  }, 900_000);
});
