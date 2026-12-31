/**
 * What helped or hindered a car where: an aid cutting in, the rear wing open, standing water, a car close ahead, and the
 * lap's own state (fuel, how warm, how hard and how worn the tyres are). Read from the lap's channels into the one shape
 * every game uses (`influence/types.ts`, ids of docs/influences.md).
 *
 * Only what the recording holds: a channel that is not there, or never says anything, is named as not recorded. No time
 * stands on a span: what one cost only a lap simulation can say (`Coach.influences`).
 */

import type { InfluenceEffect, InfluenceSpan } from '../influence/types';
import type { AlignedLap } from './align';
import { runs } from './control';
import type { LapTrace } from './lap';
import { WHEELS } from './schema';

export type InfluenceId = 'abs' | 'tc' | 'drs' | 'push-to-pass' | 'wet-track' | 'pit-limiter' | 'standing-water' | 'car-ahead' | 'damage';

interface Source {
  id: InfluenceId;
  effect: InfluenceEffect;
  what: string;
  /** The channels it can come from, the first one there is taken; all of `any` together, their largest value. */
  channels: string[];
  any?: boolean;
  on: (value: number, speed: number) => boolean;
  /** Stays until the lap ends: nothing is repaired on the way. */
  open?: boolean;
  /** Its value is how strong it is. */
  level?: string;
}

/** Closer behind the car in front than this (s) counts as close: what the words in the panel say. */
export const CLOSE = 1;
/** Slower than this (m/s) a second is no distance to speak of. */
const MOVING = 15;
/** Shorter than this (s) is a kerb or one sample. */
const SHORTEST = 0.1;

const SOURCES: Source[] = [
  { id: 'abs', effect: 0, what: 'grip', channels: ['absActive'], on: (v) => v > 0.5 },
  { id: 'tc', effect: 0, what: 'grip', channels: ['tcActive'], on: (v) => v > 0.5 },
  // iRacing's own: 3 is open, 1 and 2 are "you may open it".
  { id: 'drs', effect: 1, what: 'speed', channels: ['drs'], on: (v) => v > 0.5 },
  { id: 'drs', effect: 1, what: 'speed', channels: ['DRS_Status'], on: (v) => v > 2.5 },
  { id: 'push-to-pass', effect: 1, what: 'drive', channels: ['P2P_Status'], on: (v) => v > 0.5 },
  // iRacing's steps: 1 dry, 2 mostly dry, 3 very lightly wet, up to 7 under water.
  { id: 'wet-track', effect: -1, what: 'grip', channels: ['TrackWetness'], on: (v) => v > 2.5, level: '' },
  // Assetto Corsa Competizione's: 3 greasy, 4 damp, 5 wet, 6 flooded.
  { id: 'wet-track', effect: -1, what: 'grip', channels: ['trackGripStatus'], on: (v) => v > 3.5, level: '' },
  { id: 'pit-limiter', effect: -1, what: 'speed', channels: ['pitLimiter'], on: (v) => v > 0.5 },
  { id: 'standing-water', effect: -1, what: 'grip', channels: ['puddle', ...WHEELS.map((w) => `puddle.${w}`)], any: true, on: (v) => v > 0.01, level: '' },
  // Assetto Corsa's five zones of the body, 0 for whole. What it costs depends on what is bent, which nobody says.
  { id: 'damage', effect: -1, what: '', channels: ['Front', 'Rear', 'Left', 'Right', 'Centre'].map((z) => `damage${z}`), any: true, open: true, on: (v) => v > 0, level: '' },
  // Less air to push through, and less of it on the wings: which counts more depends on the place.
  { id: 'car-ahead', effect: 0, what: 'speed', channels: ['CarDistAhead', 'carAhead'], on: (v, speed) => v > 0 && speed > MOVING && v < CLOSE * speed, level: 'm' },
];

export interface LapSpan extends InfluenceSpan {
  id: InfluenceId;
  /** Grid indices on the shared axis. */
  a: number;
  b: number;
}

const cache = new WeakMap<AlignedLap, LapSpan[]>();

