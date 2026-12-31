/**
 * Near misses of an Arma recording made with OCAP (docs/near-misses.md): every shot with where it ended, against every
 * enemy on foot and every manned enemy vehicle near its way.
 *
 * What the recording holds, and what is worked out:
 *
 * - A bullet or gun round has the frame it was fired in and where it ended (`framesFired`), to the centimetre. Its way
 *   between the shooter and there is worked out (`calc`): straight, lifted by the fall of a rifle bullet. Where it came
 *   down is recorded.
 * - A rocket, missile, shell of a mortar or grenade is a marker with its place each frame; its last place is up to a
 *   frame before its end, so it is carried on to the ground at the unit's height (`calc`).
 * - Where people are is written once a frame (about a second). A shot is taken to be fired half a frame after its
 *   frame began, and people to go straight between frames. Someone running is known to two or three metres only.
 * - The body is a standing one: the recording says nothing of kneeling or lying. Vehicles are a box by their class.
 * - A shot that struck: the recording's hits and kills name shooter and victim. Of that shooter's shots about then, as
 *   many as there were hits, those that ended nearest the victim, are hits and no near misses.
 *   One that ended within a metre of a body in the air is taken for one too: neither a hit nor a miss is claimed.
 * - Recordings of the first OCAP have no heights: only the shots that came down near someone are told, not those that
 *   flew past (over their head by ten metres would look like a hit).
 * - No weapon is written with a bullet: the row has none, never a guess. A rocket or grenade says its own.
 *
 * Whoever a shot came nearest to is its `target`; sides are enemies when they differ and both fight (WEST, EAST, GUER).
 */

import { boxGap, covered, frameOf, inFrame, landed, nearest, passed, type Body, type Miss, type Vec } from '../nearmiss/pass';

/** "Near" and the farthest written, metres from the body or hull: bullets and gun rounds; rockets, shells, grenades. */
export const BULLET_LIMIT = { near: 3, far: 15 };
export const BLAST_LIMIT = { near: 10, far: 50 };
/**
 * The smallest distance the rows can claim (metres): over local public recordings, a shot that hit someone standing
 * ended 0.4 m from their written place in the middle, 2 m in three cases of four.
 */
export const OCAP_MISS_ACCURACY_M = 2;

/** A gun round's mean speed on its way (m/s), for how long it flew and how far it fell under its line. */
const BULLET_MS = 600;
const G = 9.81;
const EYE = 1.5;
/** Something in a bullet's way this near a person is their cover; further off it is just a hill between them. */
const COVER_M = 25;
/** A shot's end no higher over someone's feet than this is the ground. */
const GROUND_M = 0.7;
/** A bullet that ended this near someone's body, over the ground, most likely struck them though no hit was written: no row. */
const STRUCK_M = 1;
/** Two of one shooter's shots at one person no further apart than this (seconds) are one situation. */
const BURST_S = 2;

const MAN: Body = { hl: 0.25, hw: 0.3, bottom: 0, top: 1.8 };
const VEHICLES: Record<string, Body> = {
  car: { hl: 2.4, hw: 1.1, bottom: 0, top: 2 },
  truck: { hl: 3.8, hw: 1.3, bottom: 0, top: 3 },
  apc: { hl: 3.6, hw: 1.5, bottom: 0, top: 2.6 },
  tank: { hl: 3.8, hw: 1.8, bottom: 0, top: 2.6 },
  heli: { hl: 7, hw: 1.6, bottom: 0, top: 4 },
  plane: { hl: 8, hw: 5, bottom: 0, top: 4 },
  sea: { hl: 5, hw: 1.6, bottom: -0.5, top: 2 },
  'static-weapon': { hl: 0.8, hw: 0.8, bottom: 0, top: 1.6 },
  'static-mortar': { hl: 0.8, hw: 0.8, bottom: 0, top: 1.4 },
};
const FIGHTING = new Set(['WEST', 'EAST', 'GUER']);

