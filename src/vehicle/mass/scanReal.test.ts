/**
 * The vehicle-hit scan over a real set, without a browser (docs/vehicle-hits.md#speed): the same
 * `scanFile` the page's readers run, over the files `VHITS_REAL_LIST` lists (a path a line; a local
 * set, never committed), `VHITS_REAL_JOBS` at a time (default 8). Prints files a second, hits, the
 * store's bytes and the process's peak memory; fails when a file in a hundred cannot be read, when
 * no hit is found, or when the hits' columns would not fit the analysis's memory ceiling.
 * `VHITS_REAL_LOG=<file>` also writes the progress lines there as they come. Skipped without the list.
 *
 *   VHITS_REAL_LIST=list.txt npx vitest run src/vehicle/mass/scanReal.test.ts
 */
import { describe, expect, it } from 'vitest';
import { appendFileSync, openAsBlob, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { scanFile } from './scan';
import { HitStore } from './store';

const LIST = process.env.VHITS_REAL_LIST ?? '';
const JOBS = Number(process.env.VHITS_REAL_JOBS ?? 8) || 8;
const LIMIT = Number(process.env.VHITS_REAL_LIMIT ?? 0) || Infinity;
/** The analysis's memory ceiling (`loadHits`: half the RAM budget, at most 3.5 GB). */
const CEILING = 3.5 * 1024 ** 3;
const LOG = process.env.VHITS_REAL_LOG ?? '';
const say = (line: string) => {
  console.log(line);
  if (LOG) appendFileSync(LOG, `${line}\n`);
};

/**
 * The file as a picker hands it over: read lazily. Node reads a network share's file in small parts,
 * each opening it again (minutes a match), so the list should name files on a local disk.
 */
async function fileOf(p: string): Promise<File> {
  return new File([await openAsBlob(p)], path.basename(p), { lastModified: statSync(p).mtimeMs });
}

describe.skipIf(!LIST)('vehicle-hit scan over a real set', () => {
  it('reads every file, keeps the hits within the ceiling', async () => {
    const files = readFileSync(LIST, 'utf8').split(/\r?\n/).filter(Boolean).slice(0, LIMIT);
    const store = new HitStore();
    let next = 0, failed = 0, empty = 0, rows = 0, kept = 0, peak = 0, lastErr = '';
    const t0 = performance.now();
    let lastLog = t0;
    const work = async () => {
      for (;;) {
        const i = next++;
        if (i >= files.length) return;
        try {
          const b = await scanFile(await fileOf(files[i]), i, null, { pose: true });
          if (!b) empty++;
          else {
            store.add(b);
            store.deriveFlights();
            rows += b.rows;
            kept += b.kept;
          }
        } catch (e) {
          failed++;
          lastErr = `${files[i]}: ${e instanceof Error ? e.message : e}`;
        }
        peak = Math.max(peak, process.memoryUsage().rss);
        const now = performance.now();
        if (now - lastLog > 30_000) {
          lastLog = now;
          say(`${i + 1}/${files.length} files, ${store.n} hits, ${((now - t0) / 1000).toFixed(0)} s, ${((i + 1) / ((now - t0) / 1000)).toFixed(1)} files/s, rss peak ${(peak / 2 ** 30).toFixed(2)} GB`);
        }
      }
    };
    await Promise.all(Array.from({ length: JOBS }, work));
    const s = (performance.now() - t0) / 1000;
    say(`DONE ${files.length} files in ${s.toFixed(0)} s (${(files.length / s).toFixed(1)} files/s); ${store.n} hits from ${kept} of ${rows} rows; ${empty} without hits, ${failed} failed${lastErr ? ` (last: ${lastErr})` : ''}; store ${(store.bytes() / 2 ** 20).toFixed(0)} MB; rss peak ${(peak / 2 ** 30).toFixed(2)} GB`);
    expect(failed).toBeLessThanOrEqual(Math.floor(files.length / 100));
    expect(store.n).toBeGreaterThan(0);
    expect(store.bytes()).toBeLessThan(CEILING);
  }, 24 * 3600_000);
});
