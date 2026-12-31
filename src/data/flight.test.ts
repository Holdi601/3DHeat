import { describe, expect, it } from 'vitest';
import { workMs } from '../../tools/work-ms.mjs';
import { paramKindIn, aeroAngles, bodyAxes, casOf, deriveSeries, flightSeries, flightSeriesReady, flightSeriesSoon, G0, GATHER_STEP, gatherTrack, gatherTrackSteps, isa, loadFactor, machOf, personRows, personRowsSteps, segmentsOf, valueAt, windowSlope } from './flight';
import { sliceBudget, sliceFrame } from './slices';
import type { Dataset } from '../state/types';

/** A dataset of one person's samples, positions in metres (x east, y up, z south). */
function track(samples: { t: number; x: number; y: number; z: number; heading?: number; pitch?: number; roll?: number }[], extra: Record<string, number[]> = {}): Dataset {
  const n = samples.length;
  const attrs = [];
  if (samples[0].roll !== undefined) {
    attrs.push({ name: 'heading', kind: 'number', data: Float32Array.from(samples.map((s) => s.heading!)), min: 0, max: 360 });
    attrs.push({ name: 'pitch', kind: 'number', data: Float32Array.from(samples.map((s) => s.pitch!)), min: -90, max: 90 });
    attrs.push({ name: 'roll', kind: 'number', data: Float32Array.from(samples.map((s) => s.roll!)), min: -180, max: 180 });
  }
  for (const [name, v] of Object.entries(extra)) attrs.push({ name, kind: 'number', data: Float32Array.from(v), min: 0, max: 1 });
  return {
    count: n,
    px: Float32Array.from(samples.map((s) => s.x)),
    py: Float32Array.from(samples.map((s) => s.y)),
    pz: Float32Array.from(samples.map((s) => s.z)),
    time: Float32Array.from(samples.map((s) => s.t)),
    personId: new Uint32Array(n),
    personLabels: ['a'],
    attrs,
    timeSorted: true,
    yaw: null,
    pitch: null,
    sessionId: null,
  } as unknown as Dataset;
}

