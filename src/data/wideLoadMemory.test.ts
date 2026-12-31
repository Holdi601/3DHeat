/**
 * What a wide load may hold on the page, and that the Match tab's work makes no whole arrays of its columns: a load of
 * 13.5 million rows once took the page to 13.4 GB, and the collector's pauses with it were 100-380 ms frames.
 * `pageMemory.perf.test.ts` measures the same by owner.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { DatasetBuilder } from './builder';
import { wideBattle } from './fixtures/wideBattles';
import { buildOverlayAsync } from '../match/overlayBuild';
import { gpuTrackStoreSliced } from '../render/gpuTracks/store';
import { endsSoon } from './despawn';
import { unitsSoon } from '../ui/replay/units';
import { hitsOf } from '../vehicle/hits';
import { aimOf } from '../figures/aim';
import { deriveOutcomeSteps } from './outcome';
import { lineUpSides } from './teamSides';
import { actionBoundsJob } from '../render/actionFrame';
import { deathsOf } from './deaths';
import { firesOf } from './fires';
import { damageLogOf } from '../damage/read';
import { autoBookmarks } from '../ui/replay/bookmarks';
import { eventRows } from '../ui/replay/replayData';
import { computeStats } from '../ui/replay/stats';
import { subtitlesOf } from '../ui/replay/subtitleRows';
import { hitMarksOf } from '../figures/hitmarks';
import { nearMissesOf } from '../nearmiss/model';
import { volleysOf } from '../salvo/volleys';
import { sliceFrame, sliceFrameEnd } from './slices';
import { cell, columnBuffers, expandStats, isPacked } from './packed';
import { gatherTrack, personRows } from './flight';
import { TrackCursor } from './tracks';
import { categoryRowCounts } from './validate';
import { matchesSteps } from '../match/matches';
import { matchIds, togetherSteps } from '../match/together';
import { roundPlanSteps } from '../match/roundInfo';
import { castDataset } from '../match/abilityHeat';
import { postureColumns, postureSign } from '../figures/personMotion';
import { armCodes, flagColumn, heldArms } from '../figures/personActions';
import { styleColumns } from '../figures/peopleTrack';
import { heldItems } from '../figures/heldItems';
import { findEngagements } from '../ui/replay/engagements';
import { recordingInfo } from '../ui/match/RecordingInfo';
import { locksAt, tacticalColumns } from '../render/tactical';
import { valueWeight } from '../render/valueWeight';
import { pointAt } from '../ranges/recorded';
import { RecordedRadars } from '../ranges/sensors';
import { chunkAt, prepareCompare } from '../volumes/compareRun';

const BATTLES = 3;
const ROWS = 30_000;

function until<T>(f: () => T | null | undefined): T | null {
  for (let k = 0; k < 100_000; k++) {
    sliceFrame();
    const v = f();
    sliceFrameEnd();
    if (v) return v;
  }
  return null;
}

/** Bytes a row of the buffers `d` holds that `seen` has not. */
function bytesARow(d: Dataset, seen = new Set<ArrayBufferLike>()): number {
  let n = 0;
  const add = (b: ArrayBufferLike) => {
    if (seen.has(b)) return;
    seen.add(b);
    n += b.byteLength;
  };
  for (const [k, v] of Object.entries(d)) if (k !== 'attrs' && ArrayBuffer.isView(v)) add(v.buffer);
  for (const a of d.attrs) for (const b of columnBuffers(a)) add(b);
  return n / d.count;
}

describe('the memory of a wide load', () => {
  let d: Dataset;
  let o: Dataset;
  let made: string[];
  beforeAll(async () => {
    const b = new DatasetBuilder(BATTLES * ROWS);
    for (let m = 0; m < BATTLES; m++) b.append(wideBattle(m, ROWS));
    d = b.finish('wide');
    made = [];
    expandStats.onMade = (name) => made.push(name);
    o = (await buildOverlayAsync(d, { groups: null, colour: 'team', only: null }, { worker: false, yieldToPage: async () => {} }))!;
  });

  it('150 columns take a third of four bytes a row each', () => {
    expect(d.attrs.length).toBeGreaterThan(150);
    // 210 B with these rows; every column whole was 667 B.
    expect(bytesARow(d)).toBeLessThan(230);
  });

  it('the figure overlay reads the loaded columns instead of holding its own', () => {
    expect(o.count).toBeGreaterThan(d.count / 2);
    const seen = new Set<ArrayBufferLike>();
    bytesARow(d, seen);
    // Its places, times, people and which row each is of; with columns of its own it was 654 B.
    expect(bytesARow(o, seen)).toBeLessThan(60);
  });

  it('nothing the Match tab works out makes a whole array of a column', () => {
    for (const x of [d, o]) {
      deathsOf(x);
      hitsOf(x);
      aimOf(x);
      expect(firesOf(x).count).toBeGreaterThan(0);
      expect(damageLogOf(x).events.length).toBeGreaterThan(0);
      expect(eventRows(x)!.rows.length).toBeGreaterThan(0);
      hitMarksOf(x);
      nearMissesOf(x);
      volleysOf(x);
      autoBookmarks(x);
      subtitlesOf(x);
      computeStats(x, -1);
      expect(until(() => unitsSoon(x))).not.toBeNull();
      expect(until(() => endsSoon(x))).not.toBeNull();
    }
    expect(until(() => gpuTrackStoreSliced(o, { maxKeys: 2 ** 28 }))).not.toBeNull();
    expandStats.onMade = null;
    expect(made).toEqual([]);
  });
});

