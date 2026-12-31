/**
 * Measuring the detector on real matches, second half: scores what `measure-fill.test.ts` kept, and writes a report.
 * Skipped unless SUS_SET names a folder of kept results. Local data only; the report holds no names.
 *
 * - Together: every match of the set scored at once - the share of presumably fair players above each number (false
 *   alarms), and the made-up helpers found, each against the fair matches.
 * - Alone: each match on its own, the way someone checks the one match they just played: with nothing to compare
 *   with, with the measured spread of fair play (`fair.ts`), and with SUS_BASE (a folder, another set) as the
 *   matches checked before.
 *
 * A match that is in the set twice, or in SUS_BASE as well, counts once and not here. SUS_GROUPS (a JSON file, match ->
 * group) splits the false alarms by where the recordings came from.
 *
 * SUS_SET=folder SUS_OUT=report.json [SUS_BASE=folder] [SUS_GROUPS=groups.json] [SUS_ALONE=n] [SUS_FAIR_OUT=fair.ts, written from the set]
 * SUS_SET may name several folders (;). [SUS_ONLY=pattern, SUS_NOT=pattern: matches by file name, so that one part tunes
 * and another tests; SUS_BASE_ONLY the same for SUS_BASE] [SUS_CLEAN_ONLY=1, without the made-up helpers]
 * [SUS_FEW=3,6: also in sets of so many matches of one map]
 * npx vitest run src/suspicion/measure.test.ts
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deserialize } from 'node:v8';
import { expect, it } from 'vitest';
import { ANALYSIS_VERSION, type MatchResult } from './analyse';
import type { FairSignal } from './fair';
import { HELP_KINDS } from './inject';
import { signalById } from './registry';
import { FAIR_AT, scoreAll, type ScoreOptions } from './score';
import { rates, reasons } from './measureTools';
import type { PlayerVerdict } from './types';

const SET = process.env.SUS_SET;
const ALONE = Number(process.env.SUS_ALONE ?? 0);

function read(dirs: string, only = '', not = '^$'): MatchResult[] {
  const [yes, no] = [new RegExp(only), new RegExp(not)];
  return dirs.split(';').flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith(`.v${ANALYSIS_VERSION}.bin`) && yes.test(f) && !no.test(f)).map((f) => join(dir, f))).flatMap((f) => deserialize(readFileSync(f)) as MatchResult[]).map(asPlayed);
}
/** What only the making-up breaks says nothing about a real helper: a shot moved next to another one looks like a gun
 *  firing too fast, a pulled view can pass straight up. */
const MADE_UP: Record<string, string> = { trigger: 'rof', smooth: 'angles', snap: 'angles' };
const asPlayed = (r: MatchResult): MatchResult => (isHelped(r) ? { ...r, blocks: r.blocks.filter((b) => b.id !== MADE_UP[kindOf(r)]) } : r);
/** The same match under another file name: the same players, rounds and end. */
const print = (r: MatchResult) => `${r.players.map((p) => p.key.replace('#help', '')).sort().join()}|${r.rounds.length}|${Math.round(r.rounds.at(-1)?.t1 ?? 0)}`;
const isHelped = (r: MatchResult) => /\((test|multi):\w+\)$/.test(r.match);
const kindOf = (r: MatchResult) => /\((?:test|multi):(\w+)\)$/.exec(r.match)?.[1] ?? '';

function fairOf(clean: MatchResult[]): Record<string, FairSignal> {
  const values = new Map<string, number[]>();
  const out: Record<string, FairSignal> = {};
  for (const r of clean) {
    for (const b of r.blocks) {
      const kind = signalById(b.id)?.judge.kind;
      if (kind === 'rate') {
        const f = (out[b.id] ??= { n: 0, k: 0 });
        f.n += b.value.length;
        for (const v of b.value) if (v > 0.5) f.k!++;
      } else if (kind === 'value') {
        const a = values.get(b.id) ?? [];
        values.set(b.id, a);
        for (const v of b.value) if (Number.isFinite(v)) a.push(v);
      }
    }
  }
  for (const [id, a] of values) {
    if (a.length < 200) continue;
    a.sort((x, y) => x - y);
    out[id] = { n: a.length, q: FAIR_AT.map((p) => Number(a[Math.round(p * (a.length - 1))].toPrecision(3))) };
  }
  return out;
}

