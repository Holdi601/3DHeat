import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import type { Clip } from './clips';
import { clipIndex } from './clips';
import { POSE_WORDS } from './clipFigure';
import { overWeight, personState, PeopleClips, PersonPoser, styleSet, WAYS, type PersonSkeleton, type PersonState } from './peoplePose';
import { Changes, peopleTrackSteps, styleColumns, TWIST, type PeopleTrack } from './peopleTrack';
import { postureColumns, trackSteps, type PathRows } from './personMotion';
import { LIVE_ROWS, LivePoses, POSE_ROWS, PoseStore } from './poseStore';
import { flagColumn } from './personActions';
import { WEAPON } from './personRig';
import type { SliceJob } from '../data/slices';

/**
 * People moved by their game's clips, on a made-up figure: hips a metre up, two straight legs, a spine, an arm. Its
 * walks are made so that the foot on the ground stands perfectly still at the speed they are made for: whatever slides
 * then is the viewer's doing.
 */
const JOINTS = ['Pelvis', 'spine_1', 'clavicle_RI', 'hand_RI', 'thigh_LE', 'foot_LE', 'thigh_RI', 'foot_RI'];
const PARENT = [-1, 0, 1, 2, 0, 4, 0, 6];
const PLACE = [[0, 1, 0], [0, 0.2, 0], [0, 0.3, 0.2], [0, -0.5, 0], [0, 0, -0.1], [0, -1, 0], [0, 0, 0.1], [0, -1, 0]];
const skeleton: PersonSkeleton = {
  names: JOINTS,
  parent: PARENT,
  rest: Float32Array.from(PLACE.flat()),
  inverseBind: Float32Array.from(JOINTS.flatMap(() => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])),
};

const KEYS = 41;
/** Turns a leg hanging down so that its foot is `x` ahead and `z` to the right. */
function leg(x: number, z: number): number[] {
  const l = Math.hypot(x, z);
  const a = Math.asin(Math.min(0.999, l));
  if (l < 1e-9) return [0, 0, 0, 1];
  // About the axis that takes down towards (x, z): up x way.
  const ax = [-(-z) / l, 0, x / l];
  const s = Math.sin(a / 2);
  return [-ax[0] * s, 0, ax[2] * s, Math.cos(a / 2)];
}

function clip(name: string, seconds: number, keys: number, of: (f: number) => number[][], speed = 0): Clip {
  const data = new Float32Array(keys * JOINTS.length * 7);
  for (let k = 0; k < keys; k++) of(k / (keys - 1)).forEach((q, j) => data.set([...q, ...PLACE[j]], (k * JOINTS.length + j) * 7));
  return { name, seconds, keys, joints: JOINTS, data, facts: { seconds, loop: true, ...(speed ? { speed } : {}) } };
}
const ONE = [0, 0, 0, 1];
const arm = (a: number) => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];

/** A walk of `speed` with a stride of `metres` the way `way` (an eighth turn each), its hand carried at `hand`. */
function walk(name: string, speed: number, metres: number, way: number, hand = 0): Clip {
  const A = metres / 4;
  const w = (way * Math.PI) / 4;
  // The left foot is ahead at 0 and goes back on the ground over the first half; the right one the other way round.
  const at = (f: number) => (f < 0.5 ? A - 4 * A * f : -A + 4 * A * (f - 0.5));
  return clip(name, metres / speed, KEYS, (f) => {
    const l = at(f);
    const r = at((f + 0.5) % 1);
    return [ONE, ONE, arm(hand), ONE, leg(l * Math.cos(w), l * Math.sin(w)), ONE, leg(r * Math.cos(w), r * Math.sin(w)), ONE];
  }, speed);
}
const still = (name: string, hand: number, hang = 0) => clip(name, 2, 3, () => [ONE, arm(hang), arm(hand), ONE, ONE, ONE, ONE, ONE]);

