/**
 * The other games' modules on real recordings (skipped unless SUS_GAMES_DIR names a folder of `.3dheat` files and
 * SUS_GAME the game): every match is read through the viewer's own servers (SUS_ORIGIN, a running dev server: the
 * level, the catalogue and the model pack come from its routes, as in the app), analysed and scored together; the
 * report (per signal, the share of players above each number, the top ones without names) goes to SUS_OUT. SUS_LIMIT
 * takes that many matches evenly over the folder, SUS_ONLY=pattern only the files it fits. SUS_HELP=signal:share[,...] also puts a made-up helper into one
 * player a match: the signal's moments (a share) come out that often for them. Local data only, nothing of it is kept here.
 */

import { appendFileSync, existsSync, openAsBlob, readdirSync, statSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyseMatch, onlyPlayer, type MatchResult } from '../analyse';
import { rates, reasons } from '../measureTools';
import { scoreAll } from '../score';
import { browserEnv } from './common/env';
import { otherGames } from './index';

const DIR = process.env.SUS_GAMES_DIR;
const GAME = process.env.SUS_GAME ?? 'warthunder';
const ORIGIN = process.env.SUS_ORIGIN ?? 'http://localhost:5291';
const LIMIT = Number(process.env.SUS_LIMIT ?? 1e9);

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const d of readdirSync(dir)) {
    const p = join(dir, d);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else if (/\.3dheat$/i.test(p) || (/\.parquet$/i.test(p) && !/\.(messages|packets|combatlog|entities|events|props|strings|view|units|raw|objectives|nearmiss|flight)\.parquet$/i.test(p))) out.push(p);
  }
  return out;
}

/** The match with one player helped: the moments of one share come out `share` of the time (every k-th does not). */
function helpedCopy(r: MatchResult, signal: string, share: number, turn: number): { r: MatchResult; n: number } | null {
  const b = r.blocks.find((x) => x.id === signal);
  if (!b) return null;
  const n = r.players.map(() => 0);
  b.player.forEach((p) => n[p]++);
  const able = n.map((c, p) => [c, p]).filter(([c]) => c >= 5).map(([, p]) => p);
  if (!able.length) return null;
  const who = able[turn % able.length];
  const one = onlyPlayer(r, who);
  const mine = one.blocks.find((x) => x.id === signal)!;
  let owed = 0;
  mine.value = mine.value.map(() => ((owed += share) >= 1 ? ((owed -= 1), 1) : 0));
  one.match = `${r.match} (help)`;
  one.players = one.players.map((p, k) => (k === who ? { ...p, key: `${p.key}#help` } : p));
  return { r: one, n: n[who] };
}

describe.skipIf(!DIR)('other games on real recordings', () => {
  it('analyses and scores', async () => {
    const game = otherGames(browserEnv(ORIGIN)).find((g) => g.game === GAME)!;
    const results: MatchResult[] = [];
    const counts: Record<string, number> = {};
    const errors: string[] = [];
    const only = new RegExp(process.env.SUS_ONLY ?? '');
    const all = filesUnder(DIR!).filter((p) => only.test(p)).sort();
    const step = Math.max(1, all.length / LIMIT);
    for (const p of all.filter((_, i) => Math.floor(i / step) !== Math.floor((i - 1) / step))) {
      // Other programs come first: wait while memory is short.
      while (freemem() < 10e9) await new Promise((r) => setTimeout(r, 20_000));
      const asFile = async (q: string) => new File([await openAsBlob(q)], q.split(/[\\/]/).pop()!);
      const f = await asFile(p);
      const beside = /\.parquet$/i.test(p) ? ['.units.parquet', '.match.json', '.meta.json'].map((e) => p.replace(/\.parquet$/i, e)).filter((q) => existsSync(q)) : [];
      const groups = await game.matches([f, ...(await Promise.all(beside.map(asFile)))]);
      for (const g of groups) {
        try {
          const input = await game.load(g);
          const r = analyseMatch(input);
          for (const b of r.blocks) counts[b.id] = (counts[b.id] ?? 0) + b.value.length;
          results.push(r);
          if (process.env.SUS_OUT) appendFileSync(`${process.env.SUS_OUT}.progress`, `${results.length} ${Math.round(f.size / 1e5) / 10} MB, ${r.players.length} players, ${r.blocks.reduce((s, b) => s + b.value.length, 0)} moments, heap ${Math.round(process.memoryUsage().heapUsed / 1e6)} MB\n`);
        } catch (e) {
          errors.push(`${f.name}: ${String(e).slice(0, 200)}`);
        }
      }
    }
    expect(results.length).toBeGreaterThan(0);
    const s = scoreAll(results);
    const helped = Object.fromEntries((process.env.SUS_HELP ?? '').split(',').filter(Boolean).map((h) => {
      const at = h.lastIndexOf(':');
      const copies = results.map((r, i) => helpedCopy(r, h.slice(0, at), Number(h.slice(at + 1)), i)).filter((x) => x !== null).slice(0, 40);
      // One helper at a time beside the fair matches.
      const found = copies.map((c) => ({ n: c.n, p: scoreAll([...results, c.r]).players.find((p) => p.key.endsWith('#help'))! }));
      const many = found.filter((x) => x.n >= 15);
      return [h, { all: rates(found.map((x) => x.p)), from15Moments: rates(many.map((x) => x.p)) }];
    }));
    const report = {
      helped,
      matches: results.length,
      players: s.players.length,
      counts,
      errors: errors.slice(0, 10),
      signals: s.signals,
      falseAlarms: rates(s.players),
      twoMatchesOrMore: rates(s.players.filter((p) => p.matches.length >= 2)),
      phi: s.phi,
      top: s.players.slice(0, 8).map((p) => ({ ...reasons(p), moments: p.top.slice(0, 3).map((t) => ({ signal: t.signal, value: Math.round(t.value * 100) / 100, p: t.pLegit, facts: t.facts })) })),
    };
    if (process.env.SUS_OUT) writeFileSync(process.env.SUS_OUT, JSON.stringify(report, null, 1));
    console.log(
      JSON.stringify({
        matches: report.matches,
        players: report.players,
        falseAlarms: report.falseAlarms,
        counts,
      }),
    );
  }, 3_600_000);
});
