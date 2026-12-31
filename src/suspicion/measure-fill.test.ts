/**
 * First half of measuring the detector on real matches (the second is `measure.test.ts`): reads every match, runs the
 * signals on it as recorded and with made-up helpers put into some players, and keeps the results in a folder. Skipped
 * unless SUS_IN and SUS_CACHE are set; local data only, nothing of it belongs in the repository.
 *
 * SUS_IN=folder[;folder...] (searched for `<match>.view.parquet` beside `<match>.parquet`, and for `.3dheat` files)
 *   or a .tsv list: a name and the paths the match may be at (the first that exists counts), one match a line
 * SUS_CACHE=folder  SUS_INJECT=1 (one helped player a match, the kinds in turn)
 * SUS_MULTI=n (also n players of each kind helped in every match of theirs)  SUS_LIMIT=n  SUS_FREE_GB=n (waits below it: 10)
 * npx vitest run src/suspicion/measure-fill.test.ts
 */

import { existsSync, mkdirSync, openAsBlob, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freemem } from 'node:os';
import { serialize } from 'node:v8';
import { it } from 'vitest';
import { expandContainerFiles } from '../data/container';
import { tableMeta } from '../person/table';
import { analyseMatch, ANALYSIS_VERSION, onlyPlayer, type MatchResult } from './analyse';
import { cs2Game } from './games/cs2';
import { parseViewMeta } from './games/cs2/read';
import { HELP_KINDS, inject, type HelpKind } from './inject';

const IN = process.env.SUS_IN;
const CACHE = process.env.SUS_CACHE;
const MULTI = Number(process.env.SUS_MULTI ?? 0);

function under(dir: string): string[] {
  return readdirSync(dir).flatMap((d) => {
    const p = join(dir, d);
    return statSync(p).isDirectory() ? under(p) : [p];
  });
}

const asFile = async (p: string) => new File([await openAsBlob(p)], p.split(/[\\/]/).pop()!);

/** The matches of SUS_IN: name, and where it may be (files of a list can be moved while this runs). */
const matchesIn = (p: string): [string, string[]][] => /\.tsv$/i.test(p)
  ? readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => l.split('\t')).map(([name, ...at]) => [name, at])
  : under(p).filter((f) => /\.3dheat$/i.test(f) || (/\.view\.parquet$/.test(f) && existsSync(f.replace(/\.view\.parquet$/, '.parquet'))))
    .map((f) => [f.split(/[\\/]/).pop()!.replace(/\.(view\.parquet|3dheat)$/i, ''), [f]]);

const found = (at: string[]) => at.find((p) => existsSync(p)) ?? at[0];

async function filesOf(p: string): Promise<File[]> {
  if (/\.3dheat$/i.test(p)) return expandContainerFiles([await asFile(p)]);
  return [await asFile(p.replace(/\.view\.parquet$/, '.parquet')), await asFile(p)];
}

/** Who is helped in all their matches: the players seen most often, the kinds in turn. */
async function plan(list: [string, string[]][]): Promise<Record<string, HelpKind>> {
  const file = join(CACHE!, `plan-${MULTI}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as Record<string, HelpKind>;
  const count = new Map<string, number>();
  for (const [, at] of list) {
    const g = await cs2Game.matches(await filesOf(found(at)));
    if (!g.length) continue;
    const { meta } = await tableMeta(g[0][1]);
    for (const q of parseViewMeta(meta.key_value_metadata?.find((kv) => kv.key === 'heat3d')?.value)?.players ?? []) count.set(q.steamid, (count.get(q.steamid) ?? 0) + 1);
  }
  const most = [...count].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const out: Record<string, HelpKind> = {};
  most.slice(0, MULTI * HELP_KINDS.length).forEach(([id], i) => (out[id] = HELP_KINDS[i % HELP_KINDS.length]));
  writeFileSync(file, JSON.stringify(out));
  return out;
}

it.skipIf(!IN || !CACHE)('reads the matches and runs the signals', async () => {
  mkdirSync(CACHE!, { recursive: true });
  const list = IN!.split(';').flatMap(matchesIn).slice(0, Number(process.env.SUS_LIMIT ?? 1e9));
  const helpedAlways = MULTI ? await plan(list) : {};
  for (const [index, [stem, at]] of list.entries()) {
    const out = join(CACHE!, `${stem}.v${ANALYSIS_VERSION}.bin`);
    if (existsSync(out)) continue;
    // Other programs come first: wait while memory is short.
    while (freemem() < Number(process.env.SUS_FREE_GB ?? 10) * 1e9) await new Promise((r) => setTimeout(r, 20_000));
    const t0 = Date.now();
    try {
      const g = await cs2Game.matches(await filesOf(found(at)));
      if (!g.length) continue;
      const input = await cs2Game.load(g[0]);
      input.match = stem;
      const mine: MatchResult[] = [analyseMatch(input)];
      const helped = (who: number, kind: HelpKind, tag: string) => {
        const r = onlyPlayer(analyseMatch(inject(input, who, kind, index + 1)), who);
        r.match = `${stem} (${tag}:${kind})`;
        mine.push(r);
      };
      if (process.env.SUS_INJECT) helped(input.tracks[index % input.tracks.length].player, HELP_KINDS[index % HELP_KINDS.length], 'test');
      input.players.forEach((q, who) => {
        if (helpedAlways[q.key] && input.tracks.some((t) => t.player === who)) helped(who, helpedAlways[q.key], 'multi');
      });
      writeFileSync(`${out}.tmp`, serialize(mine));
      renameSync(`${out}.tmp`, out);
      writeFileSync(join(CACHE!, 'progress.txt'), `${index + 1}/${list.length} ${Math.round((Date.now() - t0) / 1000)} s, sight ${input.sight ? 1 : 0}\n`, { flag: 'a' });
    } catch (e) {
      writeFileSync(join(CACHE!, 'failed.txt'), `${stem}: ${e instanceof Error ? e.message : String(e)}\n`, { flag: 'a' });
    }
  }
}, 86_400_000);
