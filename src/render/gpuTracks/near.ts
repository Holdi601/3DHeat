/**
 * The units big enough on screen to be figures, placed on the CPU: where the
 * GPU cannot sort units into one run a mesh (WebGL2 has no compute), it draws
 * every unit as a dart and leaves out those this finds - the few near the
 * camera - which are drawn as instanced figures the ordinary way.
 *
 * Finding them is cheap: each track's box and time span are worked out once,
 * and a track whose box is too far for its figure to reach the dart size, or
 * that is not there at the playhead, is passed over without being placed.
 * The test and the sizes are the place shader's (`shader.ts`).
 */

import { insideCut } from '../../cut/draw';
import { keptReader } from '../../data/packed';
import type { Dataset } from '../../state/types';
import { fallbackWord } from '../../figures/symbolClass';
import { FADE_FROM, farLook, WEAPON_PX } from '../symbols/lod';
import { farBelowPx } from '../../figures/detail';
import { gearUpPitch, GUN_AT, INSTANCE_STRIDE, MESH_STRIDE, NO_PITCH, spinPitch, type FigureBatch, type FigureMesh } from '../../figures/instances';
import { beforeLetGo, hasVertices } from '../../figures/meshVertices';
import type { GunNow } from '../../figures/mounts';
import { gunFrom } from './guns';
import { aimSoon, type AimNow } from '../../figures/aim';
import { emptyPose, evaluateTrack } from './evaluate';
import { farPxOf, FLAG_GUNS, FLAG_PERSON, GEAR_UP_WORD, keyTime, RING_MESH, TRACK_U32, trackDeadAt, type GpuTrackStore } from './store';
import { wreckColour } from '../../figures/wreck';
import { isGreyed, isShown, visWords } from './visibility';
import type { SliceJob } from '../../data/slices';
import { personInstance } from './people';
import { longestLook, lookAt, ridesEver, sitWords } from './moreWords';
import { ringLevel, teamTintLevel } from '../../ui/teamTint';
import { peopleMove } from '../../ui/peopleMove';

interface Boxes {
  /** Per track: box centre x, y, z, half-diagonal. */
  sphere: Float32Array;
  /** Per track: first and last key time. */
  span: Float32Array;
  /** Per track: the longest its figures are at any time. */
  longest: Float32Array;
  /** Per track, 1 where its person rides at times: its box and its keys' times say nothing of where it is then. */
  rides: Uint8Array;
}

const boxes = new WeakMap<GpuTrackStore, Boxes>();

function boxesOf(s: GpuTrackStore): Boxes {
  const b = boxes.get(s);
  if (b) return b;
  const g = boxesSteps(s);
  while (!g.next().done);
  return boxes.get(s)!;
}

/** `boxesOf` in steps, run with the store's own building (`gpuTrackStoreSliced`), so the first frame finds them made. */
export function* boxesSteps(s: GpuTrackStore): SliceJob<void> {
  if (boxes.has(s)) return;
  const T = s.tracks;
  const f32 = new Float32Array(s.trackData.buffer, s.trackData.byteOffset, s.trackData.length);
  const sphere = new Float32Array(T * 4);
  const span = new Float32Array(T * 2);
  const longest = new Float32Array(T);
  const rides = new Uint8Array(T);
  for (let i = 0; i < T; i++) {
    if ((i & 1023) === 1023) yield;
    const o = i * TRACK_U32;
    const size = 65535 * f32[o + 11];
    sphere[i * 4] = f32[o + 8] + size / 2;
    sphere[i * 4 + 1] = f32[o + 9] + size / 2;
    sphere[i * 4 + 2] = f32[o + 10] + size / 2;
    sphere[i * 4 + 3] = size * 0.8661;
    const first = s.trackData[o];
    const n = s.trackData[o + 1];
    span[i * 2] = keyTime(s, o, first);
    span[i * 2 + 1] = keyTime(s, o, first + Math.max(0, n - 1));
    longest[i] = longestLook(s.trackData, f32, T, i);
    rides[i] = ridesEver(s.trackData, T, i) ? 1 : 0;
  }
  boxes.set(s, { sphere, span, longest, rides });
}

export interface NearFrame {
  t: number;
  viewProj: Float32Array;
  camera: ArrayLike<number>;
  focalPx: number;
  orthoPx: number;
  minPixels: number;
  stale: number;
  scale: number;
  fullPx: number;
  dartPx: number;
  visible: Uint32Array | null;
  /** Weapons hidden. */
  noWeapons: boolean;
  /** Far off (`symbols/lod.ts`): 0 figure, 1 arrow, 2 symbol. */
  farMode?: number;
  /**
   * Write positions relative to this point rather than absolute: placed in
   * double precision and only then rounded, they keep their centimetres at any
   * distance from the world origin (FrameParams.viewProjRel).
   */
  origin?: ArrayLike<number>;
  symbolThreshold?: number;
  /** The data's side of the cut (`cut/draw.ts`), and the track it never takes. */
  cut?: Float32Array | null;
  keep?: number;
}

