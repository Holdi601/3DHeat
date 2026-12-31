/**
 * Where another recorded lap of the same car was faster through a corner of the simulated best lap, and what was different
 * there: measured, nothing simulated. `CoachSection` starts with these corners, the most time first: checked against laps
 * held back, they name the corners where a driver really gains better than the simulation does.
 */

import { list, num, t } from '../i18n';
import { lengthSaid, speedSaid } from '../state/unitsStore';
import type { AlignedLap, Alignment } from './align';
import { gridIndex, lapName, type Coach, type CoachCorner } from './coach';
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
  /** Its line beside the judged lap's; undefined where the two cannot be laid side by side. */
  line?: LineThere;
}

/** Metres to the outside (+) or the inside (-) of the corner where the judged lap turns in, is slowest and leaves; `later`: turned in this much later (m). */
export interface LineThere {
  turnIn: number;
  middle: number;
  exit: number;
  later: number;
}

/** Less than this is not worth a word: seconds, m/s, metres. */
const LEAST = { seconds: 0.03, speed: 2 / 3.6, throttle: 8, braking: 5, line: 0.5, later: 5 };
/** Further apart than this (m) it is not the same braking, or not the same stretch of throttle. */
const MOST = { throttle: 80, braking: 50, line: 8, later: 50 };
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
  from: number;
  last: number;
  at: number;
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
  return { from, last, at, seconds, slowest: speed[at], exit: speed[last], ...(on !== undefined ? { throttle: on } : {}), ...(off !== undefined ? { braking: off } : {}) };
}

/** Which way a lap goes at a grid place, over 6 m; undefined where it stands still. */
function heading(l: AlignedLap, i: number, step: number): [number, number] | undefined {
  const { x, z } = l.channels;
  const r = Math.max(1, Math.round(3 / step));
  const [p, q] = [Math.max(l.first, i - r), Math.min(l.last, i + r)];
  const [dx, dz] = [x[q] - x[p], z[q] - z[p]];
  const d = Math.hypot(dx, dz);
  return d > 0 ? [dx / d, dz / d] : undefined;
}

const cross = (p: [number, number], q: [number, number]) => p[0] * q[1] - p[1] * q[0];

/** Where a lap starts to turn: the first place before the slowest point that bends half as much as the sharpest one there. */
function turnsIn(l: AlignedLap, from: number, at: number, step: number): number | undefined {
  const r = Math.max(1, Math.round(5 / step));
  const bend: number[] = [];
  for (let i = from; i <= at; i++) {
    const [p, q] = [heading(l, Math.max(l.first, i - r), step), heading(l, Math.min(l.last, i + r), step)];
    bend.push(p && q ? Math.abs(cross(p, q)) : 0);
  }
  const most = bend.reduce((m, b) => Math.max(m, b), 0);
  return most > 0.02 ? from + bend.findIndex((b) => b >= 0.5 * most) : undefined;
}

/** How another lap's line lies beside the judged one's through a corner. */
function lineBeside(a: Alignment, mine: AlignedLap, own: Through, other: AlignedLap): LineThere | undefined {
  const step = a.grid[1] - a.grid[0];
  const far = Math.round(20 / step);
  const [into, out] = [heading(mine, Math.max(own.from, own.at - far), step), heading(mine, Math.min(own.last, own.at + far), step)];
  const [t0, t1] = [turnsIn(mine, own.from, own.at, step), turnsIn(other, own.from, own.at, step)];
  if (!into || !out || t0 === undefined || t1 === undefined) return undefined;
  const bend = Math.sign(cross(into, out));
  const off = (i: number) => {
    const h = heading(mine, i, step);
    return h && bend ? -bend * cross(h, [other.channels.x[i] - mine.channels.x[i], other.channels.z[i] - mine.channels.z[i]]) : NaN;
  };
  const exit = own.at + Math.min(Math.round((own.last - own.at) / 2), Math.round(80 / step));
  const line = { turnIn: off(t0), middle: off(own.at), exit: off(exit), later: (t1 - t0) * step };
  // Metres apart that no road is wide: another road, or a position that jumped.
  return [line.turnIn, line.middle, line.exit].every((d) => Math.abs(d) <= MOST.line) && Math.abs(line.later) <= MOST.later ? line : undefined;
}

/** How many other loaded laps of the same car there are to go by. */
export function otherLaps(a: Alignment, mine: AlignedLap): number {
  return a.laps.filter((l) => l !== mine && !l.lap.coach && carKey(l.lap) === carKey(mine.lap)).length;
}

