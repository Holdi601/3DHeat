/**
 * "Figure detail distance": how far away the figures keep their detailed models (`detail.ts`). Each viewer's own,
 * kept per browser and never part of a session's shared view: in a session every member's figures take their detail
 * from that member's own camera and this member's own setting (user test 2026-12-12, S1/M1) - a member watching as
 * video sends it with its camera, and the host's app builds that member's figures with it (`render/memberFigures.ts`).
 *
 * `now`: the distance in force, as the engine last reported it - lower than the setting while the governors hold the
 * detailed builds back to keep frames smooth (many units, a slow graphics card); the settings say so.
 */

import { create } from 'zustand';
import { inApp } from '../appHost';
import { clampDistance, DETAIL_DISTANCE_DEFAULT, distanceMax } from './detail';

const KEY = 'heat3d.figureDetailDistance';

function saved(): number {
  try {
    const v = localStorage.getItem(KEY);
    return v === null ? DETAIL_DISTANCE_DEFAULT : clampDistance(Number(v), distanceMax(inApp()));
  } catch {
    return DETAIL_DISTANCE_DEFAULT;
  }
}

interface DetailDistance {
  /** The setting. */
  distance: number;
  /** The distance in force (the engine's report); equal to `distance` while frames have room. */
  now: number;
  set: (d: number) => void;
}

export const useDetailDistance = create<DetailDistance>((set) => ({
  distance: saved(),
  now: saved(),
  set: (d) => {
    // A browser up to its cap, the app as far as it is set (its hardware then decides, through the governors).
    const distance = clampDistance(d, distanceMax(inApp()));
    try {
      localStorage.setItem(KEY, String(distance));
    } catch {
      // Blocked storage: this visit only.
    }
    set({ distance, now: distance });
  },
}));

/** The engine's report of the distance in force (only a change worth showing goes to the store). */
export function reportDistanceNow(now: number): void {
  const s = useDetailDistance.getState();
  const v = Math.round(Math.min(s.distance, now) * 20) / 20;
  if (Math.abs(v - s.now) >= 0.05) useDetailDistance.setState({ now: v });
}