/** A turret of a mesh whose turrets name their guns: its vertices, its gun (`GUN_AT`: the key plus one, 0 the hull), its rest and whether its gun is raised. */
interface GunPart {
  first: number;
  verts: number;
  code: number;
  rest: number;
  raised: boolean;
}

const gunParts = new WeakMap<FigureMesh, GunPart[]>();
// Read while the page has the vertices: they are let go once on the GPU (`figures/meshVertices.ts`).
beforeLetGo((m) => void (m.guns && gunPartsOf(m)));
/** A mesh's hull and turrets, each drawn on its own with its own yaw; a mesh of one turret is one part. */
function gunPartsOf(m: FigureMesh): GunPart[] {
  let out = gunParts.get(m);
  if (out) return out;
  out = [];
  const spans = m.parts ?? new Uint32Array([0, m.count]);
  for (let k = 0; k * 2 + 1 < spans.length; k++) {
    const first = spans[k * 2], verts = spans[k * 2 + 1];
    if (!verts) continue;
    // No turret of it names a gun, or none that was read while its vertices were here.
    if (!m.guns || !hasVertices(m)) {
      out.push({ first, verts, code: 0, rest: 0, raised: false });
      continue;
    }
    // The first of its vertices that names a gun (the hull and its turret are one part where there is one turret).
    let v = first;
    while (v < first + verts && !(m.data[v * MESH_STRIDE + GUN_AT] < 0)) v++;
    const o = v * MESH_STRIDE;
    const own = v < first + verts;
    out.push({ first, verts, code: own ? Math.round(-m.data[o + GUN_AT]) : 0, rest: own ? m.data[o + 15] : 0, raised: own && m.data[o + 12] < 3.5 });
  }
  gunParts.set(m, out);
  return out;
}
const gunNow: GunNow = { yaw: 0, pitch: NaN };

/** One growable instance run a mesh, or a part of one (`GunPart`). */
class Runs {
  private readonly runs = new Map<number, { data: Float32Array; count: number; mesh: number; part?: GunPart }>();
  add(mesh: number, k = 0, part?: GunPart): Float32Array {
    const key = part ? (k + 1) * 0x10000 + mesh : mesh;
    let r = this.runs.get(key);
    if (!r) this.runs.set(key, (r = { data: new Float32Array(64 * INSTANCE_STRIDE), count: 0, mesh, ...(part ? { part } : {}) }));
    if ((r.count + 1) * INSTANCE_STRIDE > r.data.length) {
      const d = new Float32Array(r.data.length * 2);
      d.set(r.data);
      r.data = d;
    }
    return r.data.subarray(r.count++ * INSTANCE_STRIDE, r.count * INSTANCE_STRIDE);
  }
  batches(s: GpuTrackStore): FigureBatch[] {
    const out: FigureBatch[] = [];
    for (const r of this.runs.values()) if (r.count) out.push({ mesh: s.meshes[r.mesh], data: r.data, count: r.count, ...(r.part ? { first: r.part.first, verts: r.part.verts } : {}) });
    return out;
  }
}

/**
 * A unit's propellers' and rotors' power from its row (`spinPitch`): its throttle (0-1 or per cent) above an idle of
 * 0.3 while the engine turns, none when its rpm says it stands or the unit is dead (`alive` 0); null for data with
 * neither a throttle nor an alive column (they spin at full power).
 */
const spinCache = new WeakMap<Dataset, ((row: number) => number) | null>();
function spinOf(d: Dataset): ((row: number) => number) | null {
  let f = spinCache.get(d);
  if (f !== undefined) return f;
  const col = (re: RegExp) => {
    const a = d.attrs.find((x) => x.kind !== 'category' && re.test(x.name.trim()));
    return a && keptReader(a);
  };
  const thr = col(/^throttle$/i);
  const rpm = col(/^rpm$/i);
  // A dead unit's rotors stand still, whatever its last throttle said.
  const alive = col(/^alive$/i);
  f =
    thr || alive
      ? (row: number) => {
          if ((alive && alive(row) < 0.5 && alive(row) >= 0) || (rpm && rpm(row) <= 0)) return spinPitch(0);
          const t = thr ? thr(row) : NaN;
          return Number.isFinite(t) ? spinPitch(0.3 + 0.7 * Math.min(1, Math.max(0, t > 1.5 ? t / 100 : t))) : NO_PITCH;
        }
      : null;
  spinCache.set(d, f);
  return f;
}

