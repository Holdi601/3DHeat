/**
 * The World map's camera in a session. Each member with the map open says
 * where its camera is, which unit it goes along with and how it looks at it,
 * and what its pointer is over: live `clock` messages of their own key
 * (`k: 'globe'`, passed on, never kept, as `followLive.ts`), a few a second
 * while something moves - the server's allowance of view messages is shared
 * with everything else a member says.
 *
 * The others see the pointer. A member who follows that member's camera goes
 * along: the camera shown between the tellings (`timedTrack.ts`), or, when it
 * is on a unit that is here too, the same unit followed on this viewer's own
 * map every frame, looked at in the same way. Any hand on the map takes the
 * camera back (`SessionLayer.tsx`), as in the other tabs.
 *
 * While a recording that may not go to the others is what the view shows - it
 * goes along with a unit of it, flies there, or has its area in sight - the
 * camera and the pointer would say where on the earth it is: only that they
 * are held is told, and the followers keep the view they have. The same for a
 * file opened on the map itself, until its owner says yes to its own question
 * (`mayGoOut`, `place`): one's own positions may show where one lives.
 */

import { create } from 'zustand';
import type { GlobeCamera } from '../globe/camera';
import type { FollowLook } from '../globe/followView';
import { useGlobeLayers } from '../globe/layerStore';
import { useGlobeUnits } from '../globe/unitsStore';
import { globeView, type GlobeLead, type GlobePointer } from '../globe/viewShare';
import { FOLLOW_MODES, useReplayStore, type FollowMode } from '../state/replayStore';
import { mayGoOut, nothingOut } from './goesOut';
import { useStore } from '../state/store';
import { TimedTrack } from './timedTrack';

/** Said at most this often, ms; and again this often while nothing moves (someone who joined later, a lost one). */
export const EVERY_MS = 220;
export const KEEP_MS = 2500;
/** Said this many times more after a motion ended: the last way must not be carried on. */
const STILL_AGAIN = 2;

interface Said {
  /** The server's time it was taken, ms. */
  t: number;
  /** The camera shows something not shared: it is not told, `cam` is the last one that was. */
  held?: boolean;
  /** Latitude, longitude, height, log of the range, heading, tilt. */
  cam: number[];
  /** The unit it goes along with, by name, the view, the second unit, and how it is looked at. */
  on: { person: string; mode: FollowMode; other: string | null; look: number[] } | null;
  pointer: [number, number, number] | null;
}

const TAU = 2 * Math.PI;
const round = (v: number, d: number) => Number(v.toFixed(d));
const finite = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 1e9);
const text = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : null);

const labels = () => useStore.getState().dataset?.personLabels ?? [];

/** Whether a camera has some of a box (south, west, north, east) in sight, or close by: seen from high up, that is much of the earth. */
export function inSight(cam: Pick<GlobeCamera, 'lat' | 'lon' | 'range'>, [s, w, n, e]: readonly [number, number, number, number]): boolean {
  const lat = Math.max(s, Math.min(n, cam.lat));
  // From the box's middle, the short way round the earth; then to its edge.
  const off = ((((cam.lon - (w + e) / 2) % 360) + 540) % 360) - 180;
  const lon = Math.max(0, Math.abs(off) - Math.max(0, e - w) / 2);
  const rad = Math.PI / 180;
  const h = Math.sin(((cam.lat - lat) * rad) / 2) ** 2 + Math.cos(cam.lat * rad) * Math.cos(lat * rad) * Math.sin((lon * rad) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h))) < 1.5 * cam.range;
}

const shows = (box: Parameters<typeof inSight>[1] | undefined): boolean => !!box && [globeView.cam, globeView.to].some((c) => c && inSight(c, box));
/** The rows on the map are those of the recording on screen. */
const ofRecording = (): boolean => useGlobeLayers.getState().from !== null && useGlobeLayers.getState().from === useStore.getState().dataset;

/** Whether this viewer's view would tell where the loaded recording is. */
function showsRecording(): boolean {
  const u = useGlobeUnits.getState();
  return (u.follow && u.picked !== null) || shows(u.recording?.box) || (ofRecording() && shows(useGlobeLayers.getState().data?.box));
}

/** What else is in view that only this viewer has: a file opened on the map, the rows of a recording that is no longer on screen. As a key. */
function showsFile(): string {
  const { data, shapes, loads } = useGlobeLayers.getState();
  const seen = [loads.data && !ofRecording() && shows(data?.box) ? loads.data : 0, loads.shapes && shows(shapes?.box) ? loads.shapes : 0].filter(Boolean);
  return seen.length ? `place|${seen.join()}` : '';
}
/** Whether it may be told where that is; asked first. */
function fileMayGo(): boolean {
  const key = globeView.cam ? showsFile() : '';
  if (!key) nothingOut('place');
  return !key || mayGoOut({ kind: 'place', key, n: 1 });
}

