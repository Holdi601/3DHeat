/**
 * One real match, one player, with and without made-up help: what each signal measured for them (skipped unless
 * SUS_VIEW and SUS_TABLE name the files). For tuning the signals, not a test of the app.
 */

import { readFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import { analyseMatch } from './analyse';
import { cs2Game } from './games/cs2';
import { inject, type HelpKind } from './inject';

const VIEW = process.env.SUS_VIEW;
const TABLE = process.env.SUS_TABLE;
const asFile = (p: string) => new File([readFileSync(p)], p.split(/[\\/]/).pop()!);

describe.skipIf(!VIEW || !TABLE)('probe', () => {
  it('compares', async () => {
    const input = await cs2Game.load([asFile(TABLE!), asFile(VIEW!)]);
    const who = Number(process.env.SUS_PLAYER ?? input.tracks[0].player);
    const base = analyseMatch(input);
    const summary = (r: ReturnType<typeof analyseMatch>) => Object.fromEntries(r.blocks.map((b) => {
      const v = Array.from(b.value).filter((_, i) => b.player[i] === who && Number.isFinite(b.value[i])).sort((a, c) => a - c);
      const q = (f: number) => (v.length ? Math.round(v[Math.min(v.length - 1, Math.floor(f * v.length))] * 1000) / 1000 : null);
      return [b.id, { n: v.length, min: q(0), p10: q(0.1), med: q(0.5), p90: q(0.9), max: q(0.999), sum: Math.round(v.reduce((s, x) => s + x, 0)) }];
    }));
    console.log('player', input.players[who].name, 'base', JSON.stringify(summary(base)));
    for (const kind of (process.env.SUS_KINDS ?? 'snap,smooth,trigger,wall').split(',') as HelpKind[]) {
      const r = analyseMatch(inject(input, who, kind, 7));
      console.log(kind, JSON.stringify(summary(r)));
    }
  }, 600_000);
});
