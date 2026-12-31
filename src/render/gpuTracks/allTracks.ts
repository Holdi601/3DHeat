/**
 * Every unit's place on the CPU while the GPU tracks place the figures: what
 * the labels, the 2D map and the unit lists read (`Engine.liveTracks`), which
 * on the GPU path otherwise hold only the units in question (followed, picked).
 * Nothing is read back from the GPU.
 *
 * A unit is evaluated as the compute pass places it (`evaluateTrack`, from the
 * key it was at before: a step, not a search) when it is due: the units whose
 * labels were drawn in the last frame (`exactly`) every frame, the others in
 * turn, a share of them a frame (`EXACT_PER_FRAME`, at least every
 * `MIN_PERIOD` frames). In between a unit goes on along its velocity from where
 * it was evaluated: over the frames until its turn (an eighth of a second at
 * most below 4,800 units) that is off its curve by half its acceleration times
 * the time squared - centimetres for a car or a soldier, a metre for a fighter
 * in a hard turn - and costs a few multiplications instead of the reads of its
 * keys spread over memory (about a microsecond a unit at tens of thousands). After a jump of the playhead a unit is left out until its turn
 * comes, so its old place is never shown at the new time. A unit coming into
 * being or ending between its turns does so at its turn.
 *
 * Its records are kept from frame to frame: no garbage a frame however many
 * units there are.
 */

import { emptyPose, evaluateTrack, type TrackPose } from './evaluate';
import { keyTime, rowOfKey, TRACK_U32, type GpuTrackStore } from './store';
import { isShown } from './visibility';

/** A unit's place as `Engine.liveTracks` holds it. */
export interface LiveTrack {
  person: number;
  row: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  q: number[] | null;
}

/** Units evaluated in turn a frame, about: the others go on along their velocity. */
export const EXACT_PER_FRAME = 600;
/** Every unit evaluated at least every this many frames. */
export const MIN_PERIOD = 8;
/**
 * Units evaluated in the frame after a jump (no place known yet), about: 6,000 take a millisecond or two, so a seek
 * or a drag of the time bar has every unit of a mission in its very frame instead of another eighth each frame.
 */
export const EXACT_AFTER_JUMP = 6000;
/** A playhead moving more than this (seconds) between frames, or back: a jump (every place forgotten). */
export const JUMP_S = 0.5;

const UNKNOWN = 0;
const ALIVE = 1;
const ABSENT = 2;

export class AllTracks {
  private store: GpuTrackStore | null = null;
  private hint = new Int32Array(0);
  /** Per track: x, y, z, vx, vy, vz, the time they were evaluated at and its last key's (where it stops). */
  private at = new Float64Array(0);
  private rows = new Int32Array(0);
  /** Per track: its heading and climb (radians), from its motion when last evaluated moving. */
  private aim = new Float32Array(0);
  private state = new Uint8Array(0);
  /** Tracks asked for exactly in the next frame (`exactly`), and those of this frame. */
  private next = new Uint8Array(0);
  private now = new Uint8Array(0);
  private readonly pool: LiveTrack[] = [];
  private readonly pose: TrackPose = emptyPose();
  private frame = 0;
  private lastT = NaN;
  private lastVisible: Uint32Array | null = null;
  /** Frames until every shown unit was evaluated at the playhead standing still (`settled`). */
  private due = 1;
  private resting = true;
  /** Units placed by the last `collect`, those evaluated exactly, and its milliseconds. */
  count = 0;
  exact = 0;
  ms = 0;

  /**
   * Whether another `collect` at the same playhead would only repeat this one: while not, a paused replay has to
   * draw on, or most of its units stay without a place (and so without a label).
   */
  get settled(): boolean {
    return this.due <= 0;
  }

  /** Nobody asks for the units now: when somebody does again, every one is looked at anew. */
  rest(): void {
    this.count = 0;
    this.due = 1;
    this.resting = true;
  }

  /** Person `p` placed exactly in the next frame (its label is drawn): not along its velocity. */
  exactly(p: number): void {
    const s = this.store;
    if (!s) return;
    const i = p >= 0 && p < s.trackOf.length ? s.trackOf[p] : -1;
    if (i >= 0) this.next[i] = 1;
  }

