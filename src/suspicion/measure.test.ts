/**
 * Measuring the detector on real matches (skipped unless SUS_VIEWS and SUS_TABLES name folders): every
 * `<map>/<match>.view.parquet` under SUS_VIEWS with its `<map>/<match>.parquet` under SUS_TABLES is analysed and
 * scored together; the report (per signal, the ranking, false alarms at the usual thresholds, helpers found) is
 * written to SUS_OUT. Run: SUS_VIEWS=... SUS_TABLES=... SUS_OUT=report.json npx vitest run src/suspicion/measure.test.ts
 *
 * - SUS_INJECT=1: one made-up helper per match (a different kind each time), scored against the clean matches.
 * - SUS_MULTI=n: also n players per kind, chosen among those with the most matches, helped in EVERY match of
 *   theirs (the same kind), and scored over all of them: what adding up evidence across matches finds.
 * - SUS_CACHE: a folder for analysed matches between runs; SUS_SHARD=i/n analyses every n-th match only (no
 *   scoring), to fill the cache in several processes. With SUS_MULTI the shards need the plan first:
 *   SUS_PLAN=1 writes it into the cache folder. SUS_BATCH=n scores n helpers together (faster, a little bias).
 */

import { existsSync, openAsBlob, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { analyseMatch, ANALYSIS_VERSION, onlyPlayer, type MatchResult } from './analyse';
import { inject, type HelpKind } from './inject';
import { cs2Game } from './games/cs2';
import { parseViewMeta } from './games/cs2/read';
import { tableMeta } from '../person/table';
import { scoreAll } from './score';
import type { PlayerVerdict } from './types';

const VIEWS = process.env.SUS_VIEWS;
const TABLES = process.env.SUS_TABLES;
const OUT = process.env.SUS_OUT;
const LIMIT = Number(process.env.SUS_LIMIT ?? 1e9);
const INJECT = !!process.env.SUS_INJECT;
const MULTI = Number(process.env.SUS_MULTI ?? 0);
const CACHE = process.env.SUS_CACHE;
const PLAN = !!process.env.SUS_PLAN;
const SHARD = process.env.SUS_SHARD?.split('/').map(Number);
const BATCH = Number(process.env.SUS_BATCH ?? 1);
const KINDS: HelpKind[] = ['snap', 'smooth', 'trigger', 'wall', 'backtrack', 'strafe', 'macro'];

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

interface Plan {
  /** Per kind: the steam ids helped in all their matches. */
  multi: Record<string, string[]>;
}

function matchesOf(): { view: string; table: string; stem: string }[] {
  const out: { view: string; table: string; stem: string }[] = [];
  for (const v of filesUnder(VIEWS!, '.view.parquet').sort().slice(0, LIMIT)) {
    const stem = v.split(/[\\/]/).pop()!.replace(/\.view\.parquet$/, '');
    const map = v.split(/[\\/]/).slice(-2, -1)[0];
    const table = join(TABLES!, map, `${stem}.parquet`);
    if (existsSync(table)) out.push({ view: v, table, stem });
  }
  return out;
}

async function makePlan(list: { view: string }[]): Promise<Plan> {
  const count = new Map<string, number>();
  for (const { view } of list) {
    const blob = await openAsBlob(view);
    const { meta } = await tableMeta(new File([blob], 'v.parquet'));
    const vm = parseViewMeta(meta.key_value_metadata?.find((kv) => kv.key === 'heat3d')?.value);
    for (const p of vm?.players ?? []) count.set(p.steamid, (count.get(p.steamid) ?? 0) + 1);
  }
  const most = [...count].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k]) => k);
  const multi: Record<string, string[]> = {};
  KINDS.forEach((kind, i) => (multi[kind] = most.filter((_, j) => j % KINDS.length === i).slice(0, MULTI)));
  return { multi };
}

