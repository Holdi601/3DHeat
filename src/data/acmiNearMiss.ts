/**
 * Near misses of a Tacview recording (docs/near-misses.md): a DCS server writes every shell, rocket, bomb and
 * missile as an object of its own with its path, so how near each came to every enemy unit can be measured.
 *
 * - A path is the weapon's own samples; between two of them it is straight, and so is the unit's way (both are
 *   written in the same frames). The units' places of a frame are used once the frame is over.
 * - A unit is a box by its Tacview type (`bodyOf`): the recording names no sizes.
 * - What was fired at whom no recording says: the enemy a shot came nearest to is its `target`, the others
 *   `bystander`; a shot that hit someone was for that one.
 * - Where a shot ended: a shell that came down has its last sample there, at the moment it is removed (the step cut
 *   short); anything else vanishes a frame after its last sample. Those are carried on along their way: to the
 *   ground at the unit's height when they reach it in that frame (`calc`), else a shell so gone struck something
 *   that is no unit: `cover` when it was still coming.
 * - Own side's fire, units on the ground's own side, statics, buildings, airfields and neutrals give none.
 *
 * Positions in metres (x, y level, z up), times in seconds, in time order. No imports but `pass.ts` and
 * `acmiEvents.ts`: Node runs it as it is (tools/acmi-to-parquet.mjs).
 */

import { acmiKindOf, isStaticType, type AcmiAttitude } from './acmiEvents.ts';
import { covered, frameOf, inFrame, landed, nearest, passed, type Body, type Frame, type Miss, type Vec } from '../nearmiss/pass.ts';

export interface MissLimit {
  near: number;
  far: number;
}
/** "Near" and the farthest written, metres from the unit's box: shells and bullets; missiles, rockets, bombs, torpedoes. */
export const SHELL_LIMIT: MissLimit = { near: 10, far: 50 };
export const WEAPON_LIMIT: MissLimit = { near: 50, far: 200 };
/**
 * The smallest distance the rows can honestly claim (metres): samples 0.25 to 0.7 s apart joined straight (a shell
 * falls 0.6 m under the chord, a hard-turning aircraft swings up to 4 m), and boxes by type, not by model.
 */
export const ACMI_MISS_ACCURACY_M = 5;

/** Seconds past which a unit's last sample is where it stands, not moved on at its speed. */
const STALE_S = 3;
/** A removal this soon after the last sample: the last sample is the weapon's end. */
const SAME_S = 0.02;
/** One shooter's shells at one unit further apart than this are two situations. */
const BURST_GAP_S = 1;
const CELL = 2000;

const box = (hl: number, hw: number, bottom: number, top: number): Body => ({ hl, hw, bottom, top });
const AIRPLANE = box(8, 6, -1.5, 2.5);
const HELI = box(7, 3, -2, 2);
const VEHICLE = box(3.5, 1.6, 0, 2.6);
const PERSON = box(0.3, 0.3, 0, 1.8);
const CARRIER = box(160, 35, 0, 30);
const WARSHIP = box(70, 8, 0, 25);
const BOAT = box(25, 5, 0, 8);

/** A unit's box by its Tacview type, or null for what no shot is a near miss of. */
export function bodyOf(type: string): Body | null {
  const k = acmiKindOf(type);
  if (/AircraftCarrier/i.test(type)) return CARRIER;
  if (isStaticType(type)) return null;
  if (k === 'air') return AIRPLANE;
  if (k === 'heli') return HELI;
  if (k !== 'target') return null;
  if (/Human|Infantry|Parachutist/i.test(type)) return PERSON;
  if (/Sea|Watercraft/i.test(type)) return /Warship|Frigate|Cruiser|Destroyer|Corvette/i.test(type) ? WARSHIP : BOAT;
  return VEHICLE;
}

