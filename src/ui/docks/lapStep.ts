/**
 * The race tab of the docks: the lap watched steps like a round, the lap it is
 * compared with is picked in one click, and the event jump goes through the
 * corners, the mistakes of the lap watched or the bookmarks set on the course.
 *
 * The lap watched is the store's focus, the one compared with its reference.
 */

import type { Analysis } from '../../race/analysis';
import { classOf } from '../../race/analysis';
import { carLabel, formatLapTime, type LapTrace } from '../../race/lap';
import { raceMarks, setRaceMarks, useRaceMarks } from '../../race/marks';
import { t } from '../../i18n';
import type { Engine } from '../../render/engine';
import { raceClock, useRaceStore } from '../../state/raceStore';
import { referenceTimeAt } from '../race/actions';
import { toast } from '../shell/kit';
import { stopFrom, useJump, type RaceJump } from './jump';

export interface LapsShown {
  laps: LapTrace[];
  /** Places in `laps`; -1 for none. */
  watched: number;
  against: number;
  /** The fastest whole lap of the watched one's class. */
  best: number;
  /** Seconds the watched lap took longer than the other; null for the same lap, or with a part of a lap. */
  gap: number | null;
}

type LapsOf = Pick<ReturnType<typeof useRaceStore.getState>, 'laps' | 'focusId' | 'analysis'>;

export function lapsShown({ laps, focusId, analysis }: LapsOf): LapsShown {
  const ref = analysis?.alignment.reference.id;
  const against = laps.findIndex((l) => l.id === ref);
  const focus = laps.findIndex((l) => l.id === focusId);
  const watched = focus >= 0 ? focus : against;
  let best = -1;
  for (let i = 0; i < laps.length; i++) {
    if (!laps[i].complete || (watched >= 0 && classOf(laps[i]) !== classOf(laps[watched]))) continue;
    if (best < 0 || laps[i].seconds < laps[best].seconds) best = i;
  }
  const [a, b] = [laps[watched], laps[against]];
  return { laps, watched, against, best, gap: a && b && a !== b && a.complete && b.complete ? a.seconds - b.seconds : null };
}

/** Watch this lap: a camera chasing the lap watched before goes on with it. */
function watch(id: string, from: string | undefined): void {
  const s = useRaceStore.getState();
  s.setFocus(id);
  if (s.follow !== null && s.follow === from) s.setFollow(id);
}

/** The lap after (`by` 1) or before (-1) the one watched; the comparison with the lap before goes along. False at the end of the list. */
export function stepLap(by: 1 | -1): boolean {
  const at = lapsShown(useRaceStore.getState());
  const to = at.watched + by;
  if (at.watched < 0 || to < 0 || to >= at.laps.length) return false;
  const along = at.watched > 0 && at.against === at.watched - 1 && at.against !== at.best && to > 0;
  watch(at.laps[to].id, at.laps[at.watched].id);
  if (along) useRaceStore.getState().setReference(at.laps[to - 1].id);
  return true;
}

/** The lap watched and the lap it is compared with change places. */
export function swapLaps(): boolean {
  const at = lapsShown(useRaceStore.getState());
  if (at.watched < 0 || at.against < 0 || at.watched === at.against) return false;
  const [a, b] = [at.laps[at.watched].id, at.laps[at.against].id];
  useRaceStore.getState().setReference(a);
  watch(b, a);
  return true;
}

export type Against = 'best' | 'before';

/** The other cars on the course, each by its fastest whole lap (a part of one where it has no other), the fastest first. */
export function othersIn(at: LapsShown): { name: string; lap: number }[] {
  const own = at.laps[at.watched];
  if (!own) return [];
  const best = new Map<string, number>();
  at.laps.forEach((l, i) => {
    const name = driverOf(l);
    if (name === driverOf(own)) return;
    const now = at.laps[best.get(name)!];
    if (!now || (l.complete && (!now.complete || l.seconds < now.seconds))) best.set(name, i);
  });
  const time = (i: number) => (at.laps[i].complete ? at.laps[i].seconds : Infinity);
  return [...best].map(([name, lap]) => ({ name, lap })).sort((a, b) => time(a.lap) - time(b.lap) || a.lap - b.lap);
}

/** Who drove a lap: the driver where the file says, and the car, which a recorded race names by its number; without either the lap's own name. */
const driverOf = (l: LapTrace) => [l.car.driver, l.car.name || (l.car.ordinal !== undefined ? carLabel(l.car) : '')].filter(Boolean).join(' · ') || l.label;

/** Which lap a click would compare with; -1 when that is the lap watched itself, or there is none. */
export function againstOf(at: LapsShown, what: Against): number {
  const i = what === 'best' ? at.best : at.watched - 1;
  return i === at.watched ? -1 : i;
}