/** Not fired at anyone, or no danger to them: smoke, light, stun, practice, a laser's battery. */
const HARMLESS = /smoke|flash|stun|chem ?light|strobe|flare|illum|batter|practice|\bIR\b|m18\b|white\)|yellow\)|orange\)|red\)|green\)|blue\)|purple\)|leaflet|parachute|camera|satchel|mine\b|charge/i;

export interface OcapShot {
  /** The shooter's entity id. */
  shooter: number;
  /** The frame it was fired in. */
  frame: number;
  /** A gun round: where it ended (height NaN: not written). */
  end?: Vec;
  /** A tracked projectile: its places, a frame each. */
  track?: [number, Vec][];
  weapon: string;
}

/** Someone who can be missed, at one frame. */
export interface OcapPose {
  x: number;
  y: number;
  /** NaN where the recording has no heights. */
  z: number;
  dir: number;
  /** 0 dead. */
  alive: number;
  side: string;
  /** Sits in a vehicle: that one is missed, not them. */
  rides: boolean;
  /** People in it (vehicles). */
  crew: number;
}

export interface OcapWorld {
  /** Seconds a frame. */
  delay: number;
  /** The entities that can be missed: people, and vehicles by their OCAP class. */
  targets: readonly { id: number; unit: boolean; cls: string; from: number; to: number }[];
  /** An entity's state at a whole frame, or null. */
  pose(id: number, frame: number): OcapPose | null;
  shots: readonly OcapShot[];
  hits: readonly { frame: number; shooter: number; victim: number }[];
}

export interface OcapMiss {
  victim: number;
  shooter: number;
  frame: number;
  /** Seconds from the start. */
  time: number;
  at: Vec;
  from: Vec;
  impact: Vec | null;
  close: Vec | null;
  weapon: string;
  miss: Miss;
  role: 'target' | 'bystander';
  calc: boolean;
  /** Its last stretch, past its last recorded place, is worked out and nothing says what stood there (`missLevel` 0). */
  unchecked: boolean;
  near: number;
  burst: number;
}

/** Whether a marker's text is a projectile someone could be hurt by. */
export const isDangerous = (text: string): boolean => !HARMLESS.test(text);

/** A marker's text as the weapon: without who carried it ("[Rifleman (AT)] Grenade - Frag Grenade"). */
export const weaponOfMarker = (text: string): string => text.replace(/^\[[^\]]*\]\s*/, '').trim();

const mix = (a: number, b: number, s: number) => a + (b - a) * s;

