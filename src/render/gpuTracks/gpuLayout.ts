/**
 * What the GPU tracks hand the GPU besides the store's own arrays, the same
 * for every backend that places them (the WebGPU renderer's `webgpu/tracks.ts`
 * and the native viewport's `native/nativeTracks.ts`): the per-mesh runs of
 * instances with their indirect draw arguments, and the place shader's
 * uniform (`U` in `shader.ts`), lane for lane.
 */

import { visWords } from './visibility';
import { SCOPE_ALL, SCOPE_NONE } from '../../match/together';
import { EVENT_PART, eventRange } from './events';
import { NO_CUT } from '../../cut/draw';
import { teamTintLevel } from '../../ui/teamTint';
import { peopleMove } from '../../ui/peopleMove';
import { FIXED_MESHES, FLAG_PERSON, RING_MESH, TRACK_U32, type GpuTrackStore } from './store';
import type { GpuTracksParams } from '../types';

/** Uniform bytes (`U` in `PLACE_WGSL`). */
export const TRACKS_UNIFORM_BYTES = 256;
/** In the uniform's bits (`U.m.z`): the people show through walls. The place shader does not read it. */
export const PEOPLE_BIT = 16;
export const STILL_BIT = 32;
/** Pixels across a death's marker. */
export const MARKER_PX = 9;

export interface TrackRuns {
  /** Per mesh: the first instance of its run, and how many it holds. */
  runFirst: Uint32Array;
  runRoom: Uint32Array;
  /** The `runs` binding: (first, room) a mesh, then the glyphs' run. */
  runsData: Uint32Array;
  /** The indirect draws' arguments as each frame starts: a mesh's vertex count, no instances; then the glyphs' quad. */
  argsInit: Uint32Array;
  /** Where the glyphs' run starts, and every instance there is room for. */
  glyphFirst: number;
  total: number;
}

/**
 * A run per mesh: the dart's holds every track of its domain, each ring every
 * person (`RING_MESH`); a figure's as many as it has tracks, within the triangle
 * budget. After the meshes' runs, the glyphs' (`symbols/`): one at most a track.
 */
export function trackRuns(s: GpuTrackStore, triangleBudget: number): TrackRuns {
  const M = s.meshes.length;
  const runFirst = new Uint32Array(M);
  const runRoom = new Uint32Array(M);
  const people = peopleIn(s);
  let total = 0;
  for (let m = 0; m < M; m++) {
    const tris = s.meshes[m].count / 3;
    const ring = m === RING_MESH || m === RING_MESH + 1;
    runRoom[m] = ring ? people : m < FIXED_MESHES ? s.meshTracks[m] : Math.min(s.meshTracks[m], Math.floor(triangleBudget / Math.max(1, tris)));
    runFirst[m] = total;
    total += runRoom[m];
  }
  const glyphRoom = s.tracks;
  const runsData = new Uint32Array((M + 1) * 2);
  runsData[M * 2] = total;
  runsData[M * 2 + 1] = glyphRoom;
  const glyphFirst = total;
  total += glyphRoom;
  for (let m = 0; m < M; m++) {
    runsData[m * 2] = runFirst[m];
    runsData[m * 2 + 1] = runRoom[m];
  }
  const argsInit = new Uint32Array((M + 1) * 4);
  for (let m = 0; m < M; m++) argsInit[m * 4] = s.meshes[m].count;
  argsInit[M * 4] = 6;
  return { runFirst, runRoom, runsData, argsInit, glyphFirst, total };
}

/** The tracks drawn as people with joints (`FLAG_PERSON`, a figure of their own): a ring each. */
function peopleIn(s: Pick<GpuTrackStore, 'tracks' | 'trackData'>): number {
  let n = 0;
  for (let i = 0; i < s.tracks; i++) if (s.trackData[i * TRACK_U32 + 5] & FLAG_PERSON && s.trackData[i * TRACK_U32 + 3]) n++;
  return n;
}

/** The meshes the people of the store are drawn with (its tracks with `FLAG_PERSON`), in order. */
export function personMeshes(s: Pick<GpuTrackStore, 'tracks' | 'trackData' | 'meshes'>): number[] {
  const has = new Uint8Array(s.meshes.length);
  for (let i = 0; i < s.tracks; i++) {
    const o = i * TRACK_U32;
    if (!(s.trackData[o + 5] & FLAG_PERSON) || !s.trackData[o + 3]) continue;
    for (const m of [s.trackData[o + 3] & 0xffff, s.trackData[o + 3] >>> 16, s.trackData[o + 6] & 0xffff]) has[m] = 1;
  }
  return Array.from(has.keys()).filter((m) => has[m]);
}

