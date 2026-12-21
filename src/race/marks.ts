/**
 * The bookmarks set on a course, in metres along it: every lap's, so another
 * lap watched keeps them. Kept in this browser under the course's name, and
 * with the laps opened from the Library in their entries there.
 */

import { create } from 'zustand';
import { lib } from '../library/api';
import { useRaceStore } from '../state/raceStore';
import type { LapTrace } from './lap';

export interface RaceMarks {
  track: string;
  at: number[];
}

const KEY = 'heat3d.race.marks';
/** Courses kept, the last used first. */
const COURSES = 300;
const NONE: number[] = [];

export const useRaceMarks = create<RaceMarks>(() => ({ track: '', at: [] }));

const trackOf = (laps: readonly LapTrace[]) => laps[0]?.track ?? laps[0]?.game ?? '';

/** The marks of the course the laps are on; another course has its own. */
export const raceMarks = (laps: readonly LapTrace[], m: RaceMarks): number[] => (m.track === trackOf(laps) ? m.at : NONE);

function kept(): Record<string, number[]> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, number[]>) : {};
  } catch {
    return {};
  }
}

const inOrder = (at: readonly unknown[]) => [...new Set(at.filter((m): m is number => typeof m === 'number' && Number.isFinite(m)))].sort((a, b) => a - b);

function keep(track: string, at: number[]): void {
  const { [track]: _, ...rest } = kept();
  const all = at.length ? { [track]: at, ...rest } : rest;
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(0, COURSES))));
  } catch {
    // Blocked storage: they last as long as the page.
  }
}

/** The laps loaded that came from the Library, and their course. */
let fromLibrary: { track: string; ids: number[] } = { track: '', ids: [] };

/** The course's bookmarks from now on. Laps that name no course keep theirs for this visit only: another course of the game could be meant. */
export function setRaceMarks(laps: readonly LapTrace[], marks: readonly number[]): void {
  const track = trackOf(laps);
  const at = inOrder(marks);
  useRaceMarks.setState({ track, at });
  if (laps[0]?.track) keep(track, at);
  if (fromLibrary.ids.length && fromLibrary.track === track) void lib.bookmarks(fromLibrary.ids, at).catch(() => {});
}

/** The laps just loaded are these items of the Library: their bookmarks join those of the course. */
export async function marksFromLibrary(ids: number[]): Promise<void> {
  const track = trackOf(useRaceStore.getState().laps);
  fromLibrary = { track, ids: fromLibrary.track === track ? [...new Set([...fromLibrary.ids, ...ids])] : ids };
  const r = await lib.bookmarks(ids).catch(() => null);
  const { laps } = useRaceStore.getState();
  if (!r?.at.length || trackOf(laps) !== track) return;
  const at = inOrder([...raceMarks(laps, useRaceMarks.getState()), ...r.at]);
  useRaceMarks.setState({ track, at });
  if (laps[0]?.track) keep(track, at);
}

/** Another course's laps: the bookmarks set there on an earlier visit. */
useRaceStore.subscribe((s, before) => {
  const track = s.laps[0]?.track;
  if (s.laps === before.laps || !track || track === useRaceMarks.getState().track) return;
  const at = kept()[track];
  useRaceMarks.setState({ track, at: Array.isArray(at) ? inOrder(at) : [] });
});
