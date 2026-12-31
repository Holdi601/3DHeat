/**
 * The hits a Tacview recording holds. ACMI has no hit event with a point:
 * what it gives is
 *
 *   - weapons as objects of their own, with their launcher (`Parent`), that
 *     end (`-id`, "Removed") where they burst - a weapon ending within
 *     `PROXIMITY` metres of an aircraft, vehicle or ship (not its launcher)
 *     is a hit on that unit, placed where the weapon was in the unit's frame
 *     (from its heading, pitch and roll), coming the way the weapon flew;
 *   - `Timeout` events (SourceId, TargetId, AmmoType, Outcome): a weapon's
 *     result as the recorder judged it - the outcome of a hit found above, or
 *     a hit without a point;
 *   - `Health` (1 new, 0 out of combat): each fall is damage - on the hit of
 *     that moment, or a hit without a point;
 *   - `Destroyed`: the unit's death - the last hit on it before is the
 *     killing one, else a kill without a point or a shooter.
 *
 * A weapon's calibre and type come from its name (`mass/ammo.ts`: a DCS
 * shell's id holds its calibre, missiles and bombs typed by public figures);
 * the distance is the weapon's flight, from its first sample to its end.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import type { Vec3 } from '../race/geometry';
import type { Outcome, VehicleHit } from './hits';
import { notSaid } from './hitParts';
import { bodyAxes, personRows } from '../data/flight';
import { trackName, unitsPerMetre } from '../ui/replay/replayData';
import { dcsAmmo } from './mass/ammo';
import { rowReader } from '../data/packed';
import { byMatch, matchIdsOf } from '../data/matchRows';

/** Metres from a unit within which a weapon's end is a hit on it (a missile's proximity fuse and more). */
export const PROXIMITY = 30;
/** Seconds before a death in which the last hit on the unit is the killing one. */
const KILL_WINDOW = 6;
/** Seconds within which a Timeout or a fall of health belongs to a hit found by proximity. */
const PAIR_WINDOW = 3;

const WEAPON = /weapon|missile|rocket|bomb|projectile|shell|torpedo|bullet|grenade/i;
const DECOY = /decoy|flare|chaff|parachute|navaid|bullseye|waypoint|misc/i;

function attr(d: Dataset, name: string): AttributeColumn | null {
  const n = name.toLowerCase();
  return d.attrs.find((a) => a.name.toLowerCase() === n) ?? null;
}

function textOf(a: AttributeColumn | null): (r: number) => string {
  if (!a) return () => '';
  if (a.kind === 'category' && a.categories) {
    const at = rowReader(a);
    const cats = a.categories;
    return (r) => cats[at(r)] ?? '';
  }
  const at = rowReader(a);
  return (r) => (Number.isFinite(at(r)) ? String(at(r)) : '');
}

/** Whether the dataset is a Tacview recording as `data/acmi.ts` reads it. */
export function isAcmiData(d: Dataset): boolean {
  return !!d.personId && !!attr(d, 'EventObjects') && !!attr(d, 'Type') && !!attr(d, 'Event');
}

/** Seconds before a weapon's end over which its speed is measured: long enough that rounded places do not tell. */
const SPEED_SPAN = 0.4;

/**
 * A weapon's speed over its last samples, m/s (`k` data units a metre): the way flown over the last `SPEED_SPAN` s, or
 * the last two places where they lie farther apart. The sample that removes it repeats its last place, so the time is
 * that of the last place it moved to. NaN where it has fewer than two.
 */
export function speedBefore(rows: ArrayLike<number>, start: number, end: number, time: ArrayLike<number>, d: Pick<Dataset, 'px' | 'py' | 'pz'>, k: number): number {
  let b = end;
  const same = (i: number, j: number) => d.px[rows[i]] === d.px[rows[j]] && d.py[rows[i]] === d.py[rows[j]] && d.pz[rows[i]] === d.pz[rows[j]];
  while (b > start && same(b, b - 1)) b--;
  let a = b - 1;
  if (a < start) return NaN;
  while (a > start && time[rows[b]] - time[rows[a]] < SPEED_SPAN) a--;
  const dt = time[rows[b]] - time[rows[a]];
  let way = 0;
  for (let i = a + 1; i <= b; i++) way += Math.hypot(d.px[rows[i]] - d.px[rows[i - 1]], d.py[rows[i]] - d.py[rows[i - 1]], d.pz[rows[i]] - d.pz[rows[i - 1]]);
  return dt > 1e-3 && way > 0 ? way / k / dt : NaN;
}

