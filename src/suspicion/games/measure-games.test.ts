/**
 * The other games' modules on real recordings (skipped unless SUS_GAMES_DIR names a folder of `.3dheat` files and
 * SUS_GAME the game): every match is read through the viewer's own servers (SUS_ORIGIN, a running dev server: the
 * level, the catalogue and the model pack come from its routes, as in the app), analysed and scored together; the
 * report (per signal, the most suspicious players) goes to SUS_OUT. Local data only, nothing of it is kept here.
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyseMatch, type MatchResult } from '../analyse';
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
    else if (/\.3dheat$/i.test(p)) out.push(p);
  }
  return out;
}

describe.skipIf(!DIR)('other games on real recordings', () => {
  it('analyses and scores', async () => {
    const game = otherGames(browserEnv(ORIGIN)).find((g) => g.game === GAME)!;
    const results: MatchResult[] = [];
    const counts: Record<string, number> = {};
    const errors: string[] = [];
    for (const p of filesUnder(DIR!).sort().slice(0, LIMIT)) {
      const f = new File([readFileSync(p)], p.split(/[\\/]/).pop()!);
      const groups = await game.matches([f]);
      for (const g of groups) {
        try {
          const input = await game.load(g);
          const r = analyseMatch(input);
          for (const b of r.blocks) counts[b.id] = (counts[b.id] ?? 0) + b.value.length;
          results.push(r);
        } catch (e) {
          errors.push(`${f.name}: ${String(e).slice(0, 200)}`);
        }
      }
    }
    expect(results.length).toBeGreaterThan(0);
    const s = scoreAll(results);
    const report = {
      matches: results.length,
      players: s.players.length,
      counts,
      errors: errors.slice(0, 10),
      signals: s.signals,
      over10: s.players.filter((p) => p.likelihood >= 0.1).length,
      top: s.players.slice(0, 8).map((p) => ({
        name: p.name.slice(0, 2),
        matches: p.matches.length,
        likelihood: Math.round(p.likelihood * 1000) / 10,
        signals: Object.fromEntries(
          Object.entries(p.signals)
            .filter(([, v]) => v.llr > 0)
            .map(([k, v]) => [k, Math.round(v.llr * 100) / 100]),
        ),
        top: p.top.slice(0, 3).map((t) => ({
          signal: t.signal,
          value: Math.round(t.value * 100) / 100,
          p: t.pLegit,
          facts: t.facts,
        })),
      })),
    };
    if (process.env.SUS_OUT) writeFileSync(process.env.SUS_OUT, JSON.stringify(report, null, 1));
    console.log(
      JSON.stringify({
        matches: report.matches,
        players: report.players,
        over10: report.over10,
        counts,
      }),
    );
  }, 3_600_000);
});