describe('flight data', () => {
  it("makes the persons' rows once however many jobs ask for them at the same time", () => {
    const n = 1_000_000;
    const d = { count: n, personId: new Uint32Array(n).map((_, i) => i % 7), personLabels: [...'abcdefg'], timeSorted: true, attrs: [] } as unknown as Dataset;
    const run = (jobs: ReturnType<typeof personRowsSteps>[]) => {
      let steps = 0;
      const out: unknown[] = [];
      for (let left = jobs.length; left; ) {
        jobs.forEach((g, i) => {
          if (out[i]) return;
          steps++;
          const r = g.next();
          if (r.done) {
            out[i] = r.value;
            left--;
          }
        });
      }
      return { steps, out };
    };
    const alone = run([personRowsSteps({ ...d })]).steps;
    const five = run(Array.from({ length: 5 }, () => personRowsSteps(d)));
    expect(new Set(five.out).size).toBe(1);
    expect(five.steps).toBeLessThanOrEqual(alone + 5);
    expect(personRows(d)).toBe(five.out[0]);
    // The one that began it stops: the next goes on from there.
    const e = { ...d };
    personRowsSteps(e).next();
    expect(personRows(e)!.start[7]).toBe(n);
  });

  it('has the ISA atmosphere', () => {
    expect(isa(0).T).toBeCloseTo(288.15);
    expect(isa(0).p).toBeCloseTo(101325, 0);
    expect(isa(0).rho).toBeCloseTo(1.225, 3);
    expect(isa(0).a).toBeCloseTo(340.3, 1);
    expect(isa(11000).T).toBeCloseTo(216.65);
    expect(isa(11000).p).toBeCloseTo(22632, -1);
    expect(machOf(295.07, 11000)).toBeCloseTo(1, 2);
  });

  it('estimates calibrated airspeed from true airspeed', () => {
    // At sea level CAS is TAS.
    expect(casOf(150, 0)).toBeCloseTo(150, 1);
    // 250 m/s TAS at 10 km: equivalent airspeed 145 m/s, CAS a little above it for compressibility.
    const eas = 250 * Math.sqrt(isa(10000).rho / 1.225);
    expect(casOf(250, 10000)).toBeGreaterThan(eas);
    expect(casOf(250, 10000)).toBeLessThan(eas * 1.08);
    // Supersonic at sea level stays continuous.
    expect(casOf(400, 0)).toBeCloseTo(400, -1);
  });

  it('takes slopes over a window, not frame to frame, and never across a gap', () => {
    const t = [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 20, 20.25, 20.5];
    const v = t.map((x) => (x < 10 ? 3 * x : 1000 - 2 * x));
    const s = windowSlope(t, v, 0.5, segmentsOf(t, 5));
    for (let i = 0; i < 7; i++) expect(s[i]).toBeCloseTo(3);
    for (let i = 7; i < 10; i++) expect(s[i]).toBeCloseTo(-2);
    // A jitter of the sample at one frame moves the slope a little, not by its frame-to-frame jump.
    const w = t.slice(0, 7).map((x) => 3 * x);
    w[3] += 0.3;
    const j = windowSlope(t.slice(0, 7), w, 0.5);
    expect(Math.abs(j[3] - 3)).toBeLessThan(0.05);
    expect(Math.abs(j[2] - 3)).toBeLessThan(0.5);
  });

  it('takes no speed from two samples a moment apart', () => {
    // A destroyer at 10 m/s, an update a second and now and then two 0.02 s apart, the second a little off.
    const t = [0, 1, 2, 2.02, 3, 4, 5];
    const v = t.map((x) => 10 * x);
    v[3] += 1.3;
    const s = windowSlope(t, v, 0.5, segmentsOf(t, 5), 0.25);
    for (const x of s) expect(Math.abs(x - 10)).toBeLessThan(1.5);
    // Nothing else in the segment: no speed rather than a wrong one.
    expect(windowSlope([0, 0.02], [0, 1.5], 0.5, undefined, 0.25)[0]).toBeNaN();
  });

  it('steps over long runs without a value, with the slopes of a walk through them', () => {
    // The plain walk, sample by sample: what the slopes are defined as.
    const walked = (t: number[], v: number[], half: number, seg: number[] | undefined, span: number) =>
      t.map((_, i) => {
        const same = (j: number) => j >= 0 && j < t.length && (!seg || seg[j] === seg[i]);
        let a = i;
        let b = i;
        while (same(a - 1) && t[i] - t[a - 1] <= half) a--;
        while (same(b + 1) && t[b + 1] - t[i] <= half) b++;
        if (span) {
          while (a < b && !Number.isFinite(v[a])) a++;
          while (b > a && !Number.isFinite(v[b])) b--;
          while (t[b] - t[a] < span) {
            let p = a - 1;
            while (same(p) && !Number.isFinite(v[p])) p--;
            let q = b + 1;
            while (same(q) && !Number.isFinite(v[q])) q++;
            if (!same(p) && !same(q)) break;
            if (same(p) && (!same(q) || t[i] - t[p] < t[q] - t[i])) a = p;
            else b = q;
          }
          if (t[b] - t[a] < span / 4) return NaN;
        }
        const at: number[] = [];
        for (let j = a; j <= b; j++) if (Number.isFinite(v[j])) at.push(j);
        if (at.length < 2) return NaN;
        const mean = (f: (j: number) => number) => at.reduce((s, j) => s + f(j), 0) / at.length;
        const tm = mean((j) => t[j]);
        const vm = mean((j) => v[j]);
        const den = at.reduce((s, j) => s + (t[j] - tm) ** 2, 0);
        return den > 1e-12 ? at.reduce((s, j) => s + (t[j] - tm) * (v[j] - vm), 0) / den : NaN;
      });
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let round = 0; round < 300; round++) {
      const n = 1 + Math.floor(rnd() * 40);
      const t: number[] = [];
      const v: number[] = [];
      const seg: number[] = [];
      for (let i = 0; i < n; i++) {
        t.push(i ? t[i - 1] + (rnd() < 0.2 ? 0 : rnd() * 0.6) : 0);
        v.push(rnd() < 0.4 || (i > n / 3 && i < (n * 2) / 3 && round % 2) ? NaN : rnd() * 100);
        seg.push(i ? seg[i - 1] + (rnd() < 0.05 ? 1 : 0) : 0);
      }
      const s = round % 3 ? seg : undefined;
      const span = round % 4 ? 0.25 : 0;
      const got = windowSlope(t, v, 0.5, s, span);
      walked(t, v, 0.5, s, span).forEach((w, i) => (Number.isFinite(w) ? expect(got[i]).toBeCloseTo(w, 6) : expect(got[i]).toBeNaN()));
    }
  });

  it('a unit whose places end long before its rows is worked out as fast as any other', () => {
    // 120 rows a second for ten minutes, dead after two: twenty seconds in one piece before, and the page stood still.
    const n = 72_000;
    const f = (at: (i: number) => number) => Float64Array.from({ length: n }, (_, i) => at(i));
    const lost = (at: (i: number) => number) => f((i) => (i < n / 5 ? at(i) : NaN));
    const t0 = performance.now();
    const s = deriveSeries({ person: 0, rows: new Uint32Array(n), time: f((i) => i / 120), x: lost((i) => i / 60), y: lost(() => 0), z: lost(() => 0), values: {}, altitude: null, yaw: null, pitch: null } as never);
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(s.values.gs[1000]).toBeCloseTo(2, 1);
    expect(s.values.gs[n - 1]).toBeNaN();
  });

  /** A ship's or a man's track along x at `speed` with an event column: `events[i]` labels, places given. */
  const withEvents = (rows: { t: number; x: number; e: string }[], extra: Partial<Dataset> = {}, more: string[] = []): Dataset => {
    const d = track(rows.map((r) => ({ t: r.t, x: r.x, y: 0, z: 0 })));
    const labels = [...new Set(rows.map((r) => r.e))];
    d.attrs.push({ name: 'event', kind: 'category', categories: labels, data: Uint32Array.from(rows.map((r) => labels.indexOf(r.e))), min: 0, max: labels.length } as never);
    for (const m of more) d.attrs.push({ name: m, kind: 'number', data: new Float32Array(rows.length), min: 0, max: 0 } as never);
    return Object.assign(d, extra);
  };

  it("leaves a shell's impact on its shooter's rows out of the shooter's speed", () => {
    // A tank at 10 m/s whose shells land 3 km off; the impact at 2 s stands before the position row of that instant.
    const rows: { t: number; x: number; e: string }[] = [];
    for (let i = 0; i < 40; i++) {
      const t = i * 0.25;
      if (i === 8) rows.push({ t, x: 3000, e: 'impact' });
      rows.push({ t, x: 10 * t, e: 'position' });
      if (i % 7 === 3) rows.push({ t: t + 0.1, x: 3000, e: 'impact' });
    }
    const s = flightSeries(withEvents(rows), 0)!;
    for (let i = 0; i < s.time.length; i++) {
      expect(s.values.gs![i]).toBeCloseTo(10, 1);
      // The row's place on the track is the shooter's then, not where its shell landed.
      expect(s.x[i]).toBeCloseTo(10 * s.time[i], 1);
    }
    // One only ever heard firing has no speed.
    const heard = withEvents([{ t: 0, x: 0, e: 'position' }, { t: 1, x: 10, e: 'shot' }, { t: 2, x: 900, e: 'impact' }, { t: 3, x: 20, e: 'shot' }]);
    heard.personId!.set([0, 1, 1, 1]);
    heard.personLabels.push('b');
    expect([...flightSeries(heard, 1)!.values.gs!].every(Number.isNaN)).toBe(true);
  });

  it('takes a respawn for no move', () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ t: i * 0.1, x: i < 30 ? 0.5 * i : 4000 + 0.5 * i, e: 'position' }));
    rows.splice(30, 0, { t: 2.95, x: 15, e: 'damage' });
    const gs = flightSeries(withEvents(rows), 0)!.values.gs!;
    for (const v of gs) expect(v).toBeCloseTo(5, 0);
    // A missile that leaves the rail is one: it gets faster step by step.
    const boost = flightSeries(track(Array.from({ length: 40 }, (_, i) => ({ t: i * 0.1, x: 0.5 * 300 * (i * 0.1) ** 2, y: 0, z: 0 }))), 0)!.values.gs!;
    expect(boost[30]).toBeCloseTo(900, -1);
  });

  it("reads a World of Warships ship's speed in the game's knots, out of sight too", () => {
    // 30 kt is 2.685 units a second: a battle's sailing is sped up 5.22 times over the game's 30 m a unit.
    const v = 30 / 11.1715;
    const seen = Array.from({ length: 80 }, (_, i) => ({ t: i * 0.25, x: v * i * 0.25, e: 'position' }));
    const at = { metresPerUnit: 15 } as Partial<Dataset>;
    const s = flightSeries(withEvents(seen, at, ['battleTime']), 0)!;
    expect(valueAt(s, 'gs', 10) / 0.514444).toBeCloseTo(30, 0);
    // Known only to its map's grid square, a step of 2.44 units at a time.
    const grid = seen.map((r) => ({ ...r, x: Math.round(r.x / 2.4426) * 2.4426 }));
    const g = flightSeries(withEvents(grid, at, ['battleTime']), 0)!;
    for (let t = 4; t < 16; t += 0.5) expect(Math.abs(valueAt(g, 'gs', t) / 0.514444 - 30)).toBeLessThan(9);
  });

  it('builds body axes from heading, pitch and roll', () => {
    const a = bodyAxes(Math.PI / 2, 0, 0);
    expect(a.fwd[0]).toBeCloseTo(1);
    expect(a.right[1]).toBeCloseTo(-1);
    expect(a.up[2]).toBeCloseTo(1);
    // Rolled right 90°: the right wing points down, the top to the right.
    const r = bodyAxes(0, 0, Math.PI / 2);
    expect(r.right[2]).toBeCloseTo(-1);
    expect(r.up[0]).toBeCloseTo(1);
  });

  it('reads angle of attack and sideslip off the velocity', () => {
    const axes = bodyAxes(0, (5 * Math.PI) / 180, 0);
    // Flying level north with the nose 5° up: 5° angle of attack.
    const { aoa, aos } = aeroAngles([0, 100, 0], axes);
    expect((aoa * 180) / Math.PI).toBeCloseTo(5);
    expect(aos).toBeCloseTo(0);
    const side = aeroAngles([10, 100, 0], bodyAxes(0, 0, 0));
    expect((side.aos * 180) / Math.PI).toBeCloseTo(5.71, 1);
  });

  it('gives 1 g in level flight and the turn load in a banked turn', () => {
    expect(loadFactor([0, 0, 0], [0, 0, 1], [100, 0, 0])).toBeCloseTo(1);
    // A level 60° bank turn: 2 g. Centripetal g·tan60 toward the turn.
    const bank = Math.PI / 3;
    const axes = bodyAxes(0, 0, bank);
    const a: [number, number, number] = [G0 * Math.tan(bank), 0, 0];
    expect(loadFactor(a, axes.up, [0, 100, 0])).toBeCloseTo(2);
    expect(loadFactor(a, null, [0, 100, 0])).toBeCloseTo(2);
  });

  it('derives speed, climb, turn rate and G for a level turn without spikes', () => {
    // A circle of radius 1000 m at 200 m/s, flown clockwise (a right turn), sampled at 4 Hz with jitter.
    const R = 1000;
    const V = 200;
    const w = V / R;
    const bank = Math.atan((V * V) / R / G0);
    const samples = [];
    for (let i = 0; i < 400; i++) {
      const t = i * 0.25 + (i % 3 === 1 ? 0.02 : 0);
      const th = w * t;
      // East sin, north cos: heading = th, clockwise.
      const east = R * Math.sin(th);
      const north = R * Math.cos(th) - R;
      samples.push({ t, x: east + (i % 2 ? 0.2 : -0.2), y: 3000, z: -north, heading: ((th * 180) / Math.PI + 90) % 360, pitch: 0, roll: (bank * 180) / Math.PI });
    }
    const s = flightSeries(track(samples), 0)!;
    const mid = (id: string) => s.values[id].slice(20, 380);
    const range = (a: Float64Array) => [Math.min(...a), Math.max(...a)];
    const [vLo, vHi] = range(mid('tas'));
    expect(vLo).toBeGreaterThan(V * 0.98);
    expect(vHi).toBeLessThan(V * 1.02);
    const [tLo, tHi] = range(mid('turnRate'));
    const want = (w * 180) / Math.PI;
    expect(tLo).toBeGreaterThan(want * 0.95);
    expect(tHi).toBeLessThan(want * 1.05);
    const [gLo, gHi] = range(mid('g'));
    const gWant = 1 / Math.cos(bank);
    expect(gLo).toBeGreaterThan(gWant * 0.95);
    expect(gHi).toBeLessThan(gWant * 1.05);
    const [rLo, rHi] = range(mid('turnRadius'));
    expect(rLo).toBeGreaterThan(R * 0.95);
    expect(rHi).toBeLessThan(R * 1.05);
    expect(Math.abs(valueAt(s, 'vs', 30))).toBeLessThan(1);
    expect(valueAt(s, 'alt', 30)).toBeCloseTo(3000);
    expect(valueAt(s, 'mach', 30)).toBeCloseTo(V / isa(3000).a, 2);
    expect(s.source.ias).toBe('estimate');
    expect(s.rollSign).toBe(1);
    // A recording that counts roll the other way is found out by its turns.
    const mirrored = flightSeries(track(samples.map((p) => ({ ...p, roll: -p.roll }))), 0)!;
    expect(mirrored.rollSign).toBe(-1);
    expect(valueAt(mirrored, 'g', 30)).toBeCloseTo(valueAt(s, 'g', 30), 3);
  });

  it('prefers what the recording says', () => {
    const samples = Array.from({ length: 20 }, (_, i) => ({ t: i, x: i * 100, y: 1000, z: 0 }));
    const d = track(samples, { IAS: samples.map(() => 123), AOA: samples.map(() => 4), FuelWeight: samples.map(() => 1000), FuelWeight2: samples.map(() => 500) });
    const s = flightSeries(d, 0)!;
    expect(valueAt(s, 'ias', 5)).toBeCloseTo(123);
    expect(s.source.ias).toBe('data');
    expect(valueAt(s, 'aoa', 5)).toBeCloseTo(4);
    expect(valueAt(s, 'fuel', 5)).toBeCloseTo(1500);
    expect(valueAt(s, 'tas', 5)).toBeCloseTo(100);
    // Heading between 350 and 10 is 0, not 180.
    const h = flightSeries(track([{ t: 0, x: 0, y: 0, z: 0 }, { t: 1, x: 1, y: 0, z: 0 }], { HDG: [350, 10] }), 0)!;
    expect(valueAt(h, 'heading', 0.5)).toBeCloseTo(0);
  });

  it('works a series out the same from gathered samples, as the worker does', () => {
    const samples = Array.from({ length: 300 }, (_, i) => ({ t: i * 0.25, x: 200 * Math.sin(i / 40) * 50, y: 2000 + i, z: -i * 30, heading: (i * 3) % 360, pitch: 2, roll: 20 }));
    const d = track(samples, { IAS: samples.map(() => 150), FuelWeight: samples.map(() => 900), FuelWeight2: samples.map(() => 100) });
    const whole = flightSeries(d, 0)!;
    // What the worker gets: a structured clone of the gathered samples.
    const viaWorker = deriveSeries(structuredClone(gatherTrack(d, personRows(d)!, 0, -1)!));
    expect(Object.keys(viaWorker.values).sort()).toEqual(Object.keys(whole.values).sort());
    for (const id of Object.keys(whole.values)) expect(Array.from(viaWorker.values[id])).toEqual(Array.from(whole.values[id]));
    expect(viaWorker.source).toEqual(whole.source);
    expect(viaWorker.rollSign).toBe(whole.rollSign);
  });

  it("works tracks out for the screen within the frame's budget, the rest in later frames", () => {
    // Forty tracks on screen at once (a jump to a new moment), each long.
    const persons = 40;
    const per = 4000;
    const n = persons * per;
    const time = new Float32Array(n);
    const pid = new Uint32Array(n);
    const px = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      time[i] = Math.floor(i / persons) * 0.1;
      pid[i] = i % persons;
      px[i] = time[i] * 100 + pid[i];
    }
    const d = { ...track([{ t: 0, x: 0, y: 0, z: 0 }]), count: n, time, personId: pid, px, py: new Float32Array(n).fill(500), pz: new Float32Array(n), personLabels: Array.from({ length: persons }, (_, p) => `p${p}`) } as unknown as Dataset;
    personRows(d);
    sliceBudget.ms = 5;
    try {
      sliceFrame();
      const start = workMs();
      let shown = 0;
      for (let p = 0; p < persons; p++) if (flightSeriesSoon(d, p)) shown++;
      // A frame's share: a few tracks, not all forty (worked out whole, the frame took a quarter of a second).
      expect(shown).toBeLessThan(persons);
      expect(workMs() - start).toBeLessThan(150);
      for (let frame = 0; frame < 400 && !flightSeriesReady(d, persons - 1); frame++) {
        sliceFrame();
        for (let p = 0; p < persons; p++) flightSeriesSoon(d, p);
      }
      for (let p = 0; p < persons; p++) expect(flightSeriesReady(d, p)).toBe(true);
      expect(valueAt(flightSeriesSoon(d, 3)!, 'gs', 100)).toBeCloseTo(100, 0);
    } finally {
      sliceBudget.ms = Infinity;
    }
  });
});

