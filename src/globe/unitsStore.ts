/**
 * The loaded recording's units on the globe: whether they show, the replay's
 * clock, and who is picked. The drawing reads it every frame (`unitsLayer.ts`)
 * and tells the clock back a few times a second.
 */

import { create } from 'zustand';
import { globeKeep } from './viewShare';

export const UNIT_SPEEDS = [0.25, 0.5, 1, 2, 5, 10, 30, 60];
/** Seconds of trail behind each unit; 0: all of it, -1: none. */
export const UNIT_TRAILS = [-1, 10, 30, 60, 300, 900, 0];

/** The recording the globe can show: null while the loaded data is not placed on the earth, or has no units in time. */
export interface Recording {
  name: string;
  /** Seconds, the stretch played. */
  from: number;
  to: number;
  /** The matches in it, and the one shown (-1: all of it is one). */
  matches: string[];
  /** South, west, north, east. */
  box: [number, number, number, number];
}

export interface UnitHover {
  /** Pixels from the view's top left. */
  x: number;
  y: number;
  person: number;
  name: string;
  type: string;
  /** Metres above sea level. */
  height: number;
  /** Metres a second; NaN unknown. */
  speed: number;
}

interface Kept {
  on: boolean;
  trail: number;
  names: boolean;
  /** Shots, explosions and fires. */
  shots: boolean;
}

interface UnitsState extends Kept {
  recording: Recording | null;
  /** Seconds of the recording. */
  at: number;
  playing: boolean;
  speed: number;
  session: number;
  picked: number | null;
  /** The camera goes along with the picked unit. */
  follow: boolean;
  /** The second unit, for the views that look at one (`followView.ts`). */
  target: number | null;
  hover: UnitHover | null;
  set: (p: Partial<Omit<UnitsState, 'set'>>) => void;
}

const KEY = 'heat3d.globe.units';

function load(): Kept {
  const usual: Kept = { on: true, trail: 60, names: true, shots: true };
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Kept>;
    return { on: v.on !== false, trail: UNIT_TRAILS.includes(v.trail as number) ? v.trail! : usual.trail, names: v.names !== false, shots: v.shots !== false };
  } catch {
    return usual;
  }
}

export const useGlobeUnits = create<UnitsState>((set) => ({
  ...load(),
  recording: null,
  at: 0,
  playing: false,
  speed: 1,
  session: -1,
  picked: null,
  follow: false,
  target: null,
  hover: null,
  set: (p) => set(p),
}));

useGlobeUnits.subscribe((s, p) => {
  if (!globeKeep.on) return;
  if (s.on === p.on && s.trail === p.trail && s.names === p.names && s.shots === p.shots) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ on: s.on, trail: s.trail, names: s.names, shots: s.shots }));
  } catch {
    // Private mode: the choice lasts this visit.
  }
});

/**
 * The recording's clock itself, to the frame: the store hears of it a few times
 * a second only. In a session it may play from the session's one clock
 * (`session/viewSlicesGlobe.ts`).
 */
export const unitsClock = {
  time: 0,
  /** What the store was last told: anything else there is a seek. */
  told: 0,
  /** Counts the seeks. */
  seeks: 0,
  session: null as (() => number | null) | null,
  /** The session's clock and match count, not the one of the other tabs, when the map opens: the others are on it already. */
  held: () => false as boolean,
  /** This viewer goes its own way in a shared session: the others' match neither stops nor moves when it opens or leaves the map. */
  apart: () => false as boolean,
};

useGlobeUnits.subscribe((s) => {
  if (s.at === unitsClock.told) return;
  unitsClock.time = unitsClock.told = s.at;
  unitsClock.seeks++;
});

/** Whether the recording's units are on the globe now. */
export const unitsShown = (s: Pick<UnitsState, 'on' | 'recording'>): boolean => s.on && s.recording !== null;

let flownTo = '';

/** Whether the view should go to this recording now: once for each, so coming back to the tab leaves the view as it was. */
export function firstLook(s: Pick<UnitsState, 'on' | 'recording'> = useGlobeUnits.getState()): boolean {
  if (!unitsShown(s)) return false;
  const r = s.recording!;
  const key = [r.name, ...r.box].join('|');
  if (key === flownTo) return false;
  flownTo = key;
  return true;
}

/** Plays or pauses; at the end it starts again. */
export function playUnits(playing?: boolean): void {
  const s = useGlobeUnits.getState();
  if (!s.recording) return;
  const on = playing ?? !s.playing;
  s.set({ playing: on, ...(on && s.at >= s.recording.to ? { at: s.recording.from } : {}) });
}