describe.skipIf(!VIEWS || !TABLES)('suspicion on real matches', () => {
  it('analyses and scores', async () => {
    const list = matchesOf();
    const planFile = CACHE ? join(CACHE, `plan-${MULTI}.json`) : '';
    let plan: Plan = { multi: {} };
    if (MULTI) {
      if (planFile && existsSync(planFile) && !PLAN) plan = JSON.parse(readFileSync(planFile, 'utf8')) as Plan;
      else {
        plan = await makePlan(list);
        if (planFile) writeFileSync(planFile, JSON.stringify(plan, null, 1));
        if (PLAN) return;
      }
    }
    const multiKind = new Map<string, HelpKind>();
    for (const [kind, ids] of Object.entries(plan.multi)) for (const id of ids) multiKind.set(id, kind as HelpKind);

    const results: MatchResult[] = [];
    const timing: Record<string, number> = {};
    for (const [index, { view, table, stem }] of list.entries()) {
      if (SHARD && index % SHARD[1] !== SHARD[0]) continue;
      const t0 = Date.now();
      const tag = `${INJECT ? '.inj' : ''}${MULTI ? `.multi${MULTI}` : ''}`;
      const cacheFile = CACHE ? join(CACHE, `${stem}.v${ANALYSIS_VERSION}${tag}.bin`) : '';
      if (cacheFile && existsSync(cacheFile)) {
        if (!SHARD) results.push(...(deserialize(readFileSync(cacheFile)) as MatchResult[]));
        continue;
      }
      const input = await cs2Game.load([asFile(table), asFile(view)]);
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
      // The players helped in all their matches (marked `(multi)` so that the scoring keeps them apart).
      input.players.forEach((p, who) => {
        const kind = multiKind.get(p.key);
        if (!kind || !input.tracks.some((t) => t.player === who)) return;
        const h = onlyPlayer(analyseMatch(inject(input, who, kind, index + 7)), who);
        h.match = `${h.match.replace(/ \(test\)$/, '')} (multi)`;
        mine.push(h);
      });
      if (!SHARD) results.push(...mine);
      if (cacheFile) writeFileSync(cacheFile, serialize(mine));
      console.log(`${stem}: read ${t1 - t0} ms, analysed ${Date.now() - t1} ms, ${r.blocks.map((b) => `${b.id} ${b.value.length}`).join(', ')}`);
    }
    if (SHARD) return;
    expect(results.length).toBeGreaterThan(0);
    const cleanResults = results.filter((r) => !r.match.endsWith('(test)') && !r.match.endsWith('(multi)'));
    const s = scoreAll(cleanResults);
    // Helped copies against the clean matches, a batch of SUS_BATCH at a time (one each by default: no helper in
    // another's baseline; a few together cost little bias - one helper among hundreds of fair players - and much
    // time).
    const helped = results.filter((r) => r.match.endsWith('(test)'));
    const helpedVerdicts: PlayerVerdict[] = [];
    for (let i = 0; i < helped.length; i += BATCH) {
      const batch = helped.slice(i, i + BATCH);
      const keys = new Set(batch.flatMap((r) => r.players.filter((p) => p.key.endsWith('#help')).map((p) => p.key)));
      helpedVerdicts.push(...scoreAll([...cleanResults, ...batch]).players.filter((p) => keys.has(p.key)));
    }
    // Each player helped in all their matches, over all of them together.
    const multiVerdicts: (PlayerVerdict & { kind: string })[] = [];
    const multiList = Object.entries(plan.multi).flatMap(([kind, ids]) => ids.map((id) => ({ kind, id })));
    for (let i = 0; i < multiList.length; i += BATCH) {
      const batch = multiList.slice(i, i + BATCH);
      const want = new Map(batch.map((b) => [`${b.id}#help`, b.kind]));
      const theirs = results.filter((r) => r.match.endsWith('(multi)') && r.players.some((p) => want.has(p.key)));
      if (!theirs.length) continue;
      for (const v of scoreAll([...cleanResults, ...theirs]).players) if (want.has(v.key)) multiVerdicts.push({ ...v, kind: want.get(v.key)! });
    }
    const short = (p: PlayerVerdict) => ({ name: p.name, key: p.key.slice(-4), matches: p.matches.length, likelihood: Math.round(p.likelihood * 1000) / 10, llr: Math.round(p.llr * 100) / 100, signals: Object.fromEntries(Object.entries(p.signals).filter(([, v]) => v.llr > 0).map(([k, v]) => [k, v.matchesUnusual !== undefined ? `${Math.round(v.llr * 100) / 100} (${v.matchesUnusual}/${v.matchesWith})` : Math.round(v.llr * 100) / 100])), top: p.top.slice(0, 5).map((t) => ({ signal: t.signal, match: t.match, t0: Math.round(t.t0 * 10) / 10, value: Math.round(t.value * 1000) / 1000, p: t.pLegit, llr: Math.round(t.llr * 100) / 100, facts: t.facts })) });
    const players = [...s.players, ...helpedVerdicts].sort((a, b) => b.likelihood - a.likelihood).map(short);
    const clean = s.players.filter((p) => !p.key.includes('#'));
    const at = (list: PlayerVerdict[], x: number) => list.filter((p) => p.likelihood >= x).length / Math.max(1, list.length);
    const rates = (list: PlayerVerdict[]) => ({ n: list.length, over10: at(list, 0.1), over25: at(list, 0.25), over50: at(list, 0.5), over90: at(list, 0.9) });
    const byKind = Object.fromEntries(KINDS.map((k) => [k, rates(helpedVerdicts.filter((p) => p.name.includes(`test: ${k}`)))]));
    const multiByKind = Object.fromEntries(KINDS.map((k) => [k, rates(multiVerdicts.filter((p) => p.kind === k))]));
    const cleanMulti = clean.filter((p) => p.matches.length >= 3);
    const report = {
      matches: s.matches, players: clean.length, phi: s.phi, crossRate: s.crossRate, crossPhi: s.crossPhi,
      falseAlarms: rates(clean), falseAlarmsThreeMatchesPlus: rates(cleanMulti),
      topClean: clean.slice(0, 5).map(short),
      found: INJECT ? { all: rates(helpedVerdicts), ...byKind } : null,
      foundOverMatches: MULTI ? { all: rates(multiVerdicts), ...multiByKind, players: multiVerdicts.map((v) => ({ kind: v.kind, ...short(v) })) } : null,
      signals: s.signals, timing, ranking: players.filter((p) => !p.key.includes('#ign')),
    };
    if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));
    console.log(JSON.stringify({ falseAlarms: report.falseAlarms, fa3: report.falseAlarmsThreeMatchesPlus, found: report.found, multi: MULTI ? { all: rates(multiVerdicts), ...multiByKind } : null }));
  }, 7_200_000);
});
