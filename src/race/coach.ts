/**
 * What a lap simulation says of a lap: the best lap it finds for the same car, and for every corner how far the lap is
 * from it, what of that is the driver, what the line, and what the simulation itself cannot be sure of.
 *
 * A simulation runs outside the viewer and knows its game; its result is an ordinary lap file (`heat3d-lap`: the best
 * lap, drawn as a ghost beside the recording) with a `coach` block. Nothing in here knows a game or its physics: the
 * numbers are shown as they come, and only the words are made here, so they are in the reader's language.
 */

import { num, t } from '../i18n';
import { lengthSaid, speedSaid } from '../state/unitsStore';
import type { Alignment } from './align';
import type { LapTrace } from './lap';

/** One thing to change, with its size. */
export type CoachChange =
  | { kind: 'brakeLater'; metres: number }
  | { kind: 'carrySpeed'; kmh: number }
  | { kind: 'driveOut'; kmh: number }
  /** Metres to the outside (+) or the inside (-) of the corner. */
  | { kind: 'line'; turnIn: number; middle: number; exit: number };

export type CoachCertainty = 'high' | 'medium' | 'low';

type Point = [number, number, number];

export interface CoachCorner {
  corner: number;
  direction: 'left' | 'right';
  /** World positions: the first braking for the corner, the slowest point of the best lap, the next braking. */
  start: Point;
  middle: Point;
  end: Point;
  /** The lap's time here and the best lap's, first braking to next braking (s). */
  seconds: number;
  best: number;
  /** `seconds - best`: what of it is the driving on the lap's own line, and what a better line. */
  driver: number;
  line: number;
  /** How much faster still the car is on paper here: shown by nobody, so not promised. */
  unproven: number;
  certainty: CoachCertainty;
  /** The recorded lap that comes closest to the best lap here, and how far off it is (s). */
  closest?: { name: string; seconds: number };
  /** How far what is not known about the lap can move this corner (s). */
  unsure: number;
  /** The next step: one change, no further than a driver of this lap can go, and what it gains (s). */
  next?: { change: CoachChange; gain: number; shownIn?: number };
}

export interface CoachSetupChange {
  kind: 'wing' | 'antiRollFront' | 'antiRollRear' | 'brakeBias' | 'finalDrive';
  from: number;
  to: number;
  unit: string;
}

/** What a recording leaves open. */
export type CoachMissing = (typeof MISSING)[number];
const MISSING = ['setup', 'setupGuessed', 'fuel', 'tyres', 'compound', 'crew', 'trackGrip', 'air', 'driver', 'car', 'parts', 'wet', 'damage', 'ownLaps', 'gap'] as const;
export type CoachInfluence = (typeof INFLUENCES)[number];
const INFLUENCES = ['fuel', 'tyre-temp', 'tyre-pressure', 'track-grip'] as const;
/** Parts of a car a simulation may leave out. */
export type CoachPart = (typeof PARTS)[number];
const PARTS = ['hybrid', 'drs', 'movingWings'] as const;

export interface Coach {
  /** Whose lap was judged, and its time (s). */
  driver: string;
  seconds: number;
  /** The best lap (s), and the car's lap on paper (s). */
  best: number;
  paper: number;
  /** Every recorded lap the simulation was checked against: whose, how good the driver is, its time. */
  laps: { name: string; level: string; seconds: number }[];
  /** Numbered corners in the order of the track. */
  corners: CoachCorner[];
  /** Corner numbers, the biggest next step first. */
  order: number[];
  /** What is not known, and how far each can move the best lap (s); 0 where nobody can say. */
  missing: { kind: CoachMissing; seconds: number; parts?: CoachPart[]; corners?: number[] }[];
  /** What the car carried or drove on that cost the best lap time (s), worked out with the game's own values; `checked` when real laps confirmed the size. */
  influences: { id: CoachInfluence; seconds: number; level?: number; factor?: number; checked?: boolean }[];
  setup?: { known: boolean; guessed: boolean; gain: number; changes: CoachSetupChange[] };
}

const MOST = 200;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, MOST) : []);
const fin = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown, most = 120): string => (typeof v === 'string' ? v.slice(0, most) : '');
const point = (v: unknown): Point | undefined => (Array.isArray(v) && v.length === 3 && v.every((x) => fin(x) !== undefined) ? (v as Point) : undefined);

function readChange(v: unknown): CoachChange | undefined {
  const c = obj(v);
  const [m, k] = [fin(c.metres), fin(c.kmh)];
  if (c.kind === 'brakeLater' && m !== undefined) return { kind: 'brakeLater', metres: m };
  if ((c.kind === 'carrySpeed' || c.kind === 'driveOut') && k !== undefined) return { kind: c.kind, kmh: k };
  if (c.kind === 'line') return { kind: 'line', turnIn: fin(c.turnIn) ?? 0, middle: fin(c.middle) ?? 0, exit: fin(c.exit) ?? 0 };
  return undefined;
}

