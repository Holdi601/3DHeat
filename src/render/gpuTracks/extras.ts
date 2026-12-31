/**
 * What a store draws besides its persons' own tracks, worked out once as it is built (`store.ts`):
 *
 * - tracks after the persons' (`GpuTrackStore.extraFrom` on): a squadron's wingmen, each flying its place in the
 *   leader's formation (`figures/formation.ts`) until it is shot down, and what aircraft and ships drop
 *   (`data/drops.ts`), from where it is let go to where it comes down. Tracks like any other, so every backend
 *   places, culls and draws them with no work of its own;
 * - the turrets of ships with several (`guns.ts`);
 * - shots, muzzle flashes at the gun that fired, impacts and where drops come down (`events.ts`).
 *
 * All from the page's rows: a load the page holds only a share of has none of these, rather than some of its shots
 * shown as if they were all; the overlay's copy by the keys holds every event row and has them (`eventsOnPage`).
 */

import type { Dataset } from '../../state/types';
import type { SliceJob } from '../../data/slices';
import { dropsOf, unitOwners, type Drop } from '../../data/drops';
import { personUnitGroups, UNIT_GROUPS } from '../../data/unitGroups';
import { planeEnds } from '../../data/squadrons';
import { wingmanOffset } from '../../figures/formation';
import { dropFigure } from '../../figures/unitFigures';
import { FLASH_SECONDS, flashRadius, muzzleOf, type GunNow, type GunTable, type Mounts } from '../../figures/mounts';
import { quatOfFrame } from '../../figures/motion';
import { CLOUDS, DROP_BURST, POPS, dropDir, dropEnds, dropPoint, eventsSteps } from '../weapons';
import { EV_CLOUD, EV_FIREBALL, EV_FLASH, EV_POP, EV_WATER, EVENT_CLASSES, EventList, type TrackEvents } from './events';
import { matchIds } from '../../match/together';
import { emptyPose, evaluateTrack } from './evaluate';
import type { GpuTrackStore } from './store';

/** Keys along a drop's fall. */
export const DROP_KEYS = 6;

/** Columns the shots and drops are read from, which a load may have left in the files. */
export const EVENT_COLUMNS: readonly string[] = ['event', 'shot', 'toX', 'toY', 'toZ', 'targetX', 'targetY', 'targetZ', 'value', 'weapon', 'ammoType', 'gun', 'seconds', 'reason', 'calibre', 'markKind', 'type', 'effect', 'ammo', 'ammoName', 'item', 'detail', 'other'];

/** The place of a person at a time from its own rows, straight between two of them; false: not there then. */
export type PlaceAt = (person: number, t: number, out: number[]) => boolean;

/** A drop with where it starts and ends. */
export interface DropPath {
  drop: Drop;
  from: [number, number, number];
  to: [number, number, number];
  kind: string | null;
  /** Its legend group's place in `UNIT_GROUPS` plus one. */
  group: number;
}

/** Every drop's path (`dropEnds`), from its owner's squadron nearest to it as it was let go. */
export function* dropPaths(d: Dataset, units: number, at: PlaceAt, heights: (person: number) => number): SliceJob<DropPath[]> {
  const drops = dropsOf(d);
  if (!drops?.length) return [];
  yield;
  const owners = unitOwners(d);
  const groups = personUnitGroups(d);
  const torpedo = 1 + UNIT_GROUPS.indexOf('torpedo');
  const squadrons = new Map<number, number[]>();
  const air: number[] = [];
  for (let p = 0; p < owners.length; p++) {
    if (owners[p] < 0 || !groups?.[p] || groups[p] >= torpedo) continue;
    const l = squadrons.get(owners[p]);
    if (l) l.push(p);
    else squadrons.set(owners[p], [p]);
    const h = heights(p);
    if (Number.isFinite(h)) air.push(h);
  }
  air.sort((a, b) => a - b);
  const airHeight = air.length ? air[air.length >> 1] : NaN;
  const out: DropPath[] = [];
  const s = [0, 0, 0];
  for (let i = 0; i < drops.length; i++) {
    if ((i & 1023) === 1023) yield;
    const k = drops[i];
    let best = Infinity;
    let from: [number, number, number] | null = null;
    for (const p of k.air ? (squadrons.get(k.owner) ?? []) : []) {
      if (!at(p, k.t, s)) continue;
      const dist = Math.hypot(s[0] - k.x, s[2] - k.z);
      if (dist < best) {
        best = dist;
        from = [s[0], s[1], s[2]];
      }
    }
    const e = dropEnds(k, from, airHeight, units);
    out.push({ drop: k, from: e.from, to: e.to, kind: dropFigure(k.group, k.air ? 'aircraft' : 'depth_charge', k.calibre), group: 1 + UNIT_GROUPS.indexOf(k.group) });
  }
  return out;
}

/** A drop's keys: x, y, z, t each into `buf`, and its attitudes, `DROP_KEYS` of them. */
export function dropTrack(p: DropPath, buf: Float64Array, pack: (q: number[]) => number, att: Uint32Array): void {
  const k = p.drop;
  for (let i = 0; i < DROP_KEYS; i++) {
    const s = i / (DROP_KEYS - 1);
    const at = dropPoint(k, p.from, p.to, s);
    buf.set([at[0], at[1], at[2], k.t + k.fall * s], i * 4);
    const f = dropDir(k, p.from, p.to, Math.max(s, 0.02));
    // Its up as near the world's as it can be.
    const up = Math.abs(f[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0];
    let r = [f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0]];
    const l = Math.hypot(r[0], r[1], r[2]) || 1;
    r = r.map((x) => x / l);
    const u: [number, number, number] = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    const q: [number, number, number, number] = [0, 0, 0, 1];
    quatOfFrame({ o: [0, 0, 0], f, r: r as [number, number, number], u }, q);
    if (q[3] < 0) for (let j = 0; j < 4; j++) q[j] = -q[j];
    att[i] = pack(q);
  }
}