export function ocapNearMisses(w: OcapWorld): OcapMiss[] {
  const out: OcapMiss[] = [];
  const shots = [...w.shots].sort((a, b) => a.frame - b.frame || a.shooter - b.shooter);
  // Everyone's state at the frames in use, decoded once.
  const frames = new Map<number, (OcapPose | null)[]>();
  const posesAt = (f: number): (OcapPose | null)[] => {
    let p = frames.get(f);
    if (!p) {
      if (frames.size > 90) {
        // Shots come in time order: the oldest frames are done with.
        let k = frames.size - 60;
        for (const old of frames.keys()) {
          if (k-- <= 0) break;
          frames.delete(old);
        }
      }
      p = w.targets.map((t) => (f >= t.from && f <= t.to ? w.pose(t.id, f) : null));
      frames.set(f, p);
    }
    return p;
  };
  /** Target `i` at a moment between frames: alive before it, on its way to its next place. */
  const poseOf = (i: number, f: number): OcapPose | null => {
    const f0 = Math.floor(f);
    const a = posesAt(f0)[i];
    if (!a || !a.alive) return null;
    const b = posesAt(f0 + 1)[i];
    if (!b) return a;
    const s = f - f0;
    // A jump of more than 60 m/s on foot is a teleport, not a way.
    if (w.targets[i].unit && Math.hypot(b.x - a.x, b.y - a.y) > 60 * w.delay) return a;
    return { ...a, x: mix(a.x, b.x, s), y: mix(a.y, b.y, s), z: mix(a.z, b.z, s) };
  };
  const bodyOf = (i: number): Body => (w.targets[i].unit ? MAN : (VEHICLES[w.targets[i].cls] ?? VEHICLES.car));

  // The hits, by shooter: each uses up the shot of theirs that ended nearest its victim.
  const hitsOf = new Map<number, { frame: number; victim: number }[]>();
  for (const h of w.hits) {
    let l = hitsOf.get(h.shooter);
    if (!l) hitsOf.set(h.shooter, (l = []));
    l.push(h);
  }
  const index = new Map(w.targets.map((t, i) => [t.id, i]));
  const struck = strikes(shots, hitsOf, (id, f) => {
    const i = index.get(id);
    return i === undefined ? null : (posesAt(Math.floor(f))[i] && poseOf(i, f)) || null;
  });

  const bursts = new Map<string, { id: number; t: number }>();
  let nextBurst = 1;
  shots.forEach((shot, k) => {
    const by = w.pose(shot.shooter, shot.frame);
    if (!by || !FIGHTING.has(by.side)) return;
    const next = w.pose(shot.shooter, shot.frame + 1) ?? by;
    const limit = shot.track ? BLAST_LIMIT : BULLET_LIMIT;
    const from: Vec = [mix(by.x, next.x, 0.5), mix(by.y, next.y, 0.5), mix(by.z, next.z, 0.5) + EYE];
    const flat = !Number.isFinite(from[2]) || (shot.end !== undefined && !Number.isFinite(shot.end[2]));
    const way = shot.track ? trackWay(shot.track) : bulletWay(from, shot.end!, shot.frame + 0.5, w.delay);
    if (!way) return;
    const found: { i: number; r: Found }[] = [];
    let maybe = false;
    // The box round the way, for a cheap first look.
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of way.points) {
      x0 = Math.min(x0, p[0]);
      x1 = Math.max(x1, p[0]);
      y0 = Math.min(y0, p[1]);
      y1 = Math.max(y1, p[1]);
    }
    const pad = limit.far + 12;
    const f0 = Math.floor(way.points[0][3]);
    const now = posesAt(f0);
    for (let i = 0; i < w.targets.length; i++) {
      const p = now[i];
      const id = w.targets[i].id;
      if (!p || !p.alive || p.rides || id === shot.shooter || (!w.targets[i].unit && !p.crew)) continue;
      if (p.side === by.side || !FIGHTING.has(p.side)) continue;
      // Over a long flight people walk: their reach is added.
      const walk = pad + (way.points[way.points.length - 1][3] - f0) * w.delay * (w.targets[i].unit ? 7 : 25);
      if (p.x < x0 - walk || p.x > x1 + walk || p.y < y0 - walk || p.y > y1 + walk) continue;
      if (struck[k]?.has(id)) continue;
      const r = against(way, bodyOf(i), (f) => poseOf(i, f), from, limit.far, flat, w.delay);
      if (r === 'struck') maybe = true;
      else if (r) found.push({ i, r });
    }
    found.sort((a, b) => a.r.miss.distance - b.r.miss.distance);
    found.forEach(({ i, r }, n) => {
      const id = w.targets[i].id;
      const time = r.f * w.delay;
      const key = `${shot.shooter} ${id}`;
      const had = shot.track ? undefined : bursts.get(key);
      const burst = had && time - had.t <= BURST_S ? had.id : nextBurst++;
      if (!shot.track) bursts.set(key, { id: burst, t: time });
      out.push({
        victim: id, shooter: shot.shooter, frame: Math.floor(r.f), time, at: r.at, from: flat ? [from[0], from[1], NaN] : from,
        impact: way.end, close: r.close, weapon: shot.weapon, miss: r.miss, role: n === 0 && !maybe && !struck[k]?.size ? 'target' : 'bystander',
        calc: r.calc, unchecked: r.unchecked ?? false, near: Math.min(1, r.miss.distance / limit.near), burst,
      });
    });
  });
  return out;
}

/** A way: points (x, y, z, frame), how it came in at its end, where that is (null: not known to a metre), and its lift between. */
interface Way {
  points: [number, number, number, number][];
  /** Metres the way is over the straight line in the middle of a piece, a frame long. */
  sag: number;
  end: Vec | null;
  bullet: boolean;
}

