/**
 * What a camera follows, as part of that camera (user test 2026-12-12, S5): the unit followed in the match replay (by
 * its name, its camera way, distance and the second unit of the padlock and target views) and the car chased in the
 * race view. Until then both were shared view settings: the host following a unit pulled EVERY member's camera onto
 * that unit, and no input of theirs could break it. Now it travels with the camera only - live `clock` messages of
 * their own key (`k: 'cam'`, passed on, never kept, as `measureLive.ts`), said when it changes and every
 * `KEEP_MS` while something is followed (a late joiner, a lost message) - and only a member who follows that
 * member's camera (`FollowDriver`) takes it up, on its own engine: the follow camera is worked out there, every frame,
 * from its own copy of the data (smooth, no camera poses over the line).
 *
 * While following, this viewer's unit and car follow mirror the leader's (`mirrorLeader`); any change of them that was
 * not the mirror (a unit picked by hand) is this viewer taking its camera back (`ownChange`). The follow ending lets
 * go of what the mirror set (`releaseMirror`), so the camera is free where it is.
 */

import { create } from 'zustand';
import { FOLLOW_MODES, useReplayStore, type FollowMode } from '../state/replayStore';
import { useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';

/** A camera's follow: the replay's unit (null: none) and the race's car (null: none). */
export interface CamFollow {
  /** The followed person's label in the data (the same data loaded twice numbers them differently). */
  person: string | null;
  unit: string | null;
  mode: FollowMode;
  distance: number;
  target: string | null;
  /** The race view's chased lap. */
  lap: string | null;
}

/** A frame at most this often while it changes, ms. */
export const EVERY_MS = 200;
/** Said again this often while something is followed, ms. */
export const KEEP_MS = 2000;
/** "Nothing followed" said again after these delays (a lost one would leave the followers on the unit), ms. */
export const NONE_AGAIN_MS = [400, 1500];

const NONE: CamFollow = { person: null, unit: null, mode: 'chase', distance: 60, target: null, lap: null };

/** The others' camera follows, by member id. */
export const useLiveFollows = create<{ follows: ReadonlyMap<number, CamFollow & { at: number }>; n: number }>(() => ({ follows: new Map(), n: 0 }));

const str = (x: unknown, max = 200): string | null => (typeof x === 'string' && x.length > 0 && x.length <= max ? x : null);

/** This viewer's camera follow now, from the stores; without the unit or the lap, whose names are the data's, while those may not go (`goesOut.ts`). */
export function myCamFollow(units = true, laps = true): CamFollow {
  const r = useReplayStore.getState();
  const labels = useStore.getState().dataset?.personLabels ?? [];
  const lap = laps ? useRaceStore.getState().follow : null;
  const follow = units ? r.follow : null;
  return {
    person: follow === null ? null : (labels[follow] ?? null),
    unit: follow === null ? null : r.followUnit,
    mode: r.followMode,
    distance: Math.round(r.followDistance * 10) / 10,
    target: follow === null ? null : r.target,
    lap: lap ?? null,
  };
}

/** Whether a follow follows anything. */
export const following = (c: CamFollow | null | undefined): boolean => !!c && (c.person !== null || c.lap !== null);

/** The frame a camera follow travels as. */
export function camJson(c: CamFollow): string {
  return following(c) ? JSON.stringify({ k: 'cam', p: c.person, u: c.unit, m: c.mode, d: c.distance, t: c.target, l: c.lap }) : '{"k":"cam","e":1}';
}

/** The frame read back (null: not one). */
export function readCam(json: string): CamFollow | null | undefined {
  if (!json.startsWith('{"k":"cam"')) return undefined;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (m.e !== undefined) return { ...NONE };
  const person = str(m.p);
  return {
    person,
    unit: person === null ? null : str(m.u),
    mode: FOLLOW_MODES.includes(m.m as FollowMode) ? (m.m as FollowMode) : 'chase',
    distance: typeof m.d === 'number' && Number.isFinite(m.d) ? Math.max(2, Math.min(20000, m.d)) : 60,
    target: person === null ? null : str(m.t),
    lap: str(m.l),
  };
}

let lastJson = '';
let lastSent = -Infinity;
let noneAgain = 0;

/** Called ten times a second with this viewer's camera follow: a frame when it changed, now and then while it holds. */
export function followLiveTick(now: number, mine: CamFollow, send: (json: string) => void): void {
  const json = camJson(mine);
  const on = following(mine);
  if (json !== lastJson) {
    // Nothing followed and nothing ever said: nothing to say.
    if (!on && lastJson === '') return;
    if (now - lastSent < EVERY_MS) return;
    lastJson = json;
    lastSent = now;
    noneAgain = 0;
    send(json);
    return;
  }
  if (on) {
    if (now - lastSent >= KEEP_MS) {
      lastSent = now;
      send(json);
    }
  } else if (noneAgain < NONE_AGAIN_MS.length && now - lastSent >= NONE_AGAIN_MS[noneAgain] - (noneAgain ? NONE_AGAIN_MS[noneAgain - 1] : 0)) {
    noneAgain++;
    lastSent = now;
    send(json);
  }
}

/** A view message from member `from` that is a camera follow: kept, and true; anything else: false. */
export function receiveFollowLive(from: number, json: string, now = performance.now()): boolean {
  const c = readCam(json);
  if (c === undefined) return false;
  if (c === null) return true;
  const follows = new Map(useLiveFollows.getState().follows);
  follows.set(from, { ...c, at: now });
  useLiveFollows.setState((s) => ({ follows, n: s.n + 1 }));
  return true;
}

/** What member `id`'s camera follows, as last heard (null: nothing, or nothing heard). */
export function leaderFollow(id: number): CamFollow | null {
  const c = useLiveFollows.getState().follows.get(id);
  return c && following(c) ? c : null;
}

/** Someone left: what their camera followed goes. */
export function followLiveGone(id: number): void {
  const follows = new Map(useLiveFollows.getState().follows);
  if (follows.delete(id)) useLiveFollows.setState((s) => ({ follows, n: s.n + 1 }));
}

/** The session ended: everything heard dropped, and this viewer's said again from scratch. */
export function clearFollowLive(): void {
  if (useLiveFollows.getState().follows.size) useLiveFollows.setState((s) => ({ follows: new Map(), n: s.n + 1 }));
  lastJson = '';
  lastSent = -Infinity;
  noneAgain = 0;
  mirrored = null;
}

// ------------------------------------------------------------ the follower's side

/** What the mirror last set here (its `myCamFollow` key), null while not mirroring. */
let mirrored: string | null = null;

// A unit is followed by its key (the person under it changes with each of its lives, `ReplayOverlay`), else by person.
const keyOf = (c: CamFollow) => `${c.unit ?? c.person}|${c.mode}|${c.target}|${c.lap}`;

/**
 * This viewer follows a leader whose camera follows `c` (null: nothing): its own unit and car follow set the same,
 * the follow cameras worked out here. Returns whether something is followed now (the leader's camera pose is then
 * not pulled towards: the engine places the camera about the unit or car).
 */
export function mirrorLeader(c: CamFollow | null): boolean {
  const r = useReplayStore.getState();
  const labels = useStore.getState().dataset?.personLabels ?? [];
  const at = c?.person ? labels.indexOf(c.person) : -1;
  // The same unit followed already (in another of its lives here, maybe): kept as it is.
  const same = !!c?.unit && c.unit === r.followUnit && r.follow !== null;
  const person = same ? r.follow : at >= 0 ? at : null;
  const unit = person !== null ? (c?.unit ?? null) : null;
  if (person !== r.follow || unit !== r.followUnit || (c && person !== null && c.mode !== r.followMode)) {
    useReplayStore.setState({ follow: person, followUnit: unit, ...(c && person !== null ? { followMode: c.mode } : {}), ...(unit ? { selected: unit } : {}) });
  }
  if (c && person !== null && Math.abs(c.distance - r.followDistance) > 0.05) r.setFollowDistance(c.distance);
  const target = person !== null ? (c?.target ?? null) : null;
  if (target !== useReplayStore.getState().target) useReplayStore.getState().setTarget(target);
  const lap = c?.lap ?? null;
  if (useRaceStore.getState().follow !== lap) useRaceStore.getState().setFollow(lap);
  mirrored = keyOf(myCamFollow());
  return person !== null || lap !== null;
}

/**
 * Whether this viewer's unit or car follow changed since the mirror set it, by something else than the mirror: a
 * unit picked or let go by hand while following someone - its camera taken back.
 */
export function ownChange(): boolean {
  return mirrored !== null && keyOf(myCamFollow()) !== mirrored;
}

/** The follow of someone's camera ended: what the mirror set goes (the camera stays where it is, free). */
export function releaseMirror(): void {
  if (mirrored === null) return;
  const was = mirrored;
  mirrored = null;
  // Only what the mirror set: a unit picked by hand since stays.
  if (keyOf(myCamFollow()) !== was) return;
  const r = useReplayStore.getState();
  if (r.follow !== null) r.stopFollow();
  if (useReplayStore.getState().target !== null) useReplayStore.getState().setTarget(null);
  if (useRaceStore.getState().follow !== null) useRaceStore.getState().setFollow(null);
}

/** Whether the mirror holds a follow now (for the probes). */
export function mirroring(): boolean {
  return mirrored !== null;
}