  /**
   * The shown tracks of `store` alive at `t` (`visible`: the place pass's bits) appended to `out`, but
   * the persons in `skip` (already there). The records are this object's, rewritten by the next call:
   * read them within the frame.
   */
  collect(store: GpuTrackStore, t: number, stale: number, visible: Uint32Array | null, skip: ReadonlySet<number>, out: LiveTrack[]): void {
    const t0 = performance.now();
    // The persons' own tracks: a squadron's wingmen and bombs have no label of their own.
    const n = store.extraFrom ?? store.tracks;
    if (this.store !== store || this.state.length < n) {
      this.store = store;
      this.hint = new Int32Array(n).fill(-1);
      this.at = new Float64Array(n * 8);
      this.rows = new Int32Array(n);
      this.aim = new Float32Array(n * 2);
      this.state = new Uint8Array(n);
      this.next = new Uint8Array(n);
      this.now = new Uint8Array(n);
      this.lastT = NaN;
    }
    // This frame's asked-for tracks, and room for the next frame's.
    const asked = this.next;
    this.next = this.now;
    this.now = asked;
    this.next.fill(0);
    const jump = !(t >= this.lastT && t - this.lastT <= JUMP_S);
    if (jump) this.state.fill(UNKNOWN);
    const usual = Math.max(MIN_PERIOD, Math.ceil(n / EXACT_PER_FRAME));
    if (jump || t !== this.lastT || visible !== this.lastVisible || this.resting) this.due = usual;
    this.resting = false;
    this.lastT = t;
    this.lastVisible = visible;
    const period = jump ? Math.ceil(n / EXACT_AFTER_JUMP) || 1 : usual;
    if (jump && period === 1) this.due = 0;
    else this.due--;
    const phase = this.frame++ % period;
    const { at, rows, state, pose, pool, aim } = this;
    const personOf = store.personOf;
    // A unit moving slower than this (0.2 m/s) keeps the heading it had.
    const moving = 0.2 * store.units;
    let used = 0;
    let exact = 0;
    for (let i = 0; i < n; i++) {
      if (visible && !isShown(visible, i)) continue;
      const p = personOf[i];
      if (skip.size && skip.has(p)) continue;
      const o = i * 8;
      let x: number, y: number, z: number;
      if (asked[i] === 1 || i % period === phase) {
        exact++;
        // The place only: the attitude is the compute pass's (the heading below is the motion's).
        if (!evaluateTrack(store, i, t, stale, pose, this.hint, false)) {
          state[i] = ABSENT;
          continue;
        }
        state[i] = ALIVE;
        x = at[o] = pose.x;
        y = at[o + 1] = pose.y;
        z = at[o + 2] = pose.z;
        // A unit held at a key stands still until its turn.
        const still = pose.held;
        at[o + 3] = still ? 0 : pose.vx;
        at[o + 4] = still ? 0 : pose.vy;
        at[o + 5] = still ? 0 : pose.vz;
        at[o + 6] = t;
        const b = i * TRACK_U32;
        // Who rides goes on with the vehicle, wherever their own keys end.
        at[o + 7] = pose.ride ? Infinity : keyTime(store, b, store.trackData[b] + store.trackData[b + 1] - 1);
        rows[i] = rowOfKey(store, i, pose.key);
        // Heading and climb from the motion where it moves (as the pass turns a unit without attitude), else kept.
        const speed = Math.sqrt(pose.vx * pose.vx + pose.vy * pose.vy + pose.vz * pose.vz);
        if (speed > moving) {
          aim[i * 2] = Math.atan2(pose.vx / speed, -pose.vz / speed);
          aim[i * 2 + 1] = Math.asin(Math.max(-1, Math.min(1, pose.vy / speed)));
        }
      } else {
        if (state[i] !== ALIVE) continue;
        // Not on past its last key, where it stops.
        const dt = Math.min(t, Math.max(at[o + 6], at[o + 7])) - at[o + 6];
        x = at[o] + at[o + 3] * dt;
        y = at[o + 1] + at[o + 4] * dt;
        z = at[o + 2] + at[o + 5] * dt;
      }
      let r = pool[used];
      if (!r) r = pool[used] = { person: 0, row: -1, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, q: null };
      used++;
      r.person = p;
      r.row = rows[i];
      r.x = x;
      r.y = y;
      r.z = z;
      r.yaw = aim[i * 2];
      r.pitch = aim[i * 2 + 1];
      out.push(r);
    }
    this.count = used;
    this.exact = exact;
    this.ms = performance.now() - t0;
  }
}