function readCorner(v: unknown): CoachCorner | undefined {
  const c = obj(v);
  const [corner, seconds, best, driver, line] = [fin(c.corner), fin(c.seconds), fin(c.best), fin(c.driver), fin(c.line)];
  const [start, middle, end] = [point(c.start), point(c.middle), point(c.end)];
  if (corner === undefined || seconds === undefined || best === undefined || driver === undefined || line === undefined || !start || !middle || !end) return undefined;
  const near = Array.isArray(c.closest) ? { name: str(c.closest[0]), seconds: fin(c.closest[1]) } : undefined;
  const next = obj(c.next);
  const change = readChange(next.change);
  const gain = fin(next.gain);
  return {
    corner,
    direction: c.direction === 'left' ? 'left' : 'right',
    start,
    middle,
    end,
    seconds,
    best,
    driver,
    line,
    unproven: fin(c.unproven) ?? 0,
    unsure: Math.max(0, fin(c.unsure) ?? 0),
    certainty: c.certainty === 'high' || c.certainty === 'medium' ? c.certainty : 'low',
    ...(near?.name && near.seconds !== undefined ? { closest: { name: near.name, seconds: near.seconds } } : {}),
    ...(change && gain !== undefined ? { next: { change, gain, shownIn: fin(next.shownIn) } } : {}),
  };
}

const SETUP = ['wing', 'antiRollFront', 'antiRollRear', 'brakeBias', 'finalDrive'] as const;

/** The `coach` block of a lap file, checked; undefined when there is none, or none this viewer can read. */
export function readCoach(v: unknown): Coach | undefined {
  const c = obj(v);
  const lap = obj(c.lap);
  const [seconds, best] = [fin(lap.seconds), fin(c.best)];
  if (c.version !== 1 || seconds === undefined || best === undefined) return undefined;
  const corners = list(c.corners).map(readCorner).filter((x) => x !== undefined);
  if (!corners.length) return undefined;
  const has = new Set(corners.filter((x) => x.next).map((x) => x.corner));
  const s = obj(c.setup);
  const changes = list(s.changes).flatMap((x): CoachSetupChange[] => {
    const o = obj(x);
    const kind = SETUP.find((k) => k === o.kind);
    const [from, to] = [fin(o.from), fin(o.to)];
    return kind && from !== undefined && to !== undefined ? [{ kind, from, to, unit: str(o.unit, 12) }] : [];
  });
  return {
    driver: str(lap.driver),
    seconds,
    best,
    paper: fin(c.paper) ?? best,
    laps: list(c.laps).flatMap((x) => {
      const o = obj(x);
      const sec = fin(o.seconds);
      return sec === undefined ? [] : [{ name: str(o.name), level: str(o.level), seconds: sec }];
    }),
    corners,
    order: [...new Set(list(c.order).filter((k): k is number => has.has(k as number)))],
    missing: list(c.missing ?? obj(c.unsure).missing).flatMap((x): Coach['missing'] => {
      const o = obj(x);
      const kind = MISSING.find((k) => k === o.kind);
      const sec = fin(o.seconds);
      const parts = PARTS.filter((k) => list(o.parts).includes(k));
      // How much damage costs depends on what broke: said without a number.
      if (kind === 'damage') return [{ kind, seconds: 0 }];
      // Corners the recorder lost a piece of: they are not in the list, so say which.
      if (kind === 'gap') {
        const lost = list(o.corners).filter((k): k is number => Number.isInteger(k) && (k as number) > 0 && !corners.some((x) => x.corner === k));
        return lost.length ? [{ kind, seconds: 0, corners: lost }] : [];
      }
      return kind && sec !== undefined && sec > 0 && (kind !== 'parts' || parts.length) ? [{ kind, seconds: sec, ...(kind === 'parts' ? { parts } : {}) }] : [];
    }),
    influences: list(c.influences).flatMap((x): Coach['influences'] => {
      const o = obj(x);
      // As the file writes it (docs/influences.md), or as it is in memory.
      const id = INFLUENCES.find((k) => k === (o.inflId ?? o.id));
      const [sec, level, factor] = [fin(o.inflSeconds ?? o.seconds), fin(o.inflLevel ?? o.level), fin(o.inflFactor ?? o.factor)];
      if (!id || sec === undefined || sec < 0.01 || (id === 'fuel' ? level === undefined : factor === undefined)) return [];
      return [{ id, seconds: sec, ...(level !== undefined ? { level } : {}), ...(factor !== undefined ? { factor } : {}), ...(o.inflChecked === true || o.checked === true ? { checked: true } : {}) }];
    }),
    ...(c.setup ? { setup: { known: s.known === true, guessed: s.guessed === true || s.from === 'guessed', gain: fin(s.gain) ?? 0, changes } } : {}),
  };
}

