/**
 * Where another recorded lap of the same car was faster through a corner of the simulated best lap, and what was different
 * there: measured, nothing simulated. The three corners of `CoachSection` start with it, since a driver believes a lap that
 * was driven before a lap that was worked out.
 */

import { list, num, t } from '../i18n';
import { lengthArg, speedArg } from '../state/unitsStore';
import type { AlignedLap, Alignment } from './align';
import { gridIndex, type Coach, type CoachCorner } from './coach';
import type { LapTrace } from './lap';

export interface Quicker {
  lap: LapTrace;
  /** How much faster, first braking for the corner to the next braking (s). */
  seconds: number;
  /** Faster at the slowest point, and at the end (m/s). */
  slowest: number;
  exit: number;
  /** Full throttle earlier, brakes later (m); undefined where one of the laps did neither. */
  throttle?: number;
  braking?: number;
}

/** Less than this is not worth a word: seconds, m/s, metres. */
const LEAST = { seconds: 0.03, speed: 2 / 3.6, throttle: 8, braking: 5 };
/** Further apart than this (m) it is not the same braking, or not the same stretch of throttle. */
const MOST = { throttle: 80, braking: 50 };
/** The brakes for a corner may go on this far before the best lap's (m). */
const BEFORE = 80;

const carKey = (l: LapTrace) => `${l.car.id ?? l.car.ordinal ?? l.car.name}|${l.car.pi ?? ''}`;

/** The recorded lap the simulation spoke of, among the loaded ones: by its place, else its time, which the simulation may take from the samples. */
export function judgedLap(a: Alignment, c: Coach): AlignedLap | undefined {
  const off = (l: AlignedLap) => Math.abs(l.lap.seconds - c.seconds);
  const near = a.laps.filter((l) => !l.lap.coach && off(l) < 0.05).sort((p, q) => off(p) - off(q));
  return near.find((l) => c.driver === `#${l.lap.place ?? ''}`) ?? near[0];
}

interface Through {
  seconds: number;
  slowest: number;
  exit: number;
  throttle?: number;
  braking?: number;
}

function through(a: Alignment, l: AlignedLap, k: CoachCorner): Through | undefined {
  const step = a.grid[1] - a.grid[0];
  const [from, to] = [gridIndex(a, k.start), gridIndex(a, k.end)];
  const { time, speed, throttle, brake } = l.channels;
  // The lap's last corner may end past the line, where the grid does.
  const last = to > from ? to : l.last;
  if (!time || !speed || from < l.first || last > l.last || last - from < 3) return undefined;
  const seconds = time[last] - time[from];
  // A rewind or a hole in the recording is not a quick corner: the time has to fit the speed driven.
  let should = 0;
  let at = from;
  for (let i = from; i < last; i++) should += step / Math.max(1, speed[i]);
  if (!(seconds > 0) || !(Math.abs(seconds / should - 1) < 0.1)) return undefined;
  // The slowest point, not the braking for the next corner.
  for (let i = from; i < from + 0.85 * (last - from); i++) if (speed[i] < speed[at]) at = i;
  let on: number | undefined;
  let off: number | undefined;
  if (throttle) for (let i = at; i <= last && on === undefined; i++) if (throttle[i] > 0.9) on = i * step;
  // Back from the slowest point through this braking, over a lift of up to 10 m, not to an earlier one.
  if (brake) {
    let lifted = 0;
    for (let i = at; i >= Math.max(l.first, from - Math.round(BEFORE / step)) && (off === undefined || lifted * step <= 10); i--) {
      if (brake[i] > 0.15) [off, lifted] = [i * step, 0];
      else lifted++;
    }
  }
  return { seconds, slowest: speed[at], exit: speed[last], ...(on !== undefined ? { throttle: on } : {}), ...(off !== undefined ? { braking: off } : {}) };
}

/** The recorded lap of the same car that was fastest through the corner, if any was faster than the judged one. */
export function quickerThere(a: Alignment, mine: AlignedLap, k: CoachCorner): Quicker | undefined {
  const own = through(a, mine, k);
  if (!own) return undefined;
  let best: Quicker | undefined;
  for (const l of a.laps) {
    if (l === mine || l.lap.coach || carKey(l.lap) !== carKey(mine.lap)) continue;
    const o = through(a, l, k);
    if (!o || own.seconds - o.seconds < Math.max(LEAST.seconds, best?.seconds ?? 0)) continue;
    best = {
      lap: l.lap, seconds: own.seconds - o.seconds, slowest: o.slowest - own.slowest, exit: o.exit - own.exit,
      ...(own.throttle !== undefined && o.throttle !== undefined && Math.abs(own.throttle - o.throttle) <= MOST.throttle ? { throttle: own.throttle - o.throttle } : {}),
      ...(own.braking !== undefined && o.braking !== undefined && Math.abs(o.braking - own.braking) <= MOST.braking ? { braking: o.braking - own.braking } : {}),
    };
  }
  return best;
}

/** "Corner 3: lap 4 was 0.45 s faster here: ..." with what was different, the order a corner is driven in. */
export function quickerSentence(q: Quicker, corner: number, name: string): string {
  const what: string[] = [];
  if (q.braking !== undefined && Math.abs(q.braking) >= LEAST.braking) what.push(t('race.ui.coach.quicker.braking', { distance: lengthArg(Math.abs(q.braking)), side: q.braking > 0 ? 'later' : 'earlier' }));
  if (Math.abs(q.slowest) >= LEAST.speed) what.push(t('race.ui.coach.quicker.slowest', { speed: speedArg(Math.abs(q.slowest)), side: q.slowest > 0 ? 'more' : 'less' }));
  if (q.throttle !== undefined && Math.abs(q.throttle) >= LEAST.throttle) what.push(t('race.ui.coach.quicker.throttle', { distance: lengthArg(Math.abs(q.throttle)), side: q.throttle > 0 ? 'earlier' : 'later' }));
  if (Math.abs(q.exit) >= LEAST.speed) what.push(t('race.ui.coach.quicker.exit', { speed: speedArg(Math.abs(q.exit)), side: q.exit > 0 ? 'more' : 'less' }));
  const at = { corner, name, seconds: num(q.seconds, 2) };
  return what.length ? t('race.ui.coach.quicker', { ...at, what: list(what) }) : t('race.ui.coach.quicker.plain', at);
}