/** The spans of one lap, in the order they were driven. */
export function lapInfluences(lap: AlignedLap): LapSpan[] {
  const had = cache.get(lap);
  if (had) return had;
  const c = lap.channels;
  const out: LapSpan[] = [];
  for (const s of SOURCES) {
    const from = s.channels.filter((n) => c[n]);
    if (!from.length || out.some((x) => x.id === s.id)) continue;
    const value = (i: number) => (s.any ? Math.max(...from.map((n) => c[n][i] || 0)) : c[from[0]][i]);
    let found = runs(lap.first, lap.last, (i) => s.on(value(i), c.speed?.[i] ?? 0));
    if (s.open && found.length) found = [[found[0][0], lap.last]];
    for (const [a, b] of found) {
      // To the next point: a span of one point still lasted as long as the car took to the one after it.
      const [start, end] = [c.time[a], c.time[Math.min(b + 1, lap.last)]];
      if (!(end - start >= SHORTEST)) continue;
      let level: number | null = null;
      if (s.level !== undefined) for (let i = a; i <= b; i++) if (s.on(value(i), c.speed?.[i] ?? 0)) level = level === null ? value(i) : s.level === 'm' ? Math.min(level, value(i)) : Math.max(level, value(i));
      out.push({
        row: -1, session: 0, unit: lap.lap.label, person: -1, id: s.id, name: '', kind: s.id === 'damage' ? 'damage' : 'status', effect: s.effect, from: start, to: s.open ? null : end, by: '', bySlot: '', on: 'own',
        source: 'recorded', sizeSource: '', level, levelUnit: s.level ?? '', levelColumn: from[0], changes: s.what ? [{ what: s.what }] : [], a, b,
      });
    }
  }
  out.sort((p, q) => p.a - q.a);
  cache.set(lap, out);
  return out;
}

/** Whether the lap could say this at all. A channel that is zero all the way round still says "never". */
const has = (lap: LapTrace, id: InfluenceId): boolean => SOURCES.some((s) => s.id === id && s.channels.some((n) => lap.channels[n]));

/** The state a lap was driven in. `NaN`: not recorded. Pairs are front and rear. */
export interface LapState {
  /** At the start, and whether it is a share of the tank (Forza) or litres. */
  fuel: number;
  fuelShare: boolean;
  tyreTemp: [number, number];
  tyrePressure: [number, number];
  /** 0 new to 1 worn out, at the end of the lap. */
  tyreWear: [number, number];
}

/**
 * Over the lap, or its last value; a channel that never leaves zero is one the game does not fill. One that holds the same
 * number all the way round was not measured on this lap (a game that sends it at a pit stop only): no number is better than an
 * old one. `zeroSays`: standing at zero is an answer.
 */
function axle(lap: LapTrace, name: string, last: boolean, wheels: readonly string[], zeroSays = false): number {
  const of = wheels.map((w) => lap.channels[`${name}.${w}`]).filter((v) => v?.length && ((zeroSays && v.every((x) => x === 0)) || v.some((x) => x !== v[0])));
  if (of.length < wheels.length) return Number.NaN;
  let sum = 0;
  let n = 0;
  for (const v of of)
    for (let i = last ? v.length - 1 : 0; i < v.length; i++)
      if (Number.isFinite(v[i])) {
        sum += v[i];
        n++;
      }
  return n ? sum / n : Number.NaN;
}

export function lapState(lap: LapTrace): LapState {
  const pair = (name: string): [number, number] => [axle(lap, name, false, ['FL', 'FR']), axle(lap, name, false, ['RL', 'RR'])];
  // Assetto Corsa's replays hold a fuel figure in a unit nobody documents: 95 in a car whose tank takes 40 litres.
  const fuel = /^assetto-corsa/.test(lap.game) && lap.meta?.source === 'replay' ? undefined : lap.channels.fuel;
  return {
    fuel: fuel?.some((x) => x > 0) ? fuel[0] : Number.NaN,
    fuelShare: /^forza/i.test(lap.game),
    tyreTemp: pair('tireTemp'),
    tyrePressure: pair('tirePressure'),
    // A new tyre is worn 0, and the game says so.
    tyreWear: [axle(lap, 'tireWear', true, ['FL', 'FR'], true), axle(lap, 'tireWear', true, ['RL', 'RR'], true)],
  };
}

export type InfluenceTopic = InfluenceId | 'fuel' | 'tyre-temp' | 'tyre-pressure' | 'tyre-wear';

/** What none of these laps can say, in the order it is listed. */
export function notRecorded(laps: LapTrace[]): InfluenceTopic[] {
  const states = laps.map(lapState);
  const none = (f: (s: LapState) => number) => states.every((s) => !Number.isFinite(f(s)));
  const out: InfluenceTopic[] = (['abs', 'tc', 'standing-water', 'car-ahead', 'damage'] as const).filter((id) => !laps.some((l) => has(l, id)));
  if (none((s) => s.fuel)) out.push('fuel');
  if (none((s) => s.tyreTemp[0])) out.push('tyre-temp');
  if (none((s) => s.tyrePressure[0])) out.push('tyre-pressure');
  if (none((s) => s.tyreWear[0])) out.push('tyre-wear');
  return out;
}