/** When a squadron's wingmen end (index 0: wingman 1), Infinity for one that flies on; null: no squadron, or one plane. */
export function wingmenOf(d: Dataset, person: number): Float64Array | null {
  const e = planeEnds(d, person);
  return e && e.length > 1 ? e.subarray(1) : null;
}

/** A leader's keys (`lead`: x, y, z, t each) moved to wingman `k`'s place about it, for the keys before `end`; how many. `ways`: the way it flies at a key. */
export function wingTrack(lead: Float64Array, n: number, ways: (i: number, f: number[]) => void, k: number, length: number, end: number, out: Float64Array): number {
  const off = [0, 0, 0];
  const f = [1, 0, 0];
  let m = 0;
  for (; m < n; m++) {
    const o = m * 4;
    if (lead[o + 3] > end) break;
    ways(m, f);
    wingmanOffset(k, length, f[0], f[2], off);
    for (let j = 0; j < 3; j++) out[o + j] = lead[o + j] + off[j];
    out[o + 3] = lead[o + 3];
  }
  return m;
}

/**
 * The store's events: the table's shots, impacts and weapons' ends (`eventsSteps`), a flash at the muzzle of each gun
 * that fired (`gunfire` rows, `Mounts.shots`) with its turret where it pointed then, and where the drops come down.
 */
export function* storeEvents(s: GpuTrackStore, drops: readonly DropPath[], mounts: Mounts | null, gunsOf: (track: number) => { guns: GunTable; on: ((t: number) => boolean) | null }[], kindOfRow: (row: number) => string | null, at: PlaceAt): SliceJob<TrackEvents | null> {
  const d = s.dataset;
  const units = s.units;
  const list = new EventList();
  const from = [0, 0, 0];
  const ids = matchIds(d)?.ids ?? null;
  const match = (row: number) => (ids ? ids(row) : 0);
  yield* eventsSteps(d, units, kindOfRow, {
    shot(x) {
      let o: readonly number[] = x.o;
      let end = x.end;
      if (end) {
        // Written at the hit: from where the shooter was as it fired.
        if (x.person !== undefined && at(x.person, x.t, from)) o = from;
      } else end = [o[0] + x.dir[0] * x.range, o[1] + x.dir[1] * x.range, o[2] + x.dir[2] * x.range];
      const len = Math.hypot(end[0] - o[0], end[1] - o[1], end[2] - o[2]);
      list.add(o[0], o[1], o[2], x.t, end[0], end[1], end[2], len / x.speed, Math.max(0, EVENT_CLASSES.indexOf(x.gun ?? '')), x.arc ?? 0, match(x.row));
    },
    burst(b) {
      const look = b.look ?? 'fire';
      const col = CLOUDS[look] ?? POPS[look] ?? [0, 0, 0];
      const kind = b.flash ? EV_FLASH : CLOUDS[look] ? EV_CLOUD : POPS[look] ? EV_POP : look === 'water' ? EV_WATER : EV_FIREBALL;
      list.add(b.x, b.y, b.z, b.t, col[0], col[1], col[2], b.seconds, kind, b.r, match(b.row));
    },
    end(w) {
      list.add(w.x, w.y, w.z, w.t, 0, 0, 0, 2.5, EV_FIREBALL, w.r, match(w.row));
    },
  });
  for (const { drop: k, to } of drops) {
    const water = k.group === 'depth_charge' ? 8 : k.group === 'torpedo' ? 3 : 0;
    list.add(to[0], to[1], to[2], k.t + k.fall, 0, 0, 0, DROP_BURST, water ? EV_WATER : EV_FIREBALL, water || (k.group === 'bomb' ? 14 : 6), match(k.row));
  }
  yield;
  if (mounts && d.time) {
    const pose = emptyPose();
    const now: GunNow = { yaw: NaN, pitch: NaN };
    const m = [0, 0, 0];
    for (let i = 0; i < s.tracks; i++) {
      if (s.extraFrom !== undefined && i >= s.extraFrom) continue;
      const p = s.personOf[i];
      const all = gunsOf(i);
      for (const { guns: g, on } of all) {
        const radius = flashRadius(g.size);
        for (let k = 0; k < g.keys.length; k++) {
          const shots = g.keys[k] >= 0 ? mounts.shots(p, g.keys[k]) : null;
          for (const row of shots ?? []) {
            const t = d.time[row];
            // Another tank of theirs fired then.
            if (on && !on(t)) continue;
            if (!evaluateTrack(s, i, t, 30, pose)) continue;
            const has = mounts.at(p, g.keys[k], t, now);
            muzzleOf(g.muzzles, k, g.rests[k], g.rests[k] + (has && Number.isFinite(now.yaw) ? now.yaw : 0), has ? now.pitch : NaN, m);
            const { f, u } = pose;
            const rx = f[1] * u[2] - f[2] * u[1];
            const ry = f[2] * u[0] - f[0] * u[2];
            const rz = f[0] * u[1] - f[1] * u[0];
            list.add(pose.x, pose.y, pose.z, t, f[0] * m[0] + u[0] * m[1] + rx * m[2], f[1] * m[0] + u[1] * m[1] + ry * m[2], f[2] * m[0] + u[2] * m[1] + rz * m[2], FLASH_SECONDS, EV_FLASH, radius, match(row));
          }
        }
      }
      if (all.length) yield;
    }
  }
  return yield* list.sorted();
}
