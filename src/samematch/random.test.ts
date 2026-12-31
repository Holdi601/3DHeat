import { parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { describe, expect, it } from 'vitest';
import { openContainer } from '../data/container';
import { asyncBufferFromFile } from '../data/parquet';
import { readRecording } from './facts';
import { findSame, joinLinks } from './find';
import { layOrder, layTogether } from './lay';
import { mergeRecordings } from './merge';
import { compare } from './recognise';
import { docOf, makeWorld, rng, tableOf, viewRows, type View } from './twoPlayers.fixture';

/**
 * Made-up matches with everything about them drawn at random - how far each computer sees, when it began, how fast its
 * clock runs, how often it wrote, bots numbered in another order on each - laid together and compared with what really
 * happened. A match may be refused (its bots cannot be told apart); one that is merged must be right.
 *
 * More of them: RANDOM_MATCHES=0,500 npx vitest run src/samematch/random.test.ts
 */
async function match(seed: number): Promise<{ apart: boolean; wrong: string[]; bots: number }> {
  const r = rng(seed * 7 + 1);
  const pick = <T,>(l: T[]): T => l[Math.floor(r() * l.length)];
  const people = 4 + Math.floor(r() * (seed % 4 ? 6 : 18));
  const w = makeWorld(seed + 1000, people, 200 + r() * (people > 10 ? 300 : 1000));
  const n = r() < 0.3 ? 3 : 2;
  const bots = r() < 0.6 ? Math.min(people - n, 1 + Math.floor(r() * people)) : 0;
  const views: View[] = Array.from({ length: n }, (_, me) => {
    const order = Array.from({ length: bots }, (_x, i) => ({ i, o: seed % 5 ? r() : i })).sort((a, b) => a.o - b.o).map((x) => x.i);
    const ally = r() < 0.5;
    return {
      me,
      from: r() < 0.5 ? 0 : r() * w.length * 0.4,
      to: r() < 0.6 ? w.length : w.length * (0.6 + r() * 0.4),
      zero: r() * 50,
      // Two of them against each other: within the 5 in 1,000 that are measured.
      rate: r() < 0.7 ? 1 : 1 + (r() - 0.5) * 0.004,
      sight: pick([60, 120, 180, 1000]),
      hz: pick([0.5, 1, 2, 5]),
      ownHz: pick([2, 5, 10]),
      jitter: pick([0, 0.02, 0.1]),
      ownIds: r() < 0.4,
      seed: seed * 10 + me,
      name: (name, i) => (i >= people - bots ? `Suspect ${order[i - (people - bots)] + 1}` : name),
      ...(ally ? { team: (t: string) => (t === w.teams[me] ? 'ally' : 'enemy') } : {}),
    };
  });
  const noIds = views.map(() => r() < 0.3);
  const id = r() < 0.8 ? { sessionId: '0123456789abcdef' } : {};
  const files = views.map((v, i) => ({ file: tableOf(viewRows(w, v).map((q) => (noIds[i] ? { ...q, shot: NaN } : q)), {}, `m${i}.parquet`), doc: docOf({ recorder: w.names[i], ...id }, `m${i}.match.json`) }));
  const recs = await Promise.all(files.map((f) => readRecording(f)));
  const order = layOrder(recs);
  const wrong: string[] = [];
  const c = compare(recs[order[0]], recs[order[1]]);
  if (c.verdict === 'copy' || (c.verdict === 'no' && 'sessionId' in id)) wrong.push(`verdict ${c.verdict}`);
  const laid = layTogether(order.map((i) => recs[i]));
  if (laid.some((l) => !l || l.pairs.some((p) => p.unsure.length))) return { apart: true, wrong, bots };
  const m = await mergeRecordings(laid.map((l, k) => ({ ...l!, files: files[order[k]] })));
  const buf = asyncBufferFromFile((await openContainer(m.file)).table!);
  const rows = (await parquetReadObjects({ file: buf, metadata: await parquetMetadataAsync(buf) })) as { event: string; player: string; other: string; team: string; time: number; x: number; y: number }[];
  const sure = Math.max(...m.report.recordings.map((x) => x.sure));
  const first = views[order[0]];
  const worldTime = (t: number) => (t - first.zero!) / first.rate! + first.from!;
  const saw = (t: number, p: number) =>
    views.some((v) => t >= v.from! && t < v.to! - v.jitter! && (p < 0 || p === v.me || Math.hypot(w.at(v.me, t)[0] - w.at(p, t)[0], w.at(v.me, t)[1] - w.at(p, t)[1]) < v.sight!));
  const events: Record<string, number> = {
    kill: w.kills.filter((k) => saw(k.t, -1)).length,
    death: w.kills.filter((k) => saw(k.t, -1)).length,
    hurt: w.hits.filter((h) => saw(h.t, h.person)).length,
    shot: w.shots.filter((s) => saw(s.t, s.person)).length,
    doorOpen: w.doors.filter((d) => saw(d.t, -1)).length,
  };
  for (const [e, k] of Object.entries(events)) {
    const got = rows.filter((x) => x.event === e).length;
    if (got !== k) wrong.push(`${e} ${got} instead of ${k}`);
  }
  // Who each name of the result is, by where they are; and everybody there once, on one side.
  const sides = new Map<string, Set<string>>();
  const who = new Map<string, Set<number>>();
  let step = 0;
  for (const x of rows) {
    if (!x.player) continue;
    (sides.get(x.player) ?? sides.set(x.player, new Set()).get(x.player)!).add(x.team);
    if (x.event !== 'position' || step++ % 7) continue;
    const t = worldTime(x.time);
    let best = 0;
    let near = Infinity;
    for (let i = 0; i < people; i++) {
      const [a, b] = w.at(i, t);
      const d = Math.hypot(a - x.x, b - x.y);
      if (d < near) [near, best] = [d, i];
    }
    // Nobody moves faster than 10 a second: as far off as the merge says its times can be.
    if (near > 1.5 + 10 * sure) wrong.push(`${x.player} is ${near.toFixed(1)} from anybody`);
    // Two passing each other are one place.
    else if (w.names.every((_, i) => i === best || Math.hypot(w.at(i, t)[0] - x.x, w.at(i, t)[1] - x.y) > 5)) (who.get(x.player) ?? who.set(x.player, new Set()).get(x.player)!).add(best);
  }
  for (const [name, s] of sides) if (s.size > 1) wrong.push(`${name} on two sides`);
  for (const [name, s] of who) if (s.size > 1) wrong.push(`${name} is ${s.size} people`);
  const ever = new Set([...who.values()].flatMap((s) => [...s]));
  if (who.size !== ever.size) wrong.push(`${who.size} names for ${ever.size} people`);
  return { apart: false, wrong: [...new Set(wrong)].slice(0, 6), bots };
}

describe('matches drawn at random', () => {
  it('are laid together right, or not at all', { timeout: 600_000 }, async () => {
    const [from, to] = (process.env.RANDOM_MATCHES ?? '0,30').split(',').map(Number);
    const bad: string[] = [];
    let apart = 0;
    let withBots = 0;
    // Two where the nearest shot of a burst was the next one's, and one was left over at its end.
    const seeds = [...Array.from({ length: to - from }, (_, i) => from + i), ...(process.env.RANDOM_MATCHES ? [] : [71, 549])];
    for (const seed of seeds) {
      const m = await match(seed);
      if (m.apart) apart++;
      if (m.bots) withBots++;
      if (m.apart && !m.bots) bad.push(`${seed}: kept apart without a bot`);
      if (m.wrong.length) bad.push(`${seed}: ${m.wrong.join('; ')}`);
    }
    if (process.env.RANDOM_MATCHES) console.log(`${to - from} matches, ${withBots} with bots, ${apart} kept apart\n${bad.join('\n')}`);
    expect(bad).toEqual([]);
    // Refusing them all would be no answer.
    expect(apart).toBeLessThan(withBots / 2);
  });
});

describe('bots nobody can tell apart', () => {
  it('keep the recordings two, whoever asks for one', async () => {
    // Two who never see the same bots, each with their own numbers for them.
    const w = makeWorld(5, 8, 300);
    const names = (turn: number) => (name: string, i: number) => (i < 2 ? name : `Suspect ${((i + turn) % 6) + 1}`);
    const quiet = (r: ReturnType<typeof viewRows>) => r.filter((x) => x.event !== 'kill' && x.event !== 'death');
    const one = (me: number): File[] => {
      const rows = quiet(viewRows(w, { me, sight: 1000, name: names(me * 2) }));
      // The bots each in one half of the match only.
      return [tableOf(rows.filter((x) => !/^Suspect/.test(x.player) || (me ? x.time > 160 : x.time < 140)), {}, `r${me}.parquet`), docOf({ recorder: w.names[me], sessionId: '0123456789abcdef' }, `r${me}.match.json`)];
    };
    const files = [...one(0), ...one(1)];
    const found = await findSame(files);
    expect(found.groups).toMatchObject([{ verdict: 'same', hindrance: 'people' }]);
    const r = await joinLinks(files, [{ keys: found.groups[0].keys }]);
    expect(r.joined).toEqual([]);
    expect(r.failed.map((f) => f.why)).toEqual(['people']);
  });
});