const tally = (l: string[]) => l.reduce<Record<string, number>>((o, k) => ({ ...o, [k]: (o[k] ?? 0) + 1 }), {});

it.skipIf(!SET)('scores the kept results', () => {
  const base = process.env.SUS_BASE ? read(process.env.SUS_BASE, process.env.SUS_BASE_ONLY).filter((r) => !isHelped(r)) : [];
  const seen = new Set(base.map(print));
  const before = read(SET!, process.env.SUS_ONLY, process.env.SUS_NOT);
  const twice = new Set<string>();
  for (const r of before) {
    if (isHelped(r)) continue;
    if (seen.has(print(r))) twice.add(r.match);
    seen.add(print(r));
  }
  const all = before.filter((r) => !twice.has(r.match.replace(/ \((test|multi):\w+\)$/, '')));
  const clean = all.filter((r) => !isHelped(r));
  expect(clean.length).toBeGreaterThan(0);
  const report: Record<string, unknown> = { matches: clean.length, leftOutAsTwice: twice.size, sight: clean.filter((r) => r.sight).length };
  const t0 = Date.now();
  const s = scoreAll(clean);
  report.seconds = (Date.now() - t0) / 1000;
  report.players = s.players.length;
  report.together = { falseAlarms: rates(s.players), threeMatchesOrMore: rates(s.players.filter((p) => p.matches.length >= 3)), top: s.players.slice(0, 8).map(reasons), phi: s.phi, crossRate: s.crossRate, crossAlike: s.crossAlike, crossAlikeAll: s.crossAlikeAll, alikeAll: s.alikeAll, habitAll: s.habitAll, faults: tally(s.faults.map((f) => f.signal)) };

  if (process.env.SUS_GROUPS) {
    const of = JSON.parse(readFileSync(process.env.SUS_GROUPS, 'utf8')) as Record<string, string>;
    const by = new Map<string, MatchResult[]>();
    for (const r of clean) by.set(of[r.match] ?? 'other', [...(by.get(of[r.match] ?? 'other') ?? []), r]);
    report.byGroup = Object.fromEntries([...by].map(([g, rs]) => [g, { matches: rs.length, sight: rs.filter((r) => r.sight).length, falseAlarms: rates(scoreAll(rs).players) }]));
  }

  // The helped ones, one of each kind at a time beside the fair matches: no helper of a kind in another's baseline.
  const groups = new Map<string, MatchResult[][]>();
  for (const tag of ['test', 'multi'] as const) {
    const byKind = new Map<string, Map<string, MatchResult[]>>();
    for (const r of all) {
      if (!r.match.includes(`(${tag}:`)) continue;
      const key = r.players.find((p) => p.key.endsWith('#help'))!.key;
      const g = byKind.get(kindOf(r)) ?? new Map<string, MatchResult[]>();
      byKind.set(kindOf(r), g);
      const id = tag === 'multi' ? key : r.match;
      g.set(id, [...(g.get(id) ?? []), r]);
    }
    for (const [k, g] of byKind) groups.set(`${tag}:${k}`, [...g.values()]);
  }
  const found: Record<string, PlayerVerdict[]> = {};
  for (const tag of ['test', 'multi']) {
    const rows = process.env.SUS_CLEAN_ONLY ? 0 : Math.max(0, ...HELP_KINDS.map((k) => groups.get(`${tag}:${k}`)?.length ?? 0));
    for (let i = 0; i < rows; i++) {
      const batch = HELP_KINDS.map((k) => ({ k, rs: groups.get(`${tag}:${k}`)?.[i] ?? [] })).filter((b) => b.rs.length);
      // The same person helped in two ways in one round of the loop: each keeps their own name.
      const named = batch.map(({ k, rs }) => rs.map((r) => ({ ...r, players: r.players.map((p) => (p.key.endsWith('#help') ? { ...p, key: `${p.key}:${k}` } : p)) })));
      for (const v of scoreAll([...clean, ...named.flat()]).players) {
        const k = /#help:(\w+)$/.exec(v.key)?.[1];
        if (k) (found[`${tag}:${k}`] ??= []).push(v);
      }
    }
  }
  report.found = Object.fromEntries(Object.entries(found).map(([k, l]) => [k, { ...rates(l), signals: l.slice(0, 4).map(reasons) }]));

  if (process.env.SUS_FAIR_OUT) {
    const wrong = new Set(s.faults.map((f) => `${f.match}|${f.signal}`));
    const fair = fairOf(clean.map((r) => ({ ...r, blocks: r.blocks.filter((b) => !wrong.has(`${r.match}|${b.id}`)) })));
    const text = readFileSync(join(import.meta.dirname, 'fair.ts'), 'utf8');
    const body = Object.entries(fair).map(([id, f]) => `    ${/^\w+$/.test(id) ? id : `'${id}'`}: ${JSON.stringify(f).replace(/"(\w+)":/g, ' $1: ').replace(/^\{ /, '{ ').replace(/\}$/, ' }').replace(/,(?=[-\d])/g, ', ')},`).join('\n');
    writeFileSync(process.env.SUS_FAIR_OUT, text.replace(/export const FAIR:[\s\S]*$/, `export const FAIR: Record<string, Record<string, FairSignal>> = {\n  cs2: {\n${body}\n  },\n};\n`));
  }

  if (ALONE) {
    const step = Math.max(1, Math.floor(clean.length / ALONE));
    const some = clean.filter((_, i) => i % step === 0);
    const helpedOf = new Map<string, MatchResult>();
    for (const r of all) if (r.match.includes('(test:')) helpedOf.set(r.match.replace(/ \(test:\w+\)$/, ''), r);
    const ways: [string, ScoreOptions][] = [['nothing', { noFair: true }], ['fairSpread', {}]];
    if (base.length) ways.push(['checkedBefore', { baseline: base }]);
    report.alone = Object.fromEntries(ways.map(([name, opts]) => {
      const fair: PlayerVerdict[] = [];
      const help: Record<string, PlayerVerdict[]> = {};
      for (const r of some) {
        fair.push(...scoreAll([r], opts).players);
        const h = helpedOf.get(r.match);
        if (!h) continue;
        const v = scoreAll([r, h], opts).players.find((p) => p.key.endsWith('#help'));
        if (v) (help[kindOf(h)] ??= []).push(v);
      }
      fair.sort((a, b) => b.likelihood - a.likelihood);
      return [name, { matches: some.length, falseAlarms: rates(fair), top: fair.slice(0, 6).map(reasons), found: Object.fromEntries(Object.entries(help).map(([k, l]) => [k, rates(l)])) }];
    }));
  }
  // A few matches of one map, the way someone checks an evening's play: enough to judge where people look, few to compare with.
  if (process.env.SUS_FEW) {
    const byMap = new Map<string, MatchResult[]>();
    for (const r of clean) byMap.set(r.map, [...(byMap.get(r.map) ?? []), r]);
    report.few = Object.fromEntries(process.env.SUS_FEW.split(',').map(Number).map((n) => {
      const fair: PlayerVerdict[] = [];
      let sets = 0;
      for (const l of byMap.values()) for (let i = 0; i + n <= l.length; i += n) (sets++, fair.push(...scoreAll(l.slice(i, i + n)).players));
      fair.sort((a, b) => b.likelihood - a.likelihood);
      return [n, { sets, falseAlarms: rates(fair), top: fair.slice(0, 12).map(reasons) }];
    }));
  }
  if (process.env.SUS_OUT) writeFileSync(process.env.SUS_OUT, JSON.stringify(report, null, 1));
}, 86_400_000);