/** Whose camera is held back: this viewer's own (`mine`: for its recording, or a file it opened on the map), and the members' by their ids. */
export const useGlobeHeld = create<{ mine: false | 'recording' | 'file'; of: number[] }>(() => ({ mine: false, of: [] }));
const holdMine = (mine: false | 'recording' | 'file'): void => {
  if (useGlobeHeld.getState().mine !== mine) useGlobeHeld.setState({ mine });
};
const holdOf = (id: number, held: boolean): void => {
  const { of } = useGlobeHeld.getState();
  if (of.includes(id) !== held) useGlobeHeld.setState({ of: held ? [...of, id] : of.filter((x) => x !== id) });
};

/** This viewer's camera on the map now; null: the map is not open. `names`: the units it goes along with may be named. */
function mine(names: boolean): Omit<Said, 't'> | null {
  const { cam, state } = globeView;
  if (!cam) return null;
  const u = useGlobeUnits.getState();
  const person = names && state && u.follow && u.picked !== null ? labels()[u.picked] : undefined;
  return {
    cam: [round(cam.lat, 8), round(cam.lon, 8), round(cam.height, 2), round(Math.log(cam.range), 5), round(cam.heading, 5), round(cam.tilt, 5)],
    on: person === undefined ? null : { person, mode: state!.mode, other: u.target === null ? null : (labels()[u.target] ?? null), look: state!.numbers.map((x, i) => round(i ? x : Math.log(x), 5)) },
    pointer: globeView.pointer && [round(globeView.pointer[0], 7), round(globeView.pointer[1], 7), round(globeView.pointer[2], 1)],
  };
}

let last = '';
let lastSent = -Infinity;
let again = 0;

/**
 * Called ten times a second: a message when something moved, when it was due, and `room` says the member may.
 * `serverNow`: the server's clock, ms. `names`: what the recording says may go to the others (`goesOut.ts`); without,
 * the camera goes by its place alone, and not at all while it shows where the recording is.
 */
export function globeLiveTick(now: number, serverNow: number, room: boolean, names: boolean, send: (json: string) => void): void {
  const file = !fileMayGo();
  const held = !names && globeView.cam !== null && showsRecording() ? 'recording' : file && 'file';
  holdMine(held);
  const m = held ? null : mine(names);
  const body = held ? '{"h":1}' : m ? JSON.stringify({ c: m.cam, ...(m.on ? { p: m.on.person, m: m.on.mode, o: m.on.other, l: m.on.look } : {}), ...(m.pointer ? { q: m.pointer } : {}) }) : '';
  if (!body && !last) return;
  const moved = body !== last;
  if (now - lastSent < EVERY_MS || (moved && !room)) return;
  if (moved) again = body ? STILL_AGAIN : 1;
  else if (again > 0) again--;
  else if (!body || now - lastSent < KEEP_MS) return;
  last = body;
  lastSent = now;
  // The camera is the one of the frame drawn last, a moment ago.
  const t = Math.round(serverNow - Math.max(0, Math.min(200, now - globeView.at)));
  send(body ? `{"k":"globe","t":${t},${body.slice(1)}` : '{"k":"globe","e":1}');
}

/** A message read back; null: it says the map is closed, or nothing that holds; undefined: not one of these. */
export function readGlobe(json: string): Said | null | undefined {
  if (!json.startsWith('{"k":"globe"')) return undefined;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  const { c, t } = m;
  if (typeof t !== 'number' || !Number.isFinite(t)) return null;
  if (m.h === 1) return { t, held: true, cam: [], on: null, pointer: null };
  if (!finite(c, 6)) return null;
  const [lat, lon, height, range, , tilt] = c;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 360 || Math.abs(height) > 1e6 || range < 0 || range > 20 || tilt < 0 || tilt > Math.PI) return null;
  const person = text(m.p);
  const look = m.l;
  const q = m.q;
  return {
    t,
    cam: c,
    on: person !== null && finite(look, 8) && look[0] > -3 && look[0] < 20 ? { person, mode: FOLLOW_MODES.includes(m.m as FollowMode) ? (m.m as FollowMode) : 'chase', other: text(m.o), look } : null,
    pointer: finite(q, 3) && Math.abs(q[0]) <= 90 && Math.abs(q[1]) <= 360 ? [q[0], q[1], q[2]] : null,
  };
}

/** From one place to the other in a moment: a cut. Compared with how far the camera is from the ground. */
const farApart = (a: number[], b: number[]): boolean => {
  const metres = 111_000 * Math.hypot(b[0] - a[0], (b[1] - a[1]) * Math.cos((a[0] * Math.PI) / 180));
  return metres > 6 * Math.exp(Math.max(a[3], b[3])) || Math.abs(a[3] - b[3]) > 2.5;
};

interface Peer {
  said: Said;
  cam: TimedTrack;
  look: { of: string; track: TimedTrack } | null;
  pointer: TimedTrack;
  /** The pointer last moved, `performance.now()`. */
  pointed: number;
}
const peers = new Map<number, Peer>();
let serverNow: () => number = () => Date.now();
export const setGlobeClock = (f: () => number): void => {
  serverNow = f;
};