function bulletWay(from: Vec, end: Vec, frame: number, delay: number): Way | null {
  const d = Math.hypot(end[0] - from[0], end[1] - from[1], Number.isFinite(end[2]) && Number.isFinite(from[2]) ? end[2] - from[2] : 0);
  if (!(d > 0.5)) return null;
  const t = d / BULLET_MS;
  return { points: [[...from, frame], [end[0], end[1], end[2], frame + t / delay]], sag: (G * t * t) / 8, end, bullet: true };
}

function trackWay(track: [number, Vec][]): Way | null {
  const points = track.map(([f, p]) => [p[0], p[1], p[2], f] as [number, number, number, number]);
  // Lying still at its end (a thrown grenade that has come to rest): that is where it went off.
  let n = points.length;
  while (n > 1 && Math.hypot(points[n - 1][0] - points[n - 2][0], points[n - 1][1] - points[n - 2][1], (points[n - 1][2] || 0) - (points[n - 2][2] || 0)) < 0.3) n--;
  const rest = n < points.length;
  // One place alone says no way.
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  return { points: rest ? points.slice(0, Math.max(n, 2)) : points, sag: 0, end: rest ? [last[0], last[1], last[2]] : null, bullet: false };
}

interface Found {
  miss: Miss;
  at: Vec;
  close: Vec | null;
  /** The frame, with its fraction. */
  f: number;
  calc: boolean;
  unchecked?: boolean;
}

function against(way: Way, body: Body, pose: (f: number) => OcapPose | null, from: Vec, far: number, flat: boolean, delay: number): Found | 'struck' | null {
  const last = way.points[way.points.length - 1];
  const before = way.points[way.points.length - 2];
  const span = last[3] - before[3];
  let v: Vec = [(last[0] - before[0]) / (span * delay), (last[1] - before[1]) / (span * delay), (last[2] - before[2]) / (span * delay)];
  // A bullet's way at its end is steeper than its line by its fall.
  if (way.bullet && !flat) v = [v[0], v[1], v[2] - (G * span * delay) / 2];
  const zOf = (p: OcapPose) => (flat ? 0 : p.z);
  /** The miss of one that came down at `e`. */
  const down = (e: Vec, f: number, calc: boolean): Found | null => {
    const p = pose(Math.min(f, last[3] + 1));
    if (!p) return null;
    const miss = landed(body, frameOf(p.dir), [e[0] - p.x, e[1] - p.y, flat ? 0 : e[2] - p.z], flat ? [v[0], v[1], NaN] : v, [e[0] - from[0], e[1] - from[1]]);
    if (flat) miss.up = NaN;
    if (!(miss.distance > 1e-6) || miss.distance > far) return null;
    return { miss, at: [p.x, p.y, p.z], close: flat ? null : e, f, calc, unchecked: calc };
  };
  if (flat) return way.end ? down(way.end, last[3], false) : null;

  let best: { n: ReturnType<typeof nearest>; k: number; f: number; p: OcapPose } | null = null;
  for (let k = 0; k + 1 < way.points.length; k++) {
    const a = way.points[k], b = way.points[k + 1];
    const pa = pose(a[3]), pb = pose(b[3]);
    const p = pa ?? pb;
    if (!p) continue;
    const q = pb ?? p, o = pa ?? p;
    const A: Vec = [a[0] - o.x, a[1] - o.y, a[2] - zOf(o)];
    const B: Vec = [b[0] - q.x, b[1] - q.y, b[2] - zOf(q)];
    const fr = frameOf(p.dir);
    let n = nearest(body, inFrame(fr, ...A), inFrame(fr, ...B));
    if (n.gap > far + way.sag) continue;
    if (way.sag > 0.01) {
      // The way over its line by the round's fall: 4 s (1 - s) of its middle, taken where it came nearest.
      const lift = way.sag * 4 * n.s * (1 - n.s);
      n = nearest(body, inFrame(fr, A[0], A[1], A[2] + lift), inFrame(fr, B[0], B[1], B[2] + lift));
    }
    if (!best || n.gap < best.n.gap) best = { n, k, f: mix(a[3], b[3], n.s), p };
  }
  if (!best) return null;
  const p = pose(best.f) ?? best.p;
  const floor = p.z + body.bottom;
  const atEnd = best.k === way.points.length - 2 && best.n.s > 1 - 1e-6;
  if (way.end && !way.bullet && atEnd) return down(way.end, last[3], false);
  if (way.bullet && last[2] - floor > GROUND_M) {
    const q = pose(last[3]) ?? p;
    if (boxGap(body, ...inFrame(frameOf(q.dir), last[0] - q.x, last[1] - q.y, last[2] - q.z)) <= STRUCK_M) return 'struck';
  }
  if (atEnd) {
    if (way.bullet) {
      if (last[2] - floor <= GROUND_M) return down([last[0], last[1], last[2]], last[3], false);
      const q = pose(last[3]) ?? p;
      const e: Vec = [last[0] - q.x, last[1] - q.y, last[2] - q.z];
      const miss = covered(body, frameOf(q.dir), e, v, COVER_M);
      // Carried on it would have come nearer: something stood between.
      if (miss && miss.distance < best.n.gap - 1e-6) return miss.distance <= far ? { miss, at: [q.x, q.y, q.z], close: null, f: last[3], calc: true } : null;
    } else if (v[2] < 0 && last[2] >= floor) {
      const s = (floor - last[2]) / v[2];
      // Gone within the frame after its last place.
      if (s <= delay * 1.5) return down([last[0] + v[0] * s, last[1] + v[1] * s, floor], last[3] + s / delay, true);
      return null;
    }
  }
  if (best.n.gap <= 1e-6 || best.n.gap > far) return null;
  const a = way.points[best.k], b = way.points[best.k + 1];
  const s = best.n.s;
  const close: Vec = [mix(a[0], b[0], s), mix(a[1], b[1], s), mix(a[2], b[2], s) + way.sag * 4 * s * (1 - s)];
  return { miss: passed(body, best.n), at: [p.x, p.y, p.z], close, f: best.f, calc: way.bullet && !atEnd };
}