/** What the backend holds that the uniform depends on. */
export interface TracksUniformRoom {
  /** Trail vertices there is room for (0: no trails written), and how far off its line a skipped key may be, px (`trailWalk.ts`). */
  trailRoom: number;
  trailTolerance: number;
  /** Whether the deaths' marks are on the GPU (their pass runs). */
  marks: boolean;
}

/**
 * The place shader's uniform for a frame into `u` (`TRACKS_UNIFORM_BYTES`), as both backends
 * write it. Returns the marks' seconds (0: the marks pass does not run), whether anything
 * draws trail lines, and the stretch of events to draw.
 */
export function writeTracksUniform(
  u: ArrayBuffer,
  f: GpuTracksParams,
  viewProj: ArrayLike<number>,
  camera: ArrayLike<number>,
  room: TracksUniformRoom,
): { markSeconds: number; trailsOn: boolean; events: [first: number, count: number] } {
  const s = f.store;
  const fl = new Float32Array(u, 0, TRACKS_UNIFORM_BYTES / 4);
  const ui = new Uint32Array(u, 0, TRACKS_UNIFORM_BYTES / 4);
  fl.set(viewProj, 0);
  fl[16] = camera[0];
  fl[17] = camera[1];
  fl[18] = camera[2];
  fl[19] = f.t;
  fl[20] = f.focalPx;
  fl[21] = f.orthoPx;
  fl[22] = f.minPixels;
  fl[23] = f.stale;
  fl[24] = s.units;
  fl[25] = f.scale;
  fl[26] = f.fullPx;
  fl[27] = f.dartPx;
  ui[28] = s.tracks;
  ui[29] = s.meshes.length;
  ui[30] = room.trailRoom;
  fl[31] = room.trailTolerance;
  fl[32] = f.trailSeconds;
  const weapons = f.weapons ?? 1.5;
  fl[33] = weapons > 0 ? weapons : -1;
  const markSeconds = room.marks ? (f.markerSeconds ?? 0) : 0;
  fl[34] = markSeconds;
  fl[35] = MARKER_PX;
  ui[36] = s.markers?.count ?? 0;
  ui[37] = f.visible ? 0 : 1;
  const drop = f.dropFloor ?? null;
  // `PEOPLE_BIT` is the native viewport's (`tracks.rs`); bit 1 drop lines, bit 2 the fog off (held where last seen: `TeamSettings.fogMode`), then the team colour on people (two bits); `STILL_BIT`: everybody stands and glides (`ui/peopleMove.ts`).
  ui[38] = (drop === null ? 0 : 1) | (f.fogOff ? 2 : 0) | (teamTintLevel() << 2) | (f.people ? PEOPLE_BIT : 0) | (peopleMove() ? 0 : STILL_BIT);
  fl[39] = drop ?? 0;
  // The playhead past what its f32 holds (2 ms at five hours: half a metre at 250 m/s), and where the aim keys start.
  fl[40] = f.t - fl[19];
  ui[41] = s.trackData.length;
  ui[42] = f.visible && f.visible.length > visWords(s) ? visWords(s) : 0;
  // Not read by the place shader: this view's detail distance, for a video member's picture (`member_view.rs`).
  fl[43] = f.detailDistance ?? 0;
  fl[44] = f.farMode ?? 0;
  fl[45] = f.symbolThreshold ?? 36;
  fl[46] = f.symbolPx ?? 28;
  fl[47] = f.weaponDrops ? 1 : 0;
  // Which of the store's events may be under way now (`events.ts`): the first and how many; none while weapons are hidden.
  const scope = f.effectScope ?? SCOPE_ALL;
  const kinds = f.eventKinds ?? 'all';
  const [first, count] = weapons > 0 && kinds !== 'none' && scope !== SCOPE_NONE ? eventRange(s.events, f.t) : [0, 0];
  ui[48] = first;
  ui[49] = count;
  // Whose (`match/together.ts`), and in its fraction which kinds (`events.ts` EVENT_PART).
  fl[50] = scope + EVENT_PART[kinds];
  // The cut, and the one track it never takes.
  ui[51] = f.keep !== undefined && f.keep >= 0 ? f.keep + 1 : 0;
  fl.set(f.cut ?? NO_CUT, 52);
  return { markSeconds, trailsOn: f.trailSeconds > 0 || weapons > 0 || markSeconds > 0 || drop !== null, events: [first, count] };
}