/** The corners to work on first: where a driven lap was faster, the most time first, then by the time to the best lap. */
export function mostToGain(c: Coach, quicker: (k: CoachCorner) => { seconds: number } | undefined): CoachCorner[] {
  const place = c.corners.map((k) => ({ k, driven: quicker(k)?.seconds ?? 0, gap: c.order.includes(k.corner) ? Math.max(0, k.seconds - k.best) : -1 }));
  return place.sort((p, q) => q.driven - p.driven || q.gap - p.gap || p.k.corner - q.k.corner).map((p) => p.k);
}

/** The recorded lap of the same car that was fastest through the corner, if any was faster than the judged one. */
export function quickerThere(a: Alignment, mine: AlignedLap, k: CoachCorner): Quicker | undefined {
  const own = through(a, mine, k);
  if (!own) return undefined;
  let best: Quicker | undefined;
  let by: AlignedLap | undefined;
  for (const l of a.laps) {
    if (l === mine || l.lap.coach || carKey(l.lap) !== carKey(mine.lap)) continue;
    const o = through(a, l, k);
    if (!o || own.seconds - o.seconds < Math.max(LEAST.seconds, best?.seconds ?? 0)) continue;
    by = l;
    best = {
      lap: l.lap, seconds: own.seconds - o.seconds, slowest: o.slowest - own.slowest, exit: o.exit - own.exit,
      ...(own.throttle !== undefined && o.throttle !== undefined && Math.abs(own.throttle - o.throttle) <= MOST.throttle ? { throttle: own.throttle - o.throttle } : {}),
      ...(own.braking !== undefined && o.braking !== undefined && Math.abs(o.braking - own.braking) <= MOST.braking ? { braking: o.braking - own.braking } : {}),
    };
  }
  const line = by && lineBeside(a, mine, own, by);
  return best && line ? { ...best, line } : best;
}

/** How a sentence calls a lap: as the lap list does, but only "lap 4" where the list says the car as well. */
export function lapCalled(l: LapTrace, name = l.label): string {
  const no = l.place === undefined ? '' : lapName(`#${l.place}`);
  return no && name.endsWith(` · ${no}`) ? no : name;
}

/** Without a quicker lap to go by: what was right in about three of four corners. */
export const thumbSentence = (corner: number): string => t('race.ui.coach.thumb', { corner });

/** "Its line: turned in 10 m later, 1.5 m further out at the slowest point.", or nothing where the lines were much the same. */
export function lineSentence(q: Quicker): string | undefined {
  if (!q.line) return undefined;
  const what: string[] = [];
  const { later } = q.line;
  if (Math.abs(later) >= LEAST.later) what.push(t('race.ui.coach.quicker.turnIn', { distance: lengthSaid(Math.abs(later)), side: later > 0 ? 'later' : 'earlier' }));
  for (const where of ['turnIn', 'middle', 'exit'] as const) {
    const by = q.line[where];
    if (Math.abs(by) >= LEAST.line) what.push(t('race.ui.coach.quicker.place', { distance: lengthSaid(Math.abs(by), 1), side: by > 0 ? 'out' : 'in', where }));
  }
  return what.length ? t('race.ui.coach.quicker.line', { what: list(what) }) : undefined;
}

/** "Corner 3: lap 4 was 0.45 s faster here: ..." with what was different, the order a corner is driven in. */
export function quickerSentence(q: Quicker, corner: number, name: string): string {
  const what: string[] = [];
  if (q.braking !== undefined && Math.abs(q.braking) >= LEAST.braking) what.push(t('race.ui.coach.quicker.braking', { distance: lengthSaid(Math.abs(q.braking)), side: q.braking > 0 ? 'later' : 'earlier' }));
  if (Math.abs(q.slowest) >= LEAST.speed) what.push(t('race.ui.coach.quicker.slowest', { speed: speedSaid(Math.abs(q.slowest)), side: q.slowest > 0 ? 'more' : 'less' }));
  if (q.throttle !== undefined && Math.abs(q.throttle) >= LEAST.throttle) what.push(t('race.ui.coach.quicker.throttle', { distance: lengthSaid(Math.abs(q.throttle)), side: q.throttle > 0 ? 'earlier' : 'later' }));
  if (Math.abs(q.exit) >= LEAST.speed) what.push(t('race.ui.coach.quicker.exit', { speed: speedSaid(Math.abs(q.exit)), side: q.exit > 0 ? 'more' : 'less' }));
  const at = { corner, name, seconds: num(q.seconds, 2) };
  return what.length ? t('race.ui.coach.quicker', { ...at, what: list(what) }) : t('race.ui.coach.quicker.plain', at);
}