/** Per shot, whom it struck: each hit takes, of its shooter's shots about then, the one that ended nearest the victim. */
function strikes(shots: readonly OcapShot[], hitsOf: Map<number, { frame: number; victim: number }[]>, at: (id: number, f: number) => OcapPose | null): (Set<number> | undefined)[] {
  const out: (Set<number> | undefined)[] = new Array(shots.length);
  const byShooter = new Map<number, number[]>();
  shots.forEach((s, i) => {
    if (!hitsOf.has(s.shooter)) return;
    let l = byShooter.get(s.shooter);
    if (!l) byShooter.set(s.shooter, (l = []));
    l.push(i);
  });
  const pairs: { i: number; h: number; victim: number; d: number }[] = [];
  let hit = 0;
  for (const [shooter, mine] of byShooter) {
    for (const h of hitsOf.get(shooter)!) {
      const id = hit++;
      for (const i of mine) {
        const s = shots[i];
        const ended = s.track ? s.track[s.track.length - 1][0] + 1 : s.frame;
        if (h.frame < s.frame - 1 || h.frame > ended + 3) continue;
        const e = s.track ? s.track[s.track.length - 1][1] : s.end!;
        const p = at(h.victim, h.frame) ?? at(h.victim, h.frame - 1);
        const d = p ? Math.hypot(e[0] - p.x, e[1] - p.y) : 0;
        pairs.push({ i, h: id, victim: h.victim, d });
      }
    }
  }
  pairs.sort((a, b) => a.d - b.d);
  const used = new Set<number>();
  const taken = new Set<string>();
  for (const p of pairs) {
    const blast = !!shots[p.i].track;
    // A bullet strikes one hit's worth; a blast everyone it hurt.
    if (used.has(p.h) || (!blast && taken.has(`${p.i}`))) continue;
    used.add(p.h);
    taken.add(`${p.i}`);
    (out[p.i] ??= new Set()).add(p.victim);
  }
  return out;
}