const library = new PeopleClips(
  [
    ...WAYS.flatMap((d, i) => [walk(`swat/walk:${d}`, 1.2, 1.2, i, 1), walk(`swat/run:${d}`, 3, 1.6, i, 1), walk(`unarmed/walk:${d}`, 1.4, 1.3, i), walk(`swat/crouchWalk:${d}`, 0.6, 0.8, i, 1)]),
    walk('swat/sprint:f', 5, 1.9, 0, 1),
    still('swat/idle', 1),
    still('swat/crouch', 1, 0.4),
    still('unarmed/idle', 0),
    still('swat/hold:low_ready', 0.4),
    still('swat/crouchHold:low_ready', 0.4),
    { ...still('all/death:1', 0, 1.5), seconds: 1 },
    // Giving up: the back bends over two seconds, then stays bent; bound, more.
    clip('comply/kneel', 2, 21, (f) => [ONE, arm(f), ONE, ONE, ONE, ONE, ONE, ONE]),
    still('comply/down', 0, 1),
    still('cuffed/down', 0, 1.4),
    still('cowering/idle', 0, 0.7),
    // Doing something: the whole body in the one, a layer in the other (its legs say nothing).
    clip('action/stagger', 1, 5, () => [ONE, arm(0.8), arm(2), ONE, leg(0.5, 0), ONE, ONE, ONE]),
    { ...clip('action/reload', 1, 5, () => [ONE, arm(0.8), arm(2), ONE, leg(0.5, 0), ONE, ONE, ONE]), facts: { seconds: 1, loop: false, layer: true } },
  ],
  { joints: JOINTS, hip: 1 },
);

type Row = { t: number; x: number; z: number; yaw?: number; [k: string]: number | string | undefined };
function table(rows: Row[]): Dataset {
  const names = Object.keys(rows[0]).filter((k) => !['t', 'x', 'z', 'yaw'].includes(k));
  const attrs = names.map((name): AttributeColumn => {
    if (typeof rows[0][name] === 'string') {
      const categories = [...new Set(rows.map((r) => String(r[name])))];
      return { name, kind: 'category', categories, data: Uint32Array.from(rows, (r) => categories.indexOf(String(r[name]))) } as unknown as AttributeColumn;
    }
    return { name, kind: 'number', data: Float32Array.from(rows, (r) => r[name] as number) } as unknown as AttributeColumn;
  });
  return {
    count: rows.length,
    time: Float64Array.from(rows, (r) => r.t),
    px: Float32Array.from(rows, (r) => r.x),
    py: new Float32Array(rows.length),
    pz: Float32Array.from(rows, (r) => r.z),
    yaw: Float32Array.from(rows, (r) => r.yaw ?? 0),
    personId: new Uint32Array(rows.length),
    personLabels: ['made up'],
    timeSorted: true,
    attrs,
  } as unknown as Dataset;
}
function all<T>(g: SliceJob<T>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}
const flags = (d: Dataset, name: string) => flagColumn(d.attrs.find((a) => a.name === name));
function track(rows: Row[], arms?: number[]): PeopleTrack {
  const d = table(rows);
  const r: PathRows = { rows: rows.map((_, i) => i), from: 0, to: rows.length };
  const c = postureColumns(d);
  return all(peopleTrackSteps(d, all(trackSteps(d, c, r, 0.9)), r, styleColumns(d, arms ? Uint8Array.from(arms) : null, c?.downed ?? null, flags(d, 'cuffed'), flags(d, 'surrendered')), library));
}

const FPS = 60;
interface Shown {
  words: Uint16Array;
  /** The joints' places in the world. */
  at: number[][];
  s: PersonState;
}
/** What is drawn at `t`: placed and turned as the rows are, straight between them. */
function show(rows: Row[], k: PeopleTrack, t: number, dead = NaN): Shown {
  let i = 0;
  while (i + 2 < rows.length && rows[i + 1].t <= t) i++;
  const f = Math.max(0, Math.min(1, (t - rows[i].t) / (rows[i + 1].t - rows[i].t)));
  const mix = (a: number, b: number) => a + (b - a) * f;
  const x = mix(rows[i].x, rows[i + 1].x), z = mix(rows[i].z, rows[i + 1].z), yaw = mix(rows[i].yaw ?? 0, rows[i + 1].yaw ?? 0);
  const poser = new PersonPoser(skeleton, library);
  const s = personState();
  k.at(t, x, z, yaw, dead, 1, s);
  const words = new Uint16Array(JOINTS.length * POSE_WORDS);
  expect(poser.pose(s, false, words, 0)).toBe(true);
  // A heading of 0 looks along -z, right of it is +x.
  const c = Math.cos(yaw), n = Math.sin(yaw);
  const at = JOINTS.map((j) => {
    const p = poser.place(j);
    return [x + p[0] * n + p[2] * c, p[1], z - p[0] * c + p[2] * n];
  });
  return { words, at, s };
}

