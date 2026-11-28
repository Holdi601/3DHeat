/**
 * Measuring the detector on real matches (skipped unless SUS_VIEWS and SUS_TABLES name folders): every
 * `<map>/<match>.view.parquet` under SUS_VIEWS with its `<map>/<match>.parquet` under SUS_TABLES is analysed and
 * scored together; the report (per signal, the ranking, false alarms at the usual thresholds) is written to
 * SUS_OUT. Run: SUS_VIEWS=... SUS_TABLES=... SUS_OUT=report.json npx vitest run src/suspicion/measure.test.ts
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { analyseMatch, ANALYSIS_VERSION, onlyPlayer, type MatchResult } from './analyse';
import { inject, type HelpKind } from './inject';
import { cs2Game } from './games/cs2';
import { scoreAll } from './score';

const VIEWS = process.env.SUS_VIEWS;
const TABLES = process.env.SUS_TABLES;
const OUT = process.env.SUS_OUT;
const LIMIT = Number(process.env.SUS_LIMIT ?? 1e9);
const INJECT = !!process.env.SUS_INJECT;
/** A folder to keep analysed matches in between runs (when only the scoring changed). */
const CACHE = process.env.SUS_CACHE;
/** `i/n`: only every n-th match from the i-th (to fill the cache in several processes), and no scoring. */
const SHARD = process.env.SUS_SHARD?.split('/').map(Number);
const KINDS: HelpKind[] = ['snap', 'smooth', 'trigger', 'wall'];

function filesUnder(dir: string, suffix: string): string[] {
  const out: string[] = [];
  for (const d of readdirSync(dir)) {
    const p = join(dir, d);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p, suffix));
    else if (p.endsWith(suffix)) out.push(p);
  }
  return out;
}

const asFile = (p: string) => new File([readFileSync(p)], p.split(/[\\/]/).pop()!);

describe.skipIf(!VIEWS || !TABLES)('suspicion on real matches', () => {
  it('analyses and scores', async () => {
    const results: MatchResult[] = [];
    const timing: Record<string, number> = {};
    for (const [index, v] of filesUnder(VIEWS!, '.view.parquet').slice(0, LIMIT).entries()) {
      if (SHARD && index % SHARD[1] !== SHARD[0]) continue;
      const stem = v.split(/[\\/]/).pop()!.replace(/\.view\.parquet$/, '');
      const map = v.split(/[\\/]/).slice(-2, -1)[0];
      const table = join(TABLES!, map, `${stem}.parquet`);
      if (!existsSync(table)) continue;
      const t0 = Date.now();
      const cacheFile = CACHE ? join(CACHE, `${stem}.v${ANALYSIS_VERSION}${INJECT ? '.inj' : ''}.bin`) : '';
      if (cacheFile && existsSync(cacheFile)) {
        results.push(...(deserialize(readFileSync(cacheFile)) as MatchResult[]));
        continue;
      }
      const input = await cs2Game.load([asFile(table), asFile(v)]);
      const t1 = Date.now();
      const r = analyseMatch(input);
      timing[stem] = Date.now() - t0;
      const mine: MatchResult[] = [r];
      if (INJECT) {
        // A helped copy of one player per match, a different kind each time.
        const n = index + 1;
        const kind = KINDS[n % KINDS.length];
        const who = input.tracks[n % input.tracks.length].player;
        mine.push(onlyPlayer(analyseMatch(inject(input, who, kind, n)), who));
      }
      results.push(...mine);
      if (cacheFile) writeFileSync(cacheFile, serialize(mine));
      console.log(`${stem}: read ${t1 - t0} ms, analysed ${Date.now() - t1} ms, ${r.blocks.map((b) => `${b.id} ${b.value.length}`).join(', ')}`);
    }
    expect(results.length).toBeGreaterThan(0);
    if (SHARD) return;
    const cleanResults = results.filter((r) => !r.match.endsWith('(test)'));
    const s = scoreAll(cleanResults);
    // Each helped copy against the clean matches alone, so that no helper is part of another's baseline.
    const helpedVerdicts = results.filter((r) => r.match.endsWith('(test)')).map((r) => scoreAll([...cleanResults, r]).players.find((p) => p.key.endsWith('#help'))!).filter(Boolean);
    const players = [...s.players, ...helpedVerdicts].sort((a, b) => b.likelihood - a.likelihood).map((p) => ({ name: p.name, key: p.key.slice(-4), matches: p.matches.length, likelihood: Math.round(p.likelihood * 1000) / 10, llr: Math.round(p.llr * 100) / 100, signals: Object.fromEntries(Object.entries(p.signals).filter(([, v]) => v.llr > 0).map(([k, v]) => [k, Math.round(v.llr * 100) / 100])), attention: p.signals.attention, top: p.top.slice(0, 5).map((t) => ({ signal: t.signal, match: t.match, t0: Math.round(t.t0 * 10) / 10, value: Math.round(t.value * 1000) / 1000, p: t.pLegit, llr: Math.round(t.llr * 100) / 100, facts: t.facts })) }));
    const clean = s.players.filter((p) => !p.key.includes('#'));
    const helped = helpedVerdicts;
    const at = (list: typeof clean, x: number) => list.filter((p) => p.likelihood >= x).length / Math.max(1, list.length);
    const rates = (list: typeof clean) => ({ n: list.length, over10: at(list, 0.1), over25: at(list, 0.25), over50: at(list, 0.5), over90: at(list, 0.9) });
    const byKind = Object.fromEntries(KINDS.map((k) => [k, rates(helped.filter((p) => p.name.includes(`test: ${k}`)))]));
    const report = { phi: s.phi, matches: s.matches, players: clean.length, falseAlarms: rates(clean), found: INJECT ? { all: rates(helped), ...byKind } : null, signals: s.signals, timing, ranking: players.filter((p) => !p.key.includes('#ign')) };
    if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
    console.log(JSON.stringify(report.falseAlarms), JSON.stringify(players.slice(0, 8), null, 1).slice(0, 4000));
  }, 3_600_000);
});
