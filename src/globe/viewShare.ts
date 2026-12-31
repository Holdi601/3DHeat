/**
 * The globe's view as others may see it: the camera it has now, when the hand
 * last moved it, and someone whose camera it goes along with. The view
 * (`ui/globe/GlobeView.tsx`) writes and reads it every frame; the session
 * (`session/globeLive.ts`) is the other end. No store: nothing re-renders.
 */

import type { FollowMode } from '../state/replayStore';
import type { GlobeCamera } from './camera';
import type { FollowLook } from './followView';

/** Off while a session puts someone else's view in: that is not kept as this viewer's own for its next visit. */
export const globeKeep = { on: true };

/** Whose camera this view goes along with, now: the camera itself, and how the unit it follows is looked at (`FollowView.state`). */
export interface GlobeLead {
  cam: GlobeCamera;
  /** Null: it follows no unit, or one that is not here. */
  look: FollowLook | null;
}

/** Someone else's pointer on the earth. */
export interface GlobePointer {
  lat: number;
  lon: number;
  height: number;
  name: string;
  colour: string;
}

export const globeView = {
  /** The camera drawn last and when (`performance.now()`); null while no globe is open. */
  cam: null as GlobeCamera | null,
  at: 0,
  /** Where it is flying to by itself; null: nowhere. */
  to: null as GlobeCamera | null,
  /** How the followed unit is looked at; null: none is followed. */
  state: null as { mode: FollowMode; numbers: FollowLook } | null,
  /** What the pointer is over: latitude, longitude and height. */
  pointer: null as [number, number, number] | null,
  /** When this viewer last moved the view by hand. */
  handAt: -Infinity,
  /** Whose view this one goes along with, and since when: a hand that moved it later has it back. */
  leadSince: 0,
  lead: null as ((now: number) => GlobeLead | null) | null,
  /** The others' pointers now. */
  pointers: null as ((now: number) => GlobePointer[]) | null,
};
