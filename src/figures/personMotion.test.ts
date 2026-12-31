import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { falls, Keyed, personMotions, personNow, postureColumns, stanceCode, STEP_S, trackSteps, type PersonTrack } from './personMotion';
import { articulate, meshOf, MESH_STRIDE } from './instances';
import { CATALOG } from './catalog';
import { gaitWord, LIMB, POSE_MARK, speedQ, stanceWord } from './personRig';

interface Row {
  t: number;
  x: number;
  y?: number;
  z: number;
  yaw?: number;
  [column: string]: number | string | undefined;
}

/** One made-up person's rows as a dataset, any other keys as columns. */
function table(rows: Row[]): Dataset {
  const names = Object.keys(rows[0]).filter((k) => !['t', 'x', 'y', 'z', 'yaw'].includes(k));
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
    py: Float32Array.from(rows, (r) => r.y ?? 0),
    pz: Float32Array.from(rows, (r) => r.z),
    yaw: Float32Array.from(rows, (r) => r.yaw ?? 0),
    personId: new Uint32Array(rows.length),
    personLabels: ['made up'],
    timeSorted: true,
    attrs,
  } as unknown as Dataset;
}

const LEG = 0.94;
function track(rows: Row[], leg = LEG): PersonTrack {
  const d = table(rows);
  const g = trackSteps(d, postureColumns(d), { rows: rows.map((_, i) => i), from: 0, to: rows.length }, leg);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

describe('one who goes down', () => {
  it('keeps the way they faced where the rows only say 0 from then on', () => {
    const rows: Row[] = Array.from({ length: 41 }, (_, i) => ({ t: i / 10, x: 0, z: 0, yaw: i >= 20 && i < 30 ? 0 : 1.4, downed: i >= 20 && i < 30 ? 1 : 0 }));
    const d = table(rows);
    const all = { rows: rows.map((_, i) => i), from: 0, to: rows.length };
    const down = postureColumns(d)!.downed!;
    expect(falls(d, down, all)).toEqual([{ from: 1.9, to: 3, yaw: d.yaw![0] }]);
    // A heading told while down is believed.
    const told = table(rows.map((r) => ({ ...r, yaw: r.downed ? 0.6 : 1.4 })));
    expect(falls(told, down, all)).toEqual([]);
  });
});

describe('a stance said while standing still', () => {
  it('is taken where the path leaves that row out', () => {
    // Stands from 0 to 10 s; from 6 s on the rows say kneeling, but the path only has the first and the last.
    const rows: Row[] = Array.from({ length: 101 }, (_, i) => ({ t: i / 10, x: 0, z: 0, crouch: i >= 60 && i < 90 ? 1 : 0 }));
    const d = table(rows);
    const g = trackSteps(d, postureColumns(d), { rows: [0, 100], from: 0, to: 2 }, LEG, 0, { rows: rows.map((_, i) => i), from: 0, to: rows.length });
    let r = g.next();
    while (!r.done) r = g.next();
    const level = (t: number) => (r.value as PersonTrack).level.at(t);
    expect(level(5.8)).toBe(0);
    expect(level(6.5)).toBe(1);
    expect(level(8.8)).toBe(1);
    expect(level(9.5)).toBe(0);
  });
});

const span = (from: number, to: number, hz: number) => Array.from({ length: Math.round((to - from) * hz) + 1 }, (_, i) => from + i / hz);

/** A walk with everything in it: off from rest, a curve, faster, sideways, backwards, to rest. Looks along +x all the time. */
function walk(hz: number): Row[] {
  let x = 0, z = 0, t0 = 0;
  const out: Row[] = [];
  // A finer clock than the rows: the path is the same however often it is sampled.
  for (let i = 0; i <= 12 * 480; i++) {
    const t = i / 480;
    const v = Math.min(1, t / 0.6) * Math.min(1, Math.max(0, (12 - t) / 0.6)) * (t < 5 ? 1.6 : 1.6 + 2.6 * Math.min(1, t - 5));
    const way = t < 3 ? 0 : t < 5 ? 0.5 * (t - 3) : t < 8 ? 1 : t < 9 ? 1 + (Math.PI - 1) * (t - 8) : Math.PI;
    x += v * Math.cos(way) * (t - t0);
    z += v * Math.sin(way) * (t - t0);
    t0 = t;
    if (i % Math.round(480 / hz) === 0) out.push({ t, x, z, yaw: Math.PI / 2 });
  }
  return out;
}

describe('people: motion from the rows', () => {
  it('reads the same at a moment played forwards, backwards or jumped to', () => {
    const rows = walk(16).map((r) => ({ ...r, stance: r.t < 4 ? 'stand' : r.t < 6 ? 'crouch' : r.t < 8 ? 'prone' : 'stand', lean: r.t > 2 && r.t < 3 ? -1 : 0 }));
    const p = track(rows);
    const times = span(0, 12, 97);
    const read = (order: number[]) => {
      const got: string[] = [];
      for (const i of order) got[i] = JSON.stringify(p.at(times[i], NaN, NaN, personNow()));
      return got;
    };
    const ahead = times.map((_, i) => i);
    const first = read(ahead);
    expect(read([...ahead].reverse())).toEqual(first);
    expect(read(ahead.map((i) => (i * 389) % times.length))).toEqual(first);
  });

  it('keeps the standing foot where it is: at any speed, sideways, backwards, slowed down', () => {
    const t = CATALOG.soldier.build();
    const mesh = meshOf(t);
    const m = mesh.data;
    const leg = Math.floor(-m[21]) / 1000;
    // A corner of each sole.
    const sole = (limb: number) => {
      let best = -1;
      for (let v = 0; v < mesh.count; v++) {
        const o = v * MESH_STRIDE;
        if (Math.floor(m[o + 19] + 0.0005) === limb && m[o + 1] < 0.02 && (best < 0 || Math.abs(m[o]) < Math.abs(m[best]))) best = o;
      }
      return best;
    };
    const feet = [sole(LIMB.legL), sole(LIMB.legR)];
    const at = [0, 0, 0];
    for (const hz of [16, 64]) {
      const p = track(walk(hz), leg);
      const now = personNow();
      for (const rate of [60, 240]) {
        let planted = 0;
        let slid = 0;
        let went = 0;
        const last: ([number, number] | null)[] = [null, null];
        for (const s of span(1, 11, rate)) {
          // Where the figure is drawn: between the rows.
          let k = 0;
          while (k + 2 < p.n && p.t[k + 1] <= s) k++;
          const u = Math.min(1, (s - p.t[k]) / (p.t[k + 1] - p.t[k]));
          const x = p.x[k] + (p.x[k + 1] - p.x[k]) * u;
          const z = p.z[k] + (p.z[k + 1] - p.z[k]) * u;
          p.at(s, x, z, now);
          went += now.speed / rate;
          feet.forEach((o, i) => {
            articulate(m, o, m[o], m[o + 1], m[o + 2], gaitWord(speedQ(now.speed), now.phase), POSE_MARK, true, at, 0, stanceWord(0, false, now.legs, 0));
            // It looks along +x all the time: the figure's frame is the world's.
            const here: [number, number] | null = at[1] < 0.012 ? [x + at[0], z + at[2]] : null;
            if (here && last[i]) {
              planted++;
              slid += Math.hypot(here[0] - last[i]![0], here[1] - last[i]![1]);
            }
            last[i] = here;
          });
        }
        expect(planted).toBeGreaterThan(5 * rate);
        // Both feet's slide on the ground against the way gone.
        expect(slid / went, `${hz} rows a second, ${rate} frames a second`).toBeLessThan(0.12);
      }
    }
  });

  it('steps back when backing off and turns the legs when going aside', () => {
    const go = (way: number) => track(span(0, 4, 20).map((t) => ({ t, x: 1.5 * t * Math.cos(way), z: 1.5 * t * Math.sin(way), yaw: Math.PI / 2 }))).at(2, NaN, NaN, personNow());
    const strides = (way: number) => {
      const p = track(span(0, 4, 20).map((t) => ({ t, x: 1.5 * t * Math.cos(way), z: 1.5 * t * Math.sin(way), yaw: Math.PI / 2 })));
      return p.phaseAt(3, NaN, NaN) - p.phaseAt(1, NaN, NaN);
    };
    expect(go(0).legs).toBeCloseTo(0, 2);
    expect(go(Math.PI / 2).legs).toBeCloseTo(Math.PI / 2, 2);
    expect(go(-Math.PI / 4).legs).toBeCloseTo(-Math.PI / 4, 2);
    expect(go(Math.PI).legs).toBeCloseTo(0, 2);
    expect(strides(0)).toBeGreaterThan(1);
    expect(strides(Math.PI)).toBeLessThan(-1);
  });

  it('turns the legs with the body and the way between rows more than a second apart', () => {
    // Straight on at 3 m/s, looking round to the right and back, a row every 1.2 s (an Arma 3 recording).
    const look = (i: number) => (i % 2 ? 1.2 : 0);
    const p = track(Array.from({ length: 20 }, (_, i) => ({ t: 1.2 * i, x: 0, z: -3.6 * i, yaw: look(i) })));
    let worst = 0;
    for (let t = 2; t < 20; t += 0.03) {
      const f = t / 1.2 - Math.floor(t / 1.2);
      const body = look(Math.floor(t / 1.2)) * (1 - f) + look(Math.floor(t / 1.2) + 1) * f;
      worst = Math.max(worst, Math.abs(p.legs.at(t) + body));
    }
    // It was a right angle off before the last third of a second, then turned at once.
    expect(worst).toBeLessThan(0.12);
  });

  it('eases a stance said by a word, one on its way to another going on from where it is', () => {
    const p = track(span(0, 6, 10).map((t) => ({ t, x: 0, z: 0, stance: t < 1 ? 'standing' : t < 1.15 ? 'crouched' : t < 3 ? 'stand' : t < 5 ? 'prone' : 'stand' })));
    const level = (t: number) => p.at(t, NaN, NaN, personNow()).level;
    expect(level(0.9)).toBe(0);
    // Turned back two thirds of the way down.
    expect(Math.max(...span(0, 2.5, 200).map(level))).toBeCloseTo(0.2 / STEP_S, 1);
    expect(level(3 + STEP_S)).toBeCloseTo(1, 1);
    expect(level(3.9)).toBe(2);
    expect(level(5.9)).toBe(0);
    let before = level(0);
    for (const t of span(0, 6, 400)) {
      const now = level(t);
      expect(Math.abs(now - before)).toBeLessThan(1.2 / (400 * STEP_S));
      before = now;
    }
  });

  it('follows shares and flags of any game, a flag at a body\'s pace', () => {
    const shares = track(span(0, 2, 16).map((t) => ({ t, x: 0, z: 0, duck: Math.max(0, Math.min(1, (t - 1) / 0.25)), airborne: t > 1.5 ? 1 : 0 })));
    expect(shares.at(1.125, NaN, NaN, personNow()).level).toBeCloseTo(0.5, 1);
    expect(shares.at(1.4, NaN, NaN, personNow()).level).toBe(1);
    expect(shares.at(1.9, NaN, NaN, personNow()).air).toBe(1);
    expect(shares.at(1.2, NaN, NaN, personNow()).air).toBe(0);
    const flag = track(span(0, 2, 16).map((t) => ({ t, x: 0, z: 0, crouching: t > 1 ? 1 : 0 })));
    const way = span(0.9, 1.4, 500).map((t) => flag.at(t, NaN, NaN, personNow()).level);
    expect(way.some((v) => v > 0.2 && v < 0.8)).toBe(true);
    expect(way[way.length - 1]).toBe(1);
    const both = track(span(0, 2, 16).map((t) => ({ t, x: 0, z: 0, crouch: 1, prone: t > 1 ? 1 : 0, stance: t > 1 ? 'supine' : 'crouch' })));
    expect(both.at(1.9, NaN, NaN, personNow())).toMatchObject({ level: 2, supine: true });
  });

  it('lies on the back while downed, whatever else the row says, and gets up again', () => {
    const down = (t: number) => (t > 2 && t < 5 ? 1 : 0);
    for (const more of [{}, { crouch: 0 }, { stance: 'stand' }]) {
      const p = track(span(0, 8, 8).map((t) => ({ t, x: 0, z: 0, downed: down(t), ...more })));
      expect(p.at(1, 0, 0, personNow()).level).toBe(0);
      const lying = p.at(4, 0, 0, personNow());
      expect([lying.level, lying.supine]).toEqual([2, true]);
      expect(p.at(7, 0, 0, personNow()).level).toBe(0);
    }
  });

  it('rolls from the belly onto the back by way of a crouch', () => {
    const p = track(span(0, 4, 10).map((t) => ({ t, x: 0, z: 0, stance: t < 1 ? 'prone' : 'supine' })));
    let flipped = NaN;
    let was = false;
    for (const t of span(0, 4, 500)) {
      const n = p.at(t, NaN, NaN, personNow());
      if (n.supine !== was) {
        flipped = n.level;
        was = n.supine;
      }
    }
    expect(flipped).toBeLessThan(1.05);
    expect(p.at(3.9, NaN, NaN, personNow())).toMatchObject({ level: 2, supine: true });
  });

  it('is in the air for a jump, not on stairs or in a lift', () => {
    const jump = track(span(0, 2, 32).map((t) => ({ t, x: 4 * t, z: 0, y: t > 1 && t < 1.7 ? 7 * (t - 1) - 10 * (t - 1) ** 2 : 0 })));
    expect(Math.max(...span(1, 1.7, 100).map((t) => jump.at(t, NaN, NaN, personNow()).air))).toBe(1);
    expect(jump.at(0.5, NaN, NaN, personNow()).air).toBe(0);
    const stairs = track(span(0, 2, 32).map((t) => ({ t, x: 3.5 * t, z: 0, y: 2.4 * t })));
    expect(Math.max(...span(0, 2, 100).map((t) => stairs.at(t, NaN, NaN, personNow()).air))).toBe(0);
    const lift = track(span(0, 2, 32).map((t) => ({ t, x: 0, z: 0, y: 1.2 * t })));
    expect(Math.max(...span(0, 2, 100).map((t) => lift.at(t, NaN, NaN, personNow()).air))).toBe(0);
  });

  it('counts no strides for jitter, a round\'s new place or a lift', () => {
    const p = track(span(0, 10, 16).map((t, i) => ({ t, x: (i % 2) * 0.003 + (t > 5 ? 80 : 0), z: 0 })));
    expect(p.at(8, NaN, NaN, personNow()).phase).toBeCloseTo(p.at(0, NaN, NaN, personNow()).phase, 3);
    expect(p.at(8, NaN, NaN, personNow()).speed).toBe(0);
    expect(p.moving(8)).toBe(false);
    const w = track(walk(16));
    expect(w.moving(4)).toBe(true);
    expect(w.moving(12.9)).toBe(false);
  });

  it('is worked out for a dataset with no posture columns too', () => {
    const d = table(walk(8));
    const m = personMotions(d)!;
    const p = m.track(0, LEG)!;
    expect(p).toBeTruthy();
    expect(p.at(4, NaN, NaN, personNow())).toMatchObject({ level: 0, lean: 0, air: 0 });
    // Asked for again it is the same one; for another figure's legs another.
    expect(m.track(0, LEG * 1.01)).toBe(p);
    expect(m.track(0, LEG * 1.3)).not.toBe(p);
    expect(personMotions(d)).toBe(m);
  });
});

describe('a value over time', () => {
  it('keeps few keys for a value that rests', () => {
    const k = new Keyed();
    for (let i = 0; i < 1000; i++) k.add(i, i < 500 ? 0 : 1);
    expect(k.t.length).toBeLessThan(6);
    expect(k.at(100)).toBe(0);
    expect(k.at(900)).toBe(1);
  });

  it('lays a downed person face up, face down where the word says prone (cuffed where they fell)', () => {
    const d = {
      count: 3,
      attrs: [
        { name: 'stance', kind: 'category', data: new Uint32Array([0, 1, 2]), min: 0, max: 2, categories: ['down', 'prone', 'stand'] },
        { name: 'downed', kind: 'number', data: new Float32Array([1, 1, 0]), min: 0, max: 1 },
      ],
    } as unknown as Dataset;
    const c = postureColumns(d);
    expect([stanceCode(c, 0), stanceCode(c, 1), stanceCode(c, 2)]).toEqual([3, 2, 0]);
  });
});

describe('the rows of a person in one match of several', () => {
  it('are found once, not looked through again for every person of every frame', () => {
    // Two matches at once under one name: every other row is the other match's.
    const rows: Row[] = Array.from({ length: 400 }, (_, i) => ({ t: i / 10, x: i, z: 0 }));
    let reads = 0;
    const ids = Uint32Array.from(rows, (_, i) => (i < 50 || i > 300 ? 1 : i % 2));
    const d = { ...table(rows), sessionLabels: ['a', 'b'], sessionId: new Proxy(ids, { get: (o, k) => (typeof k === 'string' && /^\d+$/.test(k) && reads++, Reflect.get(o, k, o)) }) } as unknown as Dataset;
    const m = personMotions(d, 0)!;
    let first = m.everyRowOf(0);
    for (let i = 0; i < 100 && !first; i++) first = m.everyRowOf(0);
    expect(Array.from(first!.rows).slice(first!.from, first!.to).every((r) => ids[r] === 0)).toBe(true);
    expect(first!.to - first!.from).toBe(ids.filter((x) => x === 0).length);
    const once = reads;
    for (let i = 0; i < 60; i++) expect(m.everyRowOf(0)).toBe(first);
    expect(reads).toBe(once);
  });
});