const pose = emptyPose();
const oneRow = new Float32Array(INSTANCE_STRIDE);
const personOut = [0, 0, 0];
const aimNow: AimNow = { yaw: NaN, pitch: NaN };

/**
 * The figures of the units at least `dartPx` long on screen at true size, as
 * instance batches (at most `limit` of them, nearest kept first come).
 */
export function nearFigures(s: GpuTrackStore, f: NearFrame, limit = 20000): FigureBatch[] {
  const ox = f.origin ? f.origin[0] : 0, oy = f.origin ? f.origin[1] : 0, oz = f.origin ? f.origin[2] : 0;
  const b = boxesOf(s);
  const words = visWords(s);
  const runs = new Runs();
  const f32 = new Float32Array(s.trackData.buffer, s.trackData.byteOffset, s.trackData.length);
  const cx = f.camera[0], cy = f.camera[1], cz = f.camera[2];
  const persp = f.focalPx > 0;
  const m = f.viewProj;
  // Turrets and guns as the data has them now, where it has them and the keys have rows.
  const aim = s.keysAim && s.keyRow ? aimSoon(s.dataset) : null;
  const spin = s.keyRow ? spinOf(s.dataset) : null;
  let n = 0;
  const mode = f.farMode ?? 1;
  const T = f.symbolThreshold ?? 36;
  // Below this no model is drawn whatever the unit is: the smallest of the thresholds that apply.
  const least = Math.min(mode === 2 ? T * FADE_FROM : f.dartPx, WEAPON_PX * FADE_FROM);
  for (let i = 0; i < s.tracks && n < limit; i++) {
    const most = b.longest[i];
    if (!most) continue;
    const rides = b.rides[i] === 1;
    if (f.t < b.span[i * 2] || (!rides && f.t > b.span[i * 2 + 1] + f.stale && f32[i * TRACK_U32 + 14] < 1e8)) continue;
    // The nearest its box comes: its figure could not be longer on screen than from there.
    const o = i * 4;
    const d = Math.max(1e-6, Math.hypot(b.sphere[o] - cx, b.sphere[o + 1] - cy, b.sphere[o + 2] - cz) - b.sphere[o + 3]);
    const maxLen = persp ? (most * f.scale * f.focalPx) / d : (most * f.scale) / f.orthoPx;
    if (maxLen < least && !rides) continue;
    if (!isShown(f.visible, i)) continue;
    if (!evaluateTrack(s, i, f.t, f.stale, pose, undefined, true, false, f.scale)) continue;
    // What it is now (`looks.ts`): its own words, or another figure's.
    const lk = pose.look;
    if (!s.trackData[lk + 3]) continue;
    const L = f32[lk + 4];
    const flags = s.trackData[lk + 5];
    if (f.noWeapons && flags & 4) continue;
    // In a vehicle: not to be seen (nor where it is hidden itself), or sitting in it (`rides.ts`).
    const ride = pose.ride;
    if (ride && (pose.inside || !isShown(f.visible, s.trackData[ride] & 0xffffff))) continue;
    if (f.cut && i !== f.keep && !(ride && (s.trackData[ride] & 0xffffff) === f.keep) && !insideCut(f.cut, pose.x, pose.y, pose.z)) continue;
    const pxSize = persp ? Math.hypot(pose.x - cx, pose.y - cy, pose.z - cz) / f.focalPx : f.orthoPx;
    const trueLen = (L * f.scale) / pxSize;
    if (trueLen < least) continue;
    // How it is drawn (`symbols/lod.ts`): the model, faded where its symbol takes over, weapons at true size.
    const word = s.trackData[lk + 15] || fallbackWord((flags & 1) !== 0);
    const look = farLook(mode, (word >>> 16) & 15, trueLen, true, T, f.dartPx);
    if (look.figure <= 0) continue;
    // In view (with the shader's margin).
    const w = m[3] * pose.x + m[7] * pose.y + m[11] * pose.z + m[15];
    if (w <= 0) continue;
    const nx = (m[0] * pose.x + m[4] * pose.y + m[8] * pose.z + m[12]) / w;
    const ny = (m[1] * pose.x + m[5] * pose.y + m[9] * pose.z + m[13]) / w;
    if (Math.abs(nx) > 1.3 || Math.abs(ny) > 1.3) continue;
    const meshes = s.trackData[lk + 3];
    // The model by its size as drawn, after the smallest-figure growth (as the place shader has it).
    if (ride && f.minPixels * pxSize > f32[lookAt(s.trackData, f32, s.tracks, s.trackData[ride] & 0xffffff, f.t) + 4] * f.scale) continue;
    const scale = look.trueSize || ride ? f.scale : Math.max(f.scale, (f.minPixels * pxSize) / L);
    const drawnLen = (L * scale) / pxSize;
    let mesh = meshes & 0xffff;
    if (drawnLen < f.fullPx) mesh = meshes >>> 16;
    if (drawnLen < farBelowPx(f.fullPx, farPxOf(flags))) mesh = s.trackData[lk + 6] & 0xffff;
    const c = s.trackData[i * TRACK_U32 + 2];
    // Every turret by its own rows (`guns.ts`): its parts are laid out from one row, each with its own angles.
    const parts = flags & FLAG_GUNS && s.guns && s.meshes[mesh]?.guns ? gunPartsOf(s.meshes[mesh]) : null;
    const out = parts ? oneRow : runs.add(mesh);
    out[0] = pose.x - ox;
    out[1] = pose.y - oy;
    out[2] = pose.z - oz;
    out[3] = scale;
    out[4] = pose.f[0];
    out[5] = pose.f[1];
    out[6] = pose.f[2];
    // Faded out where a gap in its samples begins (`data/gaps.ts`).
    out[7] = look.figure * pose.alpha;
    out[8] = pose.u[0];
    out[9] = pose.u[1];
    out[10] = pose.u[2];
    const aimed = aim && !(flags & FLAG_PERSON);
    if (aimed) aim.at(s.keyRow![pose.key], f.t, aimNow);
    out[11] = aimed && Number.isFinite(aimNow.yaw) ? aimNow.yaw : 0;
    out[12] = (c & 255) / 255;
    out[13] = ((c >>> 8) & 255) / 255;
    out[14] = ((c >>> 16) & 255) / 255;
    // Out of combat (ACMI Disabled): half way to grey, as the place pass has it.
    if (isGreyed(f.visible, words, i)) for (let j = 12; j < 15; j++) out[j] = out[j] * 0.5 + 0.25;
    // A wreck now (`store.ts` setDeadSpan): its charred colour, negated (`figures/wreck.ts`), as the place shader has it.
    const t0 = b.span[i * 2];
    if (trackDeadAt(s.trackData, i, (f.t - t0) / Math.max(b.span[i * 2 + 1] - t0, 1e-6))) {
      const w = wreckColour([out[12], out[13], out[14]]);
      out[12] = -w[0];
      out[13] = -w[1];
      out[14] = -w[2];
    }
    out[15] = aimed && Number.isFinite(aimNow.pitch) ? aimNow.pitch : spin ? spin(s.keyRow![pose.key]) : NO_PITCH;
    // Its landing gear up at the key (`figures/gearstate.ts`), as the place pass has it.
    if (s.keysAim && !(flags & FLAG_PERSON) && s.keysAim[pose.key] === GEAR_UP_WORD) out[15] = gearUpPitch(out[15]);
    // A person: the gait, pose and stance words (`people.ts`), as the place pass makes them.
    if (flags & FLAG_PERSON && s.keysAim) {
      const dA = s.trackData[i * TRACK_U32 + 5] >>> 16;
      const since = out[12] < 0 && dA ? f.t - t0 - ((dA - 1) / 65534) * (b.span[i * 2 + 1] - t0) : NaN;
      if (ride && !(since >= 0)) sitWords(s.trackData[ride], teamTintLevel(), personOut);
      else personInstance(s, i, f.t, pose, teamTintLevel(), since, personOut, f.scale / s.units, !peopleMove());
      out[11] = personOut[0];
      out[15] = personOut[1];
      out[8] = personOut[2];
      // A living person's ring on the ground in their team's colour, as the place pass and the CPU draw it.
      if (!ride && out[12] >= 0 && s.meshes.length > RING_MESH + 1) {
        const ring = runs.add(RING_MESH + ringLevel(teamTintLevel()) - 1);
        ring.set(out);
        ring[8] = pose.u[0];
        ring[9] = pose.u[1];
        ring[10] = pose.u[2];
        ring[11] = 0;
        ring[15] = NO_PITCH;
      }
    }
    if (parts) {
      for (let k = 0; k < parts.length; k++) {
        const part = parts[k];
        const row = runs.add(mesh, k, part);
        row.set(out);
        if (!part.code) continue;
        const has = gunFrom(s.guns!, i, part.code, f.t, gunNow);
        row[11] = part.rest + (has ? gunNow.yaw : 0);
        if (part.raised) row[15] = has && Number.isFinite(gunNow.pitch) ? gunNow.pitch : NO_PITCH;
      }
    }
    n++;
  }
  return runs.batches(s);
}