/** Rows along a path given by speed, the way it goes and where they look, ten a second. */
function go(seconds: number, of: (t: number) => { v: number; way: number; yaw: number; more?: Record<string, number | string> }): Row[] {
  const out: Row[] = [];
  let x = 0, z = 0;
  for (let i = 0; i <= seconds * 100; i++) {
    const { v, way, yaw, more } = of(i / 100);
    if (i % 10 === 0) out.push({ t: i / 100, x, z, yaw, ...more });
    x += Math.sin(way) * v * 0.01;
    z -= Math.cos(way) * v * 0.01;
  }
  return out;
}

const FEET = [JOINTS.indexOf('foot_LE'), JOINTS.indexOf('foot_RI')];
/** How far the foot that carries (the one going back) slides, of the way gone. */
function slide(rows: Row[], from: number, to: number): number {
  const k = track(rows);
  let slid = 0, gone = 0;
  let last = show(rows, k, from);
  for (let t = from + 1 / FPS; t <= to; t += 1 / FPS) {
    const now = show(rows, k, t);
    const f = ((now.s.phase % 1) + 1) % 1;
    const w = f < 0.5 ? FEET[0] : FEET[1];
    // Not in the frame the weight changes over.
    if (Math.abs(f - 0.5) > 0.06 && f > 0.06 && f < 0.94) {
      slid += Math.hypot(now.at[w][0] - last.at[w][0], now.at[w][2] - last.at[w][2]);
      gone += Math.hypot(now.at[0][0] - last.at[0][0], now.at[0][2] - last.at[0][2]);
    }
    last = now;
  }
  return slid / gone;
}