export interface AcmiMiss<K, I> {
  weapon: K;
  victim: K;
  /** What the caller last said of the unit and of the weapon. */
  victimInfo: I;
  weaponInfo: I;
  /** The caller's name for who fired. */
  shooter: string;
  t: number;
  /** The unit at that moment, the point of the path nearest it, where the shot came from and where it ended (null: not known). */
  at: Vec;
  close: Vec | null;
  from: Vec;
  impact: Vec | null;
  miss: Miss;
  role: 'target' | 'bystander';
  calc: boolean;
  /**
   * Its last stretch is worked out and nothing says what stood there (`missLevel` 0). The rest of a path is recorded: a
   * wall in the way would have ended it. In the air there is none.
   */
  unchecked: boolean;
  /** 0..1 of the weapon's "near". */
  near: number;
  burst: number;
}

interface Unit<K, I> {
  key: K;
  info: I;
  team: string;
  body: Body;
  air: boolean;
  x: number; y: number; z: number; t: number;
  px: number; py: number; pz: number; pt: number;
  vx: number; vy: number; vz: number;
  head: number; pitch: number; roll: number;
  cell: number;
  gone: number;
}

interface Best<K, I> {
  u: Unit<K, I>;
  gap: number;
  t: number;
  at: Vec;
  close: Vec;
  frame: Frame;
  local: [number, number, number];
  /** Nearest at the path's last point: it was still coming. */
  last: boolean;
}

interface Shot<K, I> {
  key: K;
  info: I;
  team: string;
  shooter: string;
  shell: boolean;
  limit: MissLimit;
  from: Vec;
  x: number; y: number; z: number; t: number;
  vx: number; vy: number; vz: number;
  n: number;
  /** Pieces of the path not yet measured (from, to), the frame they belong to not over. */
  todo: [number, number, number, number][];
  best: Map<Unit<K, I>, Best<K, I>>;
  hit: Set<K>;
  gone: number;
}

const cellKey = (cx: number, cy: number) => (cx + 0x8000) * 0x10000 + (cy + 0x8000);
const NEUTRAL = /^(neutral|neutrals|grey|gray|white)$/i;

export class AcmiNearMissFinder<K, I> {
  /** Shots seen, those that came within a row's reach, paths that ran through a unit's box without a hit, rows by kind. */
  readonly counts: Record<string, number> = { shots: 0, through: 0 };
  private readonly units = new Map<K, Unit<K, I>>();
  private readonly shots = new Map<K, Shot<K, I>>();
  private readonly cells = new Map<number, Set<Unit<K, I>>>();
  private readonly due = new Set<Shot<K, I>>();
  private readonly goneUnits: Unit<K, I>[] = [];
  private readonly bursts = new Map<string, { id: number; t: number }>();
  private nextBurst = 1;
  private now = -Infinity;
  private readonly emit: (m: AcmiMiss<K, I>) => void;

  constructor(emit: (m: AcmiMiss<K, I>) => void) {
    this.emit = emit;
  }