/** A unit of one match: loaded together, matches run on one clock and share their ids and names. */
interface Track {
  person: number;
  match: number;
  /** Its rows, in time order. */
  rows: Uint32Array;
  id: string;
  type: string;
  name: string;
  label: string;
  weapon: boolean;
  target: boolean;
  parent: string;
  t0: number;
  t1: number;
}

export function acmiHits(d: Dataset): { hits: VehicleHit[]; kinds: Map<string, string> } {
  const g = acmiHitsSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** `acmiHits` in steps, for work spread over frames (`hits.ts`): a recording of thousands of weapons takes tens of milliseconds. */
export function* acmiHitsSteps(d: Dataset): Generator<void, { hits: VehicleHit[]; kinds: Map<string, string> }, void> {
  const hits: VehicleHit[] = [];
  const kinds = new Map<string, string>();
  const rows = personRows(d);
  const time = d.time;
  if (!rows || !time) return { hits, kinds };
  const type = textOf(attr(d, 'Type'));
  const nameCol = textOf(attr(d, 'Name'));
  const parentCol = textOf(attr(d, 'Parent'));
  const event = textOf(attr(d, 'Event'));
  const rollA = attr(d, 'Roll');
  const roll = rollA && rollA.kind !== 'category' ? rowReader(rollA) : null;
  const healthA = attr(d, 'Health');
  const health = healthA && healthA.kind !== 'category' ? (healthA.data as Float32Array) : null;
  const sessionLabel = (r: number) => (d.sessionId ? (d.sessionLabels[d.sessionId[r]] ?? '') : '');
  const k = unitsPerMetre(d);

  const persons = d.personLabels.length;
  const matchAt = matchIdsOf(d).at;
  const tracks: Track[] = [];
  const trackOf = new Map<string, Track>();
  const ids = new Map<string, Track>();
  /** The unit of an id in a match. */
  const byId = (match: number, id: string) => ids.get(`${match}|${id}`);
  const add = (p: number, own: Uint32Array): void => {
    const first = own[0];
    const match = matchAt(first);
    const label = d.personLabels[p] ?? '';
    const id = /#([0-9a-f]+)$/i.exec(label)?.[1]?.toLowerCase() ?? '';
    const ty = type(first);
    let parent = '';
    for (let i = 0; i < own.length && !parent; i++) parent = parentCol(own[i]).trim().toLowerCase();
    const weapon = WEAPON.test(ty);
    const tr: Track = {
      person: p,
      match,
      rows: own,
      id,
      type: ty,
      name: nameCol(first) || ty,
      label: trackName(d, p, first),
      weapon,
      target: !weapon && !DECOY.test(ty) && !!id,
      parent,
      t0: time[first],
      t1: time[own[own.length - 1]],
    };
    tracks.push(tr);
    trackOf.set(`${match}|${p}`, tr);
    if (id) ids.set(`${match}|${id}`, tr);
  };
  for (let p = 0; p < persons; p++) {
    if ((p & 511) === 511) yield;
    if (rows.start[p + 1] > rows.start[p]) for (const own of byMatch(d, rows.rows.subarray(rows.start[p], rows.start[p + 1]))) add(p, own);
  }

  // A track's row nearest `t` (within its span), and its place there between its samples.
  const after = (own: Uint32Array, t: number): number => {
    let lo = 0, hi = own.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (time[own[mid]] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const rowAt = ({ rows: own }: Track, t: number): number => {
    const lo = after(own, t);
    const a = own[lo];
    const b = lo > 0 ? own[lo - 1] : a;
    return Math.abs(time[a] - t) <= Math.abs(time[b] - t) ? a : b;
  };
  const placeAt = ({ rows: own }: Track, t: number): Vec3 | null => {
    const lo = after(own, t);
    const b = own[lo];
    const a = lo > 0 ? own[lo - 1] : b;
    const ta = time[a], tb = time[b];
    const f = tb > ta ? Math.max(0, Math.min(1, (t - ta) / (tb - ta))) : 0;
    const x = d.px[a] + (d.px[b] - d.px[a]) * f, y = d.py[a] + (d.py[b] - d.py[a]) * f, z = d.pz[a] + (d.pz[b] - d.pz[a]) * f;
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : null;
  };
  // A world offset (data units) in a unit's frame at a row (m: x forward, y up, z right).
  const toBody = (row: number, w: Vec3, scale: number): Vec3 | null => {
    if (!d.yaw || !Number.isFinite(d.yaw[row])) return null;
    const pitch = d.pitch && Number.isFinite(d.pitch[row]) ? d.pitch[row] : 0;
    const r = roll && Number.isFinite(roll(row)) ? (roll(row) * Math.PI) / 180 : 0;
    const ax = bodyAxes(d.yaw[row], pitch, r);
    // World x east, y up, -z north into east-north-up.
    const e = w[0] / scale, n = -w[2] / scale, u = w[1] / scale;
    const dot = (v: [number, number, number]) => v[0] * e + v[1] * n + v[2] * u;
    return [dot(ax.fwd), dot(ax.up), dot(ax.right)];
  };
  const kindOf = (tr: Track) => {
    if (!kinds.has(tr.name)) kinds.set(tr.name, tr.type);
    return tr.name;
  };
  const make = (victim: Track, shooter: Track | null, t: number, row: number, outcome: Outcome): VehicleHit => ({
    id: 0,
    side: 'victim',
    victimPerson: victim.person,
    shooterPerson: shooter ? shooter.person : -1,
    distance: null,
    vehicle: kindOf(victim),
    victim: victim.label,
    life: '',
    shooter: shooter ? shooter.label : '',
    shooterVehicle: shooter ? shooter.name : '',
    weapon: '',
    match: sessionLabel(row),
    time: t,
    row,
    local: null,
    exit: null,
    box: null,
    dir: null,
    region: null,
    part: null,
    code: '',
    damage: null,
    armorDamage: null,
    healthAfter: null,
    outcome,
    fatal: false,
    killingShot: false,
    toDeath: null,
    ...notSaid(),
    share: null,
    calibre: null,
    ammoType: null,
    ammoName: null,
    ammoSlot: null,
    ammoBelt: null,
    modules: 0,
    kind: 'hit',
  });

  // ---- weapons that ended at a unit
  const targets = new Map<number, Track[]>();
  for (const tr of tracks) {
    if (!tr.target) continue;
    const of = targets.get(tr.match);
    if (of) of.push(tr);
    else targets.set(tr.match, [tr]);
  }
  const reach = PROXIMITY * k;
  let weapons = 0;
  for (const w of tracks) {
    if (!w.weapon) continue;
    if ((++weapons & 63) === 0) yield;
    const endIndex = w.rows.length - 1;
    const end = w.rows[endIndex];
    const t = time[end];
    const at: Vec3 = [d.px[end], d.py[end], d.pz[end]];
    if (!at.every(Number.isFinite)) continue;
    let best: Track | null = null;
    let bd = reach;
    let bp: Vec3 | null = null;
    for (const tr of targets.get(w.match) ?? []) {
      if (tr.id === w.parent || tr.t0 > t + 1 || tr.t1 < t - 1) continue;
      const p = placeAt(tr, t);
      if (!p) continue;
      const dd = Math.hypot(p[0] - at[0], p[1] - at[1], p[2] - at[2]);
      if (dd < bd) {
        bd = dd;
        best = tr;
        bp = p;
      }
    }
    if (!best || !bp) continue;
    const row = rowAt(best, t);
    const h = make(best, byId(w.match, w.parent) ?? null, t, row, 'hit');
    h.weapon = w.name;
    const ammo = dcsAmmo(w.name, w.type);
    h.calibre = ammo.calibre;
    h.ammoType = ammo.type || null;
    h.ammoName = ammo.name || null;
    const first = w.rows[0];
    const flown = Math.hypot(at[0] - d.px[first], at[1] - d.py[first], at[2] - d.pz[first]) / k;
    if (Number.isFinite(flown) && flown > 0) h.distance = flown;
    h.local = toBody(row, [at[0] - bp[0], at[1] - bp[1], at[2] - bp[2]], k);
    // The way it flew: from its last sample elsewhere (its removal repeats its last place).
    let back = endIndex - 1;
    while (back >= 0 && d.px[w.rows[back]] === at[0] && d.py[w.rows[back]] === at[1] && d.pz[w.rows[back]] === at[2]) back--;
    if (back >= 0) {
      const prev = w.rows[back];
      const v = toBody(row, [at[0] - d.px[prev], at[1] - d.py[prev], at[2] - d.pz[prev]], 1);
      const n = v ? Math.hypot(v[0], v[1], v[2]) : 0;
      if (v && n > 1e-9) h.dir = [v[0] / n, v[1] / n, v[2] / n];
      const speed = speedBefore(w.rows, 0, endIndex, time, d, k);
      if (speed > 0) {
        h.speed = speed;
        h.speedBasis = 'measured';
      }
    }
    h.code = `${Math.round(bd / k)} m`;
    hits.push(h);
  }

  const onUnit = (victim: Track, t: number, shooter: Track | null): VehicleHit | null => {
    let best: VehicleHit | null = null;
    for (const h of hits) {
      if (h.victimPerson !== victim.person || matchAt(h.row) !== victim.match || Math.abs(h.time - t) > PAIR_WINDOW) continue;
      if (shooter && h.shooterPerson >= 0 && h.shooterPerson !== shooter.person) continue;
      if (!best || Math.abs(h.time - t) < Math.abs(best.time - t)) best = h;
    }
    return best;
  };

  // ---- events: Timeout (a weapon's result) and Destroyed
  const deaths: { victim: Track; t: number }[] = [];
  const evCol = attr(d, 'Event');
  if (evCol?.kind === 'category') {
    for (let r = 0; r < d.count; r++) {
      if ((r & 0xffff) === 0xffff) yield;
      const label = event(r);
      if (!label) continue;
      if (/^Destroyed\b/i.test(label)) {
        const tr = trackOf.get(`${matchAt(r)}|${d.personId![r]}`);
        if (tr && !tr.weapon) deaths.push({ victim: tr, t: time[r] });
        continue;
      }
      if (!/^Timeout\b/i.test(label)) continue;
      const fields = new Map<string, string>();
      for (const part of label.slice(label.indexOf(':') + 1).split('|')) {
        const c = part.indexOf(':');
        if (c > 0) fields.set(part.slice(0, c).trim().toLowerCase(), part.slice(c + 1).trim());
      }
      const target = byId(matchAt(r), (fields.get('targetid') ?? '').toLowerCase());
      if (!target) continue;
      const outcome = fields.get('outcome') ?? '';
      if (/miss|none|fail/i.test(outcome)) continue;
      const source = byId(matchAt(r), (fields.get('sourceid') ?? '').toLowerCase()) ?? null;
      const o: Outcome = /kill|destroy/i.test(outcome) ? 'kill' : /hit|damage/i.test(outcome) ? 'damage' : 'hit';
      const t = time[r];
      const found = onUnit(target, t, source);
      if (found) {
        if (o !== 'hit') found.outcome = o;
        if (!found.weapon) found.weapon = fields.get('ammotype') ?? '';
        found.code = [found.code, outcome].filter(Boolean).join(' · ');
        continue;
      }
      const h = make(target, source, t, rowAt(target, t), o);
      h.weapon = fields.get('ammotype') ?? '';
      h.code = outcome;
      hits.push(h);
    }
  }

  // ---- falls of health
  if (health) {
    yield;
    for (const tr of tracks) {
      if (tr.weapon) continue;
      if ((tr.person & 255) === 0) yield;
      let prev = NaN;
      for (const r of tr.rows) {
        const v = health[r];
        if (!Number.isFinite(v)) continue;
        if (Number.isFinite(prev) && v < prev - 1e-4) {
          const t = time[r];
          const dmg = (prev - v) * 100;
          const found = onUnit(tr, t, null);
          if (found && found.damage === null) {
            found.damage = dmg;
            found.healthAfter = v * 100;
            if (found.outcome === 'hit') found.outcome = v <= 0 ? 'kill' : 'damage';
          } else if (!found) {
            const h = make(tr, null, t, r, v <= 0 ? 'kill' : 'damage');
            h.damage = dmg;
            h.healthAfter = v * 100;
            hits.push(h);
          }
        }
        prev = v;
      }
    }
  }

  // ---- deaths: the last hit before is the killing one; without one, a kill of its own
  hits.sort((a, b) => a.time - b.time);
  for (const death of deaths) {
    const own = hits.filter((h) => h.victimPerson === death.victim.person && matchAt(h.row) === death.victim.match && h.time <= death.t + 0.2);
    let last: VehicleHit | null = null;
    for (const h of own) if (h.time >= death.t - KILL_WINDOW) last = h;
    if (!last) {
      last = make(death.victim, null, death.t, rowAt(death.victim, death.t), 'kill');
      own.push(last);
      hits.push(last);
    }
    let total = 0;
    let known = true;
    for (const h of own) {
      h.toDeath = Math.max(0, death.t - h.time);
      if (h.damage === null) known = false;
      else total += h.damage;
      if (h.time >= death.t - KILL_WINDOW && (!last.shooter || h.shooter === last.shooter)) h.fatal = true;
    }
    last.killingShot = true;
    last.fatal = true;
    last.outcome = 'kill';
    if (known && total > 0 && last.damage !== null) last.share = last.damage / total;
  }
  hits.sort((a, b) => a.time - b.time);
  return { hits, kinds };
}