describe('people moved by their own clips', () => {
  it('feet stay where they step, at the speed of a walk, between walk and run, and any way they go', () => {
    for (const v of [0.8, 1.2, 1.6, 2.2, 3, 3.6])
      for (const way of [0, 0.4, Math.PI / 4, Math.PI / 2, 2.8, Math.PI]) {
        const got = slide(go(6, () => ({ v, way, yaw: 0 })), 1, 5);
        expect(got, `${v} m/s, ${way.toFixed(2)} rad`).toBeLessThan(0.06);
      }
  });

  it('feet stay on a curve, changing pace, looking elsewhere', () => {
    const rows = go(12, (t) => ({ v: 1.2 + 0.8 * Math.sin(t / 2), way: 0.4 * t, yaw: 0.4 * t + 0.6 * Math.sin(t) }));
    expect(slide(rows, 1, 11)).toBeLessThan(0.25);
  });

  /** Everything at once: off, faster, sideways, crouched, the weapon down, another style, standing, looking round, killed. */
  const busy = go(20, (t) => ({
    v: t < 1 ? 0 : t < 13 ? Math.min(1, t - 1) * (t < 5 ? 1.2 : 3) : t < 14 ? 3 * (14 - t) : 0,
    way: t < 8 ? 0 : Math.min(1.5, (t - 8) * 2),
    yaw: t < 14.5 ? 0 : Math.min(2.4, (t - 14.5) * 2),
    more: { moveStyle: t < 11 ? 'male01_swat_rifle_strafe' : t < 12 ? 'male01_shared_unarmed' : 'male01_swat_rifle_strafe', crouch: t > 6 && t < 7 ? 1 : 0 },
  }));
  const arms = busy.map((r) => (r.t > 3 && r.t < 9 ? WEAPON.low : WEAPON.ready));

  it('the same at a moment played to, sought or run backwards', () => {
    const k = track(busy, arms);
    const times = Array.from({ length: 19 * 7 }, (_, i) => i / 7);
    const forward = times.map((t) => show(busy, k, t, 18).words);
    const other = track(busy, arms);
    for (let i = times.length - 1; i >= 0; i--) expect(show(busy, other, times[i], 18).words).toEqual(forward[i]);
    // Paused: nothing moves.
    expect(show(busy, k, 4.321, 18).words).toEqual(show(busy, k, 4.321, 18).words);
  });

  it('nothing snaps from one frame to the next', () => {
    const k = track(busy, arms);
    let worst = 0, when = 0;
    let last = show(busy, k, 0, 18).at;
    for (let t = 1 / FPS; t < 20; t += 1 / FPS) {
      const now = show(busy, k, t, 18).at;
      now.forEach((p, j) => {
        const by = Math.hypot(p[0] - last[j][0], p[1] - last[j][1], p[2] - last[j][2]);
        if (by > worst) [worst, when] = [by, t];
      });
      last = now;
    }
    // The foot of one who runs at 3 m/s swings at twice that, 0.1 m a frame, and a change of pace adds to it.
    expect(worst, `at ${when.toFixed(2)} s`).toBeLessThan(0.2);
  });

  it('looks round over standing feet, then steps round', () => {
    const rows = go(12, (t) => ({ v: 0, way: 0, yaw: t < 2 ? 0 : t < 4 ? 0.5 : t < 5 ? 0.5 + (t - 4) * 1.5 : 2 }));
    const k = track(rows);
    const foot = (t: number) => show(rows, k, t).at[FEET[0]];
    const by = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);
    expect(by(foot(1), foot(3.5))).toBeLessThan(0.02);
    expect(show(rows, k, 3.5).s.feet).toBeCloseTo(-0.5, 2);
    expect(by(foot(1), foot(9))).toBeGreaterThan(0.1);
    for (let t = 0; t < 12; t += 0.05) expect(Math.abs(show(rows, k, t).s.feet)).toBeLessThan(1.7 * TWIST);
  });

  it('the hands hold the weapon as the rows say while the legs walk', () => {
    const rows = go(8, () => ({ v: 1.2, way: 0, yaw: 0, more: { moveStyle: 'male01_swat_rifle' } }));
    const hand = (code: number) => {
      const s = show(rows, track(rows, rows.map(() => code)), 4);
      return { up: s.at[3][1], foot: s.at[FEET[0]] };
    };
    const ready = hand(WEAPON.ready), low = hand(WEAPON.low), away = hand(WEAPON.holstered);
    expect(low.up).toBeLessThan(ready.up - 0.05);
    expect(away.up).toBeLessThan(low.up - 0.01);
    for (let i = 0; i < 3; i++) expect(low.foot[i]).toBeCloseTo(ready.foot[i], 6);
  });

  it('a clip laid over moves the arms alone, one of the whole body the legs too while they stand', () => {
    const at = (over: string, v: number, overAt = 0.5) => {
      const rows = go(6, () => ({ v, way: 0, yaw: 0, more: { moveStyle: 'male01_swat_rifle' } }));
      const k = track(rows);
      const poser = new PersonPoser(skeleton, library);
      const s = personState();
      k.at(4, 0, 0, 0, NaN, 1, s);
      Object.assign(s, { over, overAt });
      expect(poser.pose(s, false, new Uint16Array(JOINTS.length * POSE_WORDS), 0)).toBe(true);
      return JOINTS.map((j) => [...poser.place(j)]);
    };
    const off = (a: number[][], b: number[][], j: string) => Math.hypot(...a[JOINTS.indexOf(j)].map((x, i) => x - b[JOINTS.indexOf(j)][i]));
    for (const v of [0, 1.2]) {
      const [plain, layer, whole] = ['', 'action/reload', 'action/stagger'].map((o) => at(o, v));
      expect(off(layer, plain, 'hand_RI')).toBeGreaterThan(0.1);
      expect(off(whole, plain, 'hand_RI')).toBeGreaterThan(0.1);
      expect(off(layer, plain, 'foot_LE')).toBeLessThan(1e-6);
      if (v) expect(off(whole, plain, 'foot_LE')).toBeLessThan(1e-6);
      else expect(off(whole, plain, 'foot_LE')).toBeGreaterThan(0.3);
      // It comes and goes softly.
      expect(off(at('action/stagger', v, 0.001), plain, 'hand_RI')).toBeLessThan(0.01);
      expect(off(at('action/stagger', v, 0.999), plain, 'hand_RI')).toBeLessThan(0.01);
    }
  });

  it('down when knocked out, up again after, down for good when killed', () => {
    const rows = go(14, (t) => ({ v: 0, way: 0, yaw: 0, more: { downed: t > 4 && t < 8 ? 1 : 0 } }));
    const k = track(rows);
    expect(show(rows, k, 3).s.down).toBeNaN();
    expect(show(rows, k, 6).s.down).toBeGreaterThan(1.5);
    expect(show(rows, k, 10).s.down).toBeNaN();
    expect(show(rows, k, 13, 11).s.down).toBeCloseTo(2, 5);
  });

  it('a pack whose sets lack a move walks with the nearest there is', () => {
    expect(library.find('scared', 'walk', 2)?.name).toBe('unarmed/walk:r');
    expect(library.find('rifle', 'walk', 4)?.name).toBe('swat/walk:b');
    expect(library.find('nobody', 'walk', 4)).toBeNull();
    expect(new PersonPoser(skeleton, library).pose({ ...personState(), set: 'nobody', before: 'nobody' }, false, new Uint16Array(JOINTS.length * POSE_WORDS), 0)).toBe(false);
  });

  it('makes no more cycles at once than it may, and the same ones in the end', () => {
    const clips = [walk('swat/walk:f', 1.2, 1.2, 0), walk('swat/walk:fr', 1.2, 1.2, 1), walk('swat/run:f', 3, 1.6, 0), walk('swat/run:fr', 3, 1.6, 1)];
    const rest = { joints: JOINTS, hip: 1 };
    const free = new PeopleClips(clips, rest);
    const few = new PeopleClips(clips, rest);
    const want = free.stride('swat', 0, 1.9, Math.PI / 8);
    expect(want).toBeGreaterThan(1);
    let asked = 0;
    let got = NaN;
    do {
      few.may = 1;
      few.short = false;
      got = few.stride('swat', 0, 1.9, Math.PI / 8);
      expect(++asked).toBeLessThan(40);
    } while (few.short);
    expect(asked).toBeGreaterThan(3);
    expect(got).toBe(want);
  });

  it('one with a limp walks as others do before they run', () => {
    const rest = { joints: JOINTS, hip: 1 };
    const lib = new PeopleClips([walk('injured/walk:f', 0.5, 0.6, 0), walk('unarmed/walk:f', 1.4, 1.3, 0), walk('unarmed/run:f', 3.5, 1.8, 0)], rest);
    const parts: { clip: Clip; w: number }[] = [];
    const at = (v: number) => {
      lib.legs('injured', false, v, 0, parts);
      return parts.map((p) => p.clip.name).join();
    };
    expect(at(0.5)).toBe('injured/walk:f');
    expect(at(1.4)).toBe('unarmed/walk:f');
    expect(at(3.5)).toBe('unarmed/run:f');
  });

  it('the styles a recording names', () => {
    const want: Record<string, string> = {
      male01_swat_rifle_strafe: 'swat', male01_suspect_rifle_strafe: 'rifle', male01_suspect_rifle_suspicious: 'rifle_suspicious', male01_suspect_rifle_strafe_injured: 'rifle_injured',
      male01_suspect_pistol_strafe: 'pistol', male01_shared_unarmed_scared: 'scared', male01_shared_unarmed_strafe_hesitation: 'hesitation', male02_shared_cuffed: 'cuffed',
      male02_shared_comply: 'comply', male01_civilian_cowering: 'cowering', male01_civilian_injured: 'injured', male01_shared_unarmed: 'unarmed', '': '',
    };
    for (const [w, s] of Object.entries(want)) expect(styleSet(w), w).toBe(s);
  });

  it('one who gives up kneels down from the moment they do, then is bound; one who cowers cowers: whatever the style says', () => {
    // The style goes on saying `scared`, as a recording's does.
    const rows: Row[] = Array.from({ length: 201 }, (_, i) => ({ t: i / 20, x: 0, z: 0, moveStyle: 'male01_shared_unarmed_scared', surrendered: i >= 60 ? 1 : 0, cuffed: i >= 140 ? 1 : 0 }));
    const k = track(rows);
    // How far the back is bent: the shoulder's way ahead of the hips.
    const bent = (t: number) => {
      const p = show(rows, k, t).at;
      return Math.abs(Math.atan2(p[2][2] - p[1][2], p[2][1] - p[1][1]));
    };
    const [upright, half, down, bound] = [bent(2.9), bent(4), bent(6.5), bent(9)];
    expect(half - upright).toBeGreaterThan(0.2);
    expect(down - half).toBeGreaterThan(0.2);
    expect(bound - down).toBeGreaterThan(0.2);
    for (let t = 2.5; t < 9; t += 1 / FPS) expect(Math.abs(bent(t + 1 / FPS) - bent(t)), `at ${t}`).toBeLessThan(0.08);
    // Sought or run backwards: the same.
    expect([bent(9), bent(6.5), bent(4), bent(2.9)]).toEqual([bound, down, half, upright]);
    const cower = track(rows.slice(0, 50), rows.slice(0, 50).map((_, i) => (i >= 20 ? WEAPON.cower : 0)));
    const s = personState();
    cower.at(2, 0, 0, 0, NaN, 1, s);
    expect(s.set).toBe('cowering');
  });

  it('a change that comes before the last is over waits for it', () => {
    const c = new Changes(0.3);
    const o = { now: 0, before: 0, mix: 0, since: 0, gone: 0 };
    c.add(0, 1);
    c.add(5, 2);
    c.add(5.1, 3);
    c.at(5.2, o);
    expect(o).toMatchObject({ now: 2, before: 1 });
    c.at(5.29, o);
    expect(o.mix).toBeCloseTo(0.29 / 0.3, 5);
    c.at(5.45, o);
    expect(o).toMatchObject({ now: 3, before: 2 });
    // There and back within the wait: it never happened.
    const d = new Changes(0.3);
    for (const [t, v] of [[0, 1], [5, 2], [5.1, 3], [5.15, 2]]) d.add(t, v);
    expect(d.v).toEqual([1, 2]);
  });

  it('the index names the joints and the clips all share', () => {
    expect(clipIndex({ format: 2, file: 'people.clips.glb', skin: 'a.skin.glb', of: 'x' })).toEqual({ file: 'people.clips.glb', skin: 'a.skin.glb', names: {} });
    expect(clipIndex({ format: 2, file: 'people.clips.glb', skin: '../a.skin.glb' })).toBeUndefined();
    expect(clipIndex({ format: 2, file: 'people.clips.glb' })).toBeUndefined();
  });
});