  /** A sample of any object. `team`: its side; `shooter`: a weapon's launcher; `muzzle`: where that one was, if known. */
  sample(key: K, t: number, x: number, y: number, z: number, type: string, team: string, info: I, att: AcmiAttitude | null = null, shooter = '', muzzle: Vec | null = null): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) return;
    if (!Number.isFinite(z)) z = 0;
    this.advance(t);
    const w = this.shots.get(key);
    if (w) {
      w.info = info;
      const dt = t - w.t;
      if (dt <= 1e-3) return;
      w.todo.push([w.x, w.y, w.z, w.t]);
      w.vx = (x - w.x) / dt;
      w.vy = (y - w.y) / dt;
      w.vz = (z - w.z) / dt;
      w.x = x;
      w.y = y;
      w.z = z;
      w.t = t;
      w.n++;
      this.due.add(w);
      return;
    }
    const u = this.units.get(key);
    if (u) {
      u.info = info;
      u.team = team;
      if (att) {
        u.head = att.head;
        u.pitch = att.pitch;
        u.roll = att.roll;
      }
      const dt = t - u.t;
      if (dt > 1e-3) {
        u.px = u.x;
        u.py = u.y;
        u.pz = u.z;
        u.pt = u.t;
        u.vx = (x - u.x) / dt;
        u.vy = (y - u.y) / dt;
        u.vz = (z - u.z) / dt;
        u.t = t;
      }
      u.x = x;
      u.y = y;
      u.z = z;
      const c = cellKey(Math.floor(x / CELL), Math.floor(y / CELL));
      if (c !== u.cell) {
        this.cells.get(u.cell)?.delete(u);
        u.cell = c;
        this.cellSet(c).add(u);
      }
      return;
    }
    const kind = acmiKindOf(type);
    if (kind === 'weapon' || kind === 'shell') {
      const shell = kind === 'shell';
      this.counts.shots++;
      this.shots.set(key, { key, info, team, shooter, shell, limit: shell ? SHELL_LIMIT : WEAPON_LIMIT, from: muzzle ?? [x, y, z], x, y, z, t, vx: 0, vy: 0, vz: 0, n: 1, todo: [], best: new Map(), hit: new Set(), gone: NaN });
      return;
    }
    const body = bodyOf(type);
    if (!body) return;
    const cell = cellKey(Math.floor(x / CELL), Math.floor(y / CELL));
    const v: Unit<K, I> = { key, info, team, body, air: kind === 'air' || kind === 'heli', x, y, z, t, px: x, py: y, pz: z, pt: t, vx: 0, vy: 0, vz: 0, head: att?.head ?? NaN, pitch: att?.pitch ?? NaN, roll: att?.roll ?? NaN, cell, gone: NaN };
    this.units.set(key, v);
    this.cellSet(cell).add(v);
  }

  /** A weapon hit a unit (`AcmiEventFinder` says so): no near miss of that one. Before the weapon's `removed`. */
  hit(weapon: K, target: K): void {
    this.shots.get(weapon)?.hit.add(target);
  }

  removed(key: K, t: number): void {
    this.advance(t);
    const w = this.shots.get(key);
    if (w) {
      this.shots.delete(key);
      w.gone = t;
      this.due.add(w);
      return;
    }
    const u = this.units.get(key);
    if (!u) return;
    this.units.delete(key);
    u.gone = t;
    this.goneUnits.push(u);
  }

  /** The time is now `t`: the pieces and ends of the frames before are measured. */
  advance(t: number): void {
    if (t <= this.now) return;
    this.settle();
    this.now = t;
  }

  finish(): void {
    this.settle();
  }

  private settle(): void {
    if (this.due.size) {
      for (const w of this.due) {
        for (let i = 0; i < w.todo.length; i++) {
          const a = w.todo[i];
          const b = w.todo[i + 1] ?? [w.x, w.y, w.z, w.t];
          this.piece(w, a, b, i === w.todo.length - 1);
        }
        w.todo.length = 0;
        if (!Number.isNaN(w.gone)) this.end(w);
      }
      this.due.clear();
    }
    // Units gone in the frame that is over: they were there for its shots.
    for (const u of this.goneUnits) this.cells.get(u.cell)?.delete(u);
    this.goneUnits.length = 0;
  }

  /** Where a unit was at `t`: between its last two samples, or moved on from the last. */
  private place(u: Unit<K, I>, t: number): [number, number, number] {
    if (t >= u.t) {
      const lag = t - u.t <= STALE_S ? t - u.t : 0;
      return [u.x + u.vx * lag, u.y + u.vy * lag, u.z + u.vz * lag];
    }
    const span = u.t - u.pt;
    const s = span > 1e-6 ? Math.max(0, (t - u.pt) / span) : 1;
    return [u.px + (u.x - u.px) * s, u.py + (u.y - u.py) * s, u.pz + (u.z - u.pz) * s];
  }

  /** A way in the air from `a` to `b` (x, y, z, t) against every enemy near it. */
  private piece(w: Shot<K, I>, a: readonly number[], b: readonly number[], isLast: boolean): void {
    if (!w.team) return;
    const far = w.limit.far;
    const cx0 = Math.floor((Math.min(a[0], b[0]) - far) / CELL), cx1 = Math.floor((Math.max(a[0], b[0]) + far) / CELL);
    const cy0 = Math.floor((Math.min(a[1], b[1]) - far) / CELL), cy1 = Math.floor((Math.max(a[1], b[1]) + far) / CELL);
    // An older piece's low that was its end is one no more.
    for (const k of w.best.values()) k.last = false;
    for (let cx = cx0; cx <= cx1; cx++)
      for (let cy = cy0; cy <= cy1; cy++)
        for (const u of this.cells.get(cellKey(cx, cy)) ?? []) this.against(w, u, a, b, isLast);
  }

  private against(w: Shot<K, I>, u: Unit<K, I>, a: readonly number[], b: readonly number[], isLast: boolean): void {
    if (!u.team || u.team === w.team || NEUTRAL.test(u.team) || w.hit.has(u.key)) return;
    const far = w.limit.far;
    const ua = this.place(u, a[3]);
    const ub = this.place(u, b[3]);
    const A: Vec = [a[0] - ua[0], a[1] - ua[1], a[2] - ua[2]];
    const B: Vec = [b[0] - ub[0], b[1] - ub[1], b[2] - ub[2]];
    // The unit's point against the straight way: past the far limit and the box, nothing.
    const reach = far + Math.hypot(u.body.hl, u.body.hw, Math.max(u.body.top, -u.body.bottom));
    const dx = B[0] - A[0], dy = B[1] - A[1], dz = B[2] - A[2];
    const dd = dx * dx + dy * dy + dz * dz;
    const s = dd > 1e-12 ? Math.min(1, Math.max(0, -(A[0] * dx + A[1] * dy + A[2] * dz) / dd)) : 0;
    if (Math.hypot(A[0] + dx * s, A[1] + dy * s, A[2] + dz * s) > reach) return;
    const frame = frameOf(u.head, u.pitch, u.roll);
    const n = nearest(u.body, inFrame(frame, ...A), inFrame(frame, ...B));
    const had = w.best.get(u);
    if (had && had.gap <= n.gap) return;
    const at = this.place(u, a[3] + (b[3] - a[3]) * n.s);
    w.best.set(u, {
      u, gap: n.gap, t: a[3] + (b[3] - a[3]) * n.s, at, frame, local: n.at, last: isLast && n.s >= 1,
      close: [a[0] + (b[0] - a[0]) * n.s, a[1] + (b[1] - a[1]) * n.s, a[2] + (b[2] - a[2]) * n.s],
    });
  }

  /** A shot is over: the rows of everyone it narrowly missed. */
  private end(w: Shot<K, I>): void {
    if (w.n < 2 || !w.team) return;
    const own = w.gone - w.t <= SAME_S;
    // What it still flew, unsampled: up to the frame it was gone in.
    const more = own ? 0 : Math.min(1, w.gone - w.t);
    if (more > 0) {
      const a = [w.x, w.y, w.z, w.t];
      const b = [w.x + w.vx * more, w.y + w.vy * more, w.z + w.vz * more, w.t + more];
      const before = new Map(w.best);
      this.piece(w, a, b, true);
      // Nearest in that piece: it was still coming when it was last seen (`ended` tells what became of it).
      for (const [u, k] of w.best) k.last = before.get(u) !== k;
    }
    const out: { b: Best<K, I>; miss: Miss; impact: Vec | null; close: Vec | null; calc: boolean; unchecked: boolean; t: number }[] = [];
    for (const b of w.best.values()) {
      if (w.hit.has(b.u.key)) continue;
      const r = b.last ? this.ended(w, b, own, more) : { miss: passed(b.u.body, { s: 0, gap: b.gap, at: b.local }), impact: own ? ([w.x, w.y, w.z] as Vec) : null, close: b.close, calc: false, unchecked: false, t: b.t };
      if (!r) continue;
      if (r.miss.distance <= 1e-6 && r.miss.kind !== 'cover') {
        this.counts.through++;
        continue;
      }
      if (r.miss.distance <= w.limit.far) out.push({ b, ...r });
    }
    if (!out.length) return;
    out.sort((p, q) => p.miss.distance - q.miss.distance);
    out.forEach((r, i) => {
      const k = r.miss.kind;
      this.counts[k] = (this.counts[k] ?? 0) + 1;
      this.emit({
        weapon: w.key, weaponInfo: w.info, victim: r.b.u.key, victimInfo: r.b.u.info, shooter: w.shooter,
        t: r.t, at: r.b.at, close: r.close, from: w.from, impact: r.impact, miss: r.miss,
        role: i === 0 && !w.hit.size ? 'target' : 'bystander',
        calc: r.calc, unchecked: r.unchecked, near: Math.min(1, r.miss.distance / w.limit.near), burst: this.burstOf(w, r.b.u, r.t),
      });
    });
  }

  /** The miss of a shot nearest at its very end. */
  private ended(w: Shot<K, I>, b: Best<K, I>, own: boolean, more: number): { miss: Miss; impact: Vec | null; close: Vec | null; calc: boolean; unchecked: boolean; t: number } | null {
    const u = b.u;
    const v: Vec = [w.vx, w.vy, w.vz];
    const speed = Math.hypot(u.vx, u.vy, u.vz);
    const flying = u.air && speed > 0.5;
    // Where it met the ground: its own last sample, or its way carried down to the unit's ground.
    let e: Vec | null = null;
    let t = w.t;
    const floor = b.at[2] + u.body.bottom;
    if (own) {
      // Going down, or about as high as the unit stands: the ground (a shell burst in the air on its way up is not).
      // For an aircraft only the second: low over the ground or standing on it.
      if (Math.abs(w.z - floor) < 15 || (w.vz < 0 && !u.air)) e = [w.x, w.y, w.z];
    } else if (!flying) {
      if (w.vz < 0 && w.z >= floor) {
        const s = (floor - w.z) / w.vz;
        // A frame's jitter allowed.
        if (s <= more + 0.1) {
          e = [w.x + w.vx * s, w.y + w.vy * s, floor];
          t = w.t + s;
        }
      }
    }
    if (e) {
      const at = this.place(u, t);
      const miss = landed(u.body, b.frame, [e[0] - at[0], e[1] - at[1], e[2] - at[2]], v, [e[0] - w.from[0], e[1] - w.from[1]]);
      return { miss, impact: e, close: e, calc: !own, unchecked: !own, t };
    }
    if (!own && w.shell) {
      // Gone in the air between two frames without its end written: it struck something that is no unit.
      const a = this.place(u, w.t);
      const miss = covered(u.body, b.frame, [w.x - a[0], w.y - a[1], w.z - a[2]], [w.vx - (flying ? u.vx : 0), w.vy - (flying ? u.vy : 0), w.vz - (flying ? u.vz : 0)], Math.hypot(...v) * Math.max(more, 1e-3));
      return miss && { miss, impact: null, close: null, calc: true, unchecked: false, t: b.t };
    }
    // Burst or spent in the air: as near as it came.
    return { miss: passed(u.body, { s: 1, gap: b.gap, at: b.local }), impact: own ? [w.x, w.y, w.z] : null, close: b.close, calc: !own, unchecked: !own && !flying, t: b.t };
  }

  /** The situation: one shooter's shells at one unit without a pause; every missile, rocket or bomb its own. */
  private burstOf(w: Shot<K, I>, u: Unit<K, I>, t: number): number {
    if (!w.shell) return this.nextBurst++;
    const key = `${w.shooter}\u0000${String(u.key)}`;
    const had = this.bursts.get(key);
    const id = had && Math.abs(t - had.t) <= BURST_GAP_S ? had.id : this.nextBurst++;
    this.bursts.set(key, { id, t: had && had.id === id ? Math.max(had.t, t) : t });
    return id;
  }

  private cellSet(c: number): Set<Unit<K, I>> {
    let s = this.cells.get(c);
    if (!s) this.cells.set(c, (s = new Set()));
    return s;
  }
}