export function receiveGlobeLive(from: number, json: string, now = performance.now()): boolean {
  const s = readGlobe(json);
  if (s === undefined) return false;
  if (s === null) {
    globeLiveGone(from);
    return true;
  }
  holdOf(from, s.held === true);
  let p = peers.get(from);
  if (!p) peers.set(from, (p = { said: s, cam: new TimedTrack({ 1: 360, 4: TAU }, farApart), look: null, pointer: new TimedTrack({ 1: 360 }, () => false), pointed: now }));
  if (s.pointer && s.pointer.join() !== p.said.pointer?.join()) {
    if (!p.said.pointer) p.pointer = new TimedTrack({ 1: 360 }, () => false);
    p.pointed = now;
  }
  // Held: it stands where it was last told.
  if (s.held) s.cam = p.said.cam;
  p.said = s;
  // A clock that is off by so much is none: later tellings must not be held back by it.
  const server = serverNow();
  if (Math.abs(s.t - server) > 30_000) return true;
  if (s.cam.length) p.cam.push(s.t, s.cam, server);
  if (s.pointer) p.pointer.push(s.t, s.pointer, server);
  if (s.on) {
    const of = `${s.on.person}|${s.on.mode}`;
    if (p.look?.of !== of) p.look = { of, track: new TimedTrack({ 1: TAU, 3: TAU, 5: TAU, 7: TAU }, () => false) };
    p.look.track.push(s.t, s.on.look, server);
  } else p.look = null;
  return true;
}

export const globeLiveGone = (id: number): void => {
  peers.delete(id);
  holdOf(id, false);
};
/** Whose map is open, as last heard. */
export const onGlobe = (): number[] => [...peers.keys()];

export function clearGlobeLive(): void {
  peers.clear();
  useGlobeHeld.setState({ mine: false, of: [] });
  last = '';
  lastSent = -Infinity;
  again = 0;
  releaseGlobe();
}

/** A pointer that rests fades out after this long, ms. */
const POINTER_MS = 6000;

/** The others' pointers as they are shown now; `who`: a member's name and colour. */
export function globePointers(now: number, who: (id: number) => { name: string; colour: string }): GlobePointer[] {
  const out: GlobePointer[] = [];
  for (const [id, p] of peers) {
    if (!p.said.pointer || now - p.pointed > POINTER_MS) continue;
    const q = p.pointer.shown(serverNow(), now);
    if (q) out.push({ lat: q[0], lon: q[1], height: q[2], ...who(id) });
  }
  return out;
}

// ------------------------------------------------------------ the follower's side

/** What the mirror last set here, null while it sets nothing. */
let mirrored: string | null = null;
const keyNow = () => {
  const u = useGlobeUnits.getState();
  return u.follow ? `${u.picked}|${useReplayStore.getState().followMode}|${u.target}` : '';
};

/**
 * This viewer goes along with member `id`'s camera on the map; called every frame. False: that member's map is not
 * open, or nothing was heard of it yet.
 */
export function mirrorGlobe(id: number, since: number): boolean {
  const p = peers.get(id);
  if (!p) {
    globeView.lead = null;
    return false;
  }
  globeView.leadSince = since;
  globeView.lead ??= (now) => {
    const q = peers.get(id);
    const c = q?.cam.shown(serverNow(), now);
    if (!q || !c) return null;
    const cam: GlobeLead['cam'] = { lat: Math.max(-90, Math.min(90, c[0])), lon: ((((c[1] + 180) % 360) + 360) % 360) - 180, height: c[2], range: Math.exp(c[3]), heading: c[4], tilt: c[5] };
    const l = mirrored ? q.look?.track.shown(serverNow(), now) : null;
    return { cam, look: l ? ([Math.exp(l[0]), ...l.slice(1)] as unknown as FollowLook) : null };
  };
  const { on } = p.said;
  const names = labels();
  const picked = on ? names.indexOf(on.person) : -1;
  const u = useGlobeUnits.getState();
  if (on && picked >= 0 && u.recording && u.on) {
    const at = on.other === null ? -1 : names.indexOf(on.other);
    const target = at >= 0 ? at : null;
    if (useReplayStore.getState().followMode !== on.mode) useReplayStore.setState({ followMode: on.mode });
    if (u.picked !== picked || !u.follow || u.target !== target) u.set({ picked, follow: true, target });
    mirrored = keyNow();
  } else if (mirrored) {
    mirrored = null;
    u.set({ picked: null, follow: false, target: null });
  }
  return true;
}

/** A unit picked, let go or looked at another way by hand since the mirror set it: this viewer has its camera back. */
export const globeOwnChange = (): boolean => mirrored !== null && keyNow() !== mirrored;

/** The follow ended: the camera stays where it is, free. */
export function releaseGlobe(): void {
  globeView.lead = null;
  if (mirrored === null) return;
  const same = keyNow() === mirrored;
  mirrored = null;
  if (same) useGlobeUnits.getState().set({ follow: false, target: null });
}