/** A coach block as it is in memory, from another member's lap: checked like a file's. */
export function sharedCoach(v: unknown): Coach | undefined {
  const c = obj(v);
  return readCoach({
    ...c,
    version: 1,
    lap: { driver: c.driver, seconds: c.seconds },
    corners: list(c.corners).map((x) => {
      const k = obj(x);
      const near = obj(k.closest);
      return { ...k, closest: [near.name, near.seconds] };
    }),
  });
}

/** A coach block's places turned out of mirror image with its lap (`turnLap`). */
export function turnCoach(c: Coach): void {
  for (const k of c.corners) for (const p of [k.start, k.middle, k.end]) p[2] = 0 - p[2];
}

/** How far off the best lap can be (s): everything that is not known together. */
export const offBy = (c: Coach): number => Math.hypot(...c.missing.map((m) => m.seconds));

/** A lap by its name, as the sentences take it after "in": a driver's, or its place in the recording (`#4`, `LapTrace.place`). */
export function lapName(name: string): string {
  const n = /^#(\d+)$/.exec(name);
  return n ? t('race.ui.coach.lapNo', { n: n[1] }) : t('race.ui.coach.lapOf', { name });
}

/** One sentence: what to do in the corner and what it gives. Whose lap it speaks of is always named. */
export function stepSentence(c: Coach, k: CoachCorner): string {
  const n = k.next;
  const name = lapName(c.driver);
  if (!n) return t('race.ui.coach.step.none', { corner: k.corner, name });
  const gain = num(n.gain, 2);
  const at = { corner: k.corner, name, gain };
  const ch = n.change;
  let text: string;
  switch (ch.kind) {
    case 'brakeLater':
      text = t('race.ui.coach.step.brakeLater', { ...at, distance: lengthSaid(ch.metres) });
      break;
    case 'carrySpeed':
      text = t('race.ui.coach.step.carrySpeed', { ...at, speed: speedSaid(ch.kmh / 3.6) });
      break;
    case 'driveOut':
      text = t('race.ui.coach.step.driveOut', { ...at, speed: speedSaid(ch.kmh / 3.6) });
      break;
    case 'line': {
      // the one place where the line is furthest off says it plainest
      const [where, by] = ([['turnIn', ch.turnIn], ['middle', ch.middle], ['exit', ch.exit]] as const).reduce((a, b) => (Math.abs(b[1]) > Math.abs(a[1]) ? b : a));
      text = t('race.ui.coach.step.line', { ...at, distance: lengthSaid(Math.abs(by), 1), where, side: by > 0 ? 'out' : 'in' });
    }
  }
  return n.shownIn && n.shownIn !== k.corner ? `${text} ${t('race.ui.coach.step.shown', { name, corner: n.shownIn })}` : text;
}

/** How sure the corner's gap is, in words, by the recorded lap that comes closest to it. */
export function certaintySentence(k: CoachCorner): string {
  const c = k.closest;
  if (!c) return t('race.ui.coach.sure.alone');
  // Close to a recorded lap, but too little is known of the lap itself.
  if (k.certainty === 'low' && c.seconds / k.best < 0.03) return t('race.ui.coach.sure.doubt');
  if (c.seconds <= 0.005) return t('race.ui.coach.sure.driven', { name: lapName(c.name) });
  const by = { name: lapName(c.name), seconds: num(c.seconds, 2) };
  if (k.certainty === 'high') return t('race.ui.coach.sure.high', by);
  return k.certainty === 'medium' ? t('race.ui.coach.sure.medium', by) : t('race.ui.coach.sure.low', by);
}

/** Where on the reference a place of the coach's is: the grid index nearest to it. */
export function gridIndex(a: Alignment, p: Point): number {
  const ref = a.laps.find((l) => l.lap === a.reference);
  if (!ref) return 0;
  const { x, z } = ref.channels;
  let best = ref.first;
  let d = Infinity;
  for (let i = ref.first; i <= ref.last; i++) {
    const e = (x[i] - p[0]) ** 2 + (z[i] - p[2]) ** 2;
    if (e < d) [d, best] = [e, i];
  }
  return best;
}

/** The recorded lap a simulated best lap among them was made for: the one with its time. */
export function lapMeant(laps: LapTrace[]): LapTrace | null {
  const coach = laps.filter((l) => l.coach).at(-1)?.coach;
  if (!coach) return null;
  const off = (l: LapTrace) => Math.abs(l.seconds - coach.seconds);
  const near = laps.filter((l) => !l.coach && off(l) < 0.05).sort((a, b) => off(a) - off(b));
  return near[0] ?? null;
}