describe('the finished poses of people in the pose texture', () => {
  it('a place a person, kept while drawn, let go after; only changed rows are written', () => {
    const l = new LivePoses();
    const who = {};
    const a = l.slot(who, 1, 35)!;
    expect(l.slot(who, 1, 35)).toBe(a);
    const seen = new Set([a.at]);
    let n = 1;
    for (let p = 2; ; p++) {
      const s = l.slot(who, p, 35);
      if (!s) break;
      expect(seen.has(s.at)).toBe(false);
      seen.add(s.at);
      n++;
    }
    expect(n).toBeGreaterThan(150);
    [...l.changed(0)];
    expect([...l.changed(0)]).toEqual([]);
    l.wrote(a);
    const rows = [...l.changed(100)];
    expect(rows).toHaveLength(1);
    expect(rows[0].rows).toBeLessThan(3);
    // Nobody drawn for half a second: their places are free.
    for (let i = 0; i < 40; i++) [...l.changed(0)];
    expect(l.slot(who, 9999, 35)).not.toBeNull();
  });

  it('beside the figures with made poses, written before them, again for another renderer', () => {
    const s = new PoseStore(POSE_ROWS);
    expect(s.liveBase()).toBe(-1);
    s.uploader(true);
    const base = s.liveBase();
    expect(base).toBeGreaterThanOrEqual(0);
    const first = [...s.next()];
    expect(first.reduce((x, y) => x + y.rows, 0)).toBe(LIVE_ROWS);
    expect([...s.next()]).toEqual([]);
    s.uploader(false);
    s.uploader(true);
    expect([...s.next()].reduce((x, y) => x + y.rows, 0)).toBe(LIVE_ROWS);
  });
});

describe('a clip laid over: how much shows', () => {
  it('a long clip (an arrest, 5.3 s) is in full a quarter second after it starts, a short one in a sixth', () => {
    expect(overWeight(0, 5.33)).toBe(0);
    expect(overWeight(0.35 / 5.33, 5.33)).toBe(1);
    expect(overWeight(0.1 / 5.33, 5.33)).toBeGreaterThan(0.1);
    expect(overWeight(1, 5.33)).toBe(0);
    expect(overWeight(0.5, 0.6)).toBe(1);
    expect(overWeight(0.05, 0.6)).toBeLessThan(1);
    expect(overWeight(0.05, 0.6)).toBeGreaterThan(0);
  });
});