export function compareWith(what: Against): void {
  const at = lapsShown(useRaceStore.getState());
  const i = againstOf(at, what);
  if (i >= 0 && i !== at.against) useRaceStore.getState().setReference(at.laps[i].id);
}

export interface RaceStop {
  /** Metres along the lap, and its place on the grid. */
  s: number;
  at: number;
  label: string;
}

const stopsKept = new WeakMap<Analysis, { focus: string | null; stops: Omit<Record<RaceJump, RaceStop[]>, 'bookmarks'> }>();

const NONE: number[] = [];
/** Within this share of the lap a second press takes the bookmark away. */
const SAME_PLACE = 0.008;

/** Sets a bookmark where the cars are, or takes away the one there. */
export function toggleRaceMark(metres: number): void {
  const { laps, analysis } = useRaceStore.getState();
  if (!analysis) return;
  const { grid } = analysis.alignment;
  const near = grid[grid.length - 1] * SAME_PLACE;
  const now = raceMarks(laps, useRaceMarks.getState());
  const there = now.filter((s) => Math.abs(s - metres) <= near);
  const at = there.length ? now.filter((s) => !there.includes(s)) : [...now, metres];
  setRaceMarks(laps, at);
  toast(t(there.length ? 'docks.time.bookmarkGone' : 'docks.time.bookmarkSet', { time: formatLapTime(raceClock.time) }), 'info', 1800, 'value');
}

/** The corners of the lap, where the lap watched loses time, and the bookmarks, each in the order they are driven. */
export function raceStops(a: Analysis, focusId: string | null, marks: readonly number[] = NONE): Record<RaceJump, RaceStop[]> {
  const { grid } = a.alignment;
  const step = grid[1] - grid[0];
  const bookmarks = marks.map((s) => ({ s, at: Math.round(s / step), label: t('docks.time.bookmark') }));
  const hit = stopsKept.get(a);
  if (hit?.focus === focusId) return { ...hit.stops, bookmarks };
  const corners = a.segments.map((seg) => {
    const c = a.corners.find((x) => x.number === seg.corner);
    const at = c?.entry ?? seg.start;
    return { s: at * step, at, label: seg.label };
  });
  const mistakes = a.findings
    .filter((f) => f.lapId === focusId && f.outcome === 'loss')
    .map((f) => ({ s: Math.min(f.from, f.to) * step, at: Math.min(f.from, f.to), label: f.title }));
  const byPlace = (x: RaceStop, y: RaceStop) => x.s - y.s;
  const stops = { corners: corners.sort(byPlace), mistakes: mistakes.sort(byPlace) };
  stopsKept.set(a, { focus: focusId, stops });
  return { ...stops, bookmarks };
}

/** The last stop, until the clock passes it: the arrows go on from there and not from the seconds before it. */
let landed: { from: number; to: number } | null = null;

/** To the next corner, mistake or bookmark, or the one before: the clock a few seconds ahead of it, the camera there unless it chases a car. */
export function raceJump(engine: Engine | null, forward: boolean): boolean {
  const s = useRaceStore.getState();
  const a = s.analysis;
  if (!a) return false;
  const c = useJump.getState().race;
  const all = raceStops(a, lapsShown(s).laps[lapsShown(s).watched]?.id ?? null, raceMarks(s.laps, useRaceMarks.getState()));
  const kind = all[c.kind as RaceJump]?.length ? (c.kind as RaceJump) : 'corners';
  const stops = all[kind].map((x) => ({ ...x, time: referenceTimeAt(x.s) ?? NaN })).filter((x) => Number.isFinite(x.time));
  const now = raceClock.time;
  const base = landed && now >= landed.from - 0.05 && now <= landed.to + 0.05 ? landed.to : now;
  const i = stopFrom(stops.map((x) => x.time), base, forward);
  if (i < 0) {
    toast(t('replay.events.noMore'), 'info', 1600, 'value');
    return false;
  }
  const { time, at, label } = stops[i];
  const from = Math.max(0, time - c.lead);
  raceClock.set(from);
  landed = { from, to: time };
  if (engine && c.camera && s.follow === null) {
    const { alignment } = a;
    const ref = alignment.laps.find((l) => l.lap === alignment.reference)!;
    const k = Math.max(ref.first, Math.min(ref.last, at));
    engine.frameAround(ref.channels.x[k], ref.channels.y[k], ref.channels.z[k], 70);
  }
  toast(t('docks.jump.said', { kind: label, time: formatLapTime(time) }), 'info', 1800, 'value');
  return true;
}