describe('a track gathered in steps', () => {
  it('steps over the rows it skips too (rows of other matches held the page 134 ms at 100 million rows)', () => {
    const n = 300_000;
    const samples = Array.from({ length: n }, (_, i) => ({ t: i * 0.1, x: i, y: 0, z: 0 }));
    const d = track(samples);
    // Every row of match 0 but the last, which is match 1's.
    d.sessionId = Uint32Array.from({ length: n }, (_, i) => (i === n - 1 ? 1 : 0));
    const idx = personRows(d)!;
    const g = gatherTrackSteps(d, idx, 0, 1);
    let yields = 0;
    let r = g.next();
    for (; !r.done; r = g.next()) yields++;
    expect(r.value?.time.length).toBe(1);
    expect(yields).toBeGreaterThanOrEqual(Math.floor(n / GATHER_STEP) - 1);
  });

  // 43 War Thunder battles: a step of 16,384 of a player's rows spread over 18M took 13-14 ms after a jump in time.
  it('a step reads at most a few thousand rows', () => {
    expect(GATHER_STEP).toBeLessThanOrEqual(4096);
  });
});

describe('health', () => {
  it('in points is a number, as a share a percentage', () => {
    const d = (max: number) => ({ attrs: [{ name: 'health', kind: 'number', data: new Float32Array(1), min: 0, max }] }) as unknown as Parameters<typeof paramKindIn>[0];
    expect(paramKindIn(d(2450), 'health')).toBe('number');
    expect(paramKindIn(d(100), 'health')).toBe('number');
    expect(paramKindIn(d(1), 'health')).toBe('ratio');
    expect(paramKindIn(d(2450), 'throttle')).toBe('ratio');
  });
});