/** What a job of steps comes to. */
function whole<T>(g: Generator<unknown, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

describe('who holds a column for as long as the data is loaded', () => {
  let d: Dataset;
  let made: string[];
  const ROWS_HERE = 70_000;
  /** Columns of people, radars and flight the battles have not, each on a few rows in a hundred. */
  const NUMBERS = ['Visible', 'Disabled', 'crouch', 'prone', 'downed', 'cuffed', 'surrendered', 'Altitude', 'IAS', 'AOA', 'RadarRange', 'RadarAzimuth', 'LockedTargetAzimuth', 'LockedTargetRange', 'round', 'won', 'ammo'];
  const TEXTS: Record<string, string[]> = { 'Event type': ['', 'Shot', 'Kill'], item: ['', 'Rifle One', 'Pistol'], weaponState: ['', 'ads', 'low_ready'], stance: ['', 'crouch', 'prone'], RecordingInfo: ['', '{"Title":"made up"}'] };

  beforeAll(() => {
    const block = wideBattle(0, ROWS_HERE);
    NUMBERS.forEach((name, k) => {
      const data = new Float32Array(ROWS_HERE).fill(NaN);
      for (let r = k; r < ROWS_HERE; r += 40) data[r] = name === 'won' ? Math.floor(r / 40) % 2 : 1 + (r % 3);
      block.attrs.push({ name, kind: 'number', data });
    });
    for (const [name, categories] of Object.entries(TEXTS)) {
      const data = new Uint32Array(ROWS_HERE);
      for (let r = 7; r < ROWS_HERE; r += 40) data[r] = 1 + (r % (categories.length - 1));
      block.attrs.push({ name, kind: 'category', data, categories });
    }
    const b = new DatasetBuilder(ROWS_HERE * 2);
    b.append(block);
    b.append(wideBattle(1, ROWS_HERE));
    d = b.finish('held');
    made = [];
    expandStats.onMade = (name) => made.push(name);
  });
  afterAll(() => {
    expandStats.onMade = null;
  });

  const nothing = (of: string, f: () => void) => {
    made.length = 0;
    f();
    expect(made, of).toEqual([]);
  };

  it('reads it by row', () => {
    for (const name of [...NUMBERS, ...Object.keys(TEXTS)]) expect(isPacked(d.attrs.find((a) => a.name === name)!), name).toBe(true);
    nothing('flight data', () => expect(gatherTrack(d, personRows(d)!, 3, -1)!.rows.length).toBeGreaterThan(100));
    nothing('boxes', () => {
      const c = new TrackCursor(d);
      c.setSession(0);
      c.update(5);
      expect(c.buildCubes(5, true, 10, () => true).count).toBeGreaterThan(0);
    });
    nothing('matches', () => expect(whole(matchesSteps(d)).entries.length).toBe(2));
    nothing('who plays together', () => {
      whole(togetherSteps(d));
      expect(matchIds(d)!.ids(d.count - 1)).toBe(1);
    });
    nothing('rounds', () => void whole(roundPlanSteps(d)));
    nothing('fights', () => void whole(findEngagements(d)));
    nothing('the recording', () => void recordingInfo(d, 0));
    nothing('how people stand', () => {
      const c = postureColumns(d)!;
      for (let r = 0; r < 200; r++) postureSign(c, r);
      const flag = (n: string) => flagColumn(d.attrs.find((a) => a.name === n));
      heldArms(flag('cuffed'), flag('surrendered'), 45);
      styleColumns(d, armCodes(d.attrs), c.downed, flag('cuffed'), flag('surrendered'));
    });
    nothing('what they hold', () => expect(heldItems({ attrs: d.attrs, personId: d.personId, persons: d.personLabels.length }, [{ id: 'rifle_one', names: ['Rifle One'], model: 'm' }])).not.toBeNull());
    nothing('radars and locks', () => {
      tacticalColumns(d);
      locksAt(d, 12);
      new RecordedRadars().at(d, 10);
      pointAt(d, 'lock', 0);
    });
    nothing('the box of the fighting', () => void whole(actionBoundsJob(d)));
    nothing('who won', () => void whole(deriveOutcomeSteps(d)));
    nothing('sides over rounds', () => void lineUpSides(d));
    nothing('heat by value', () => expect(valueWeight(d, 'earn_sl')!.scale).toBeGreaterThan(0));
  });

  it('counts, cuts and copies columns without their whole arrays', () => {
    nothing('the filter lists', () => {
      for (const a of d.attrs) if (a.categories) expect(categoryRowCounts(a)!.reduce((x, y) => x + y, 0), a.name).toBe(d.count);
    });
    nothing('a piece for a worker', () => {
      const scope = { timeLo: -Infinity, timeHi: Infinity, lifetimeNow: null, defaultLifetime: 0, filters: [{ column: 'ammo', kind: 'range', min: 0, max: 2 }], groupShown: null, session: -1 } as unknown as Parameters<typeof prepareCompare>[2];
      const { chunk } = chunkAt(prepareCompare(d, [], scope, null), 1000, 500);
      const ammo = d.attrs.find((a) => a.name === 'ammo')!;
      expect(Array.from(chunk.filt[0]!)).toEqual(Array.from({ length: 500 }, (_, i) => cell(ammo, 1000 + i)));
    });
    nothing('the heat of a few rows', () => {
      const casts = [40, 7].map((row) => ({ row, at: null }) as unknown as Parameters<typeof castDataset>[1][number]);
      const { data } = castDataset(d, casts, 'hero' as Parameters<typeof castDataset>[2]);
      expect(data.attrs.find((a) => a.name === 'item')!.data[0]).toBe(cell(d.attrs.find((a) => a.name === 'item')!, 7));
    });
  });
});
