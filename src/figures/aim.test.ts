import { describe, expect, it } from 'vitest';
import { workMs } from '../../tools/work-ms.mjs';
import type { AttributeColumn, Dataset } from '../state/types';
import type { Template } from './kit';
import { aimOf, lerpAngle, PERSON_STEP } from './aim';
import { sliceBudget, sliceFrame, sliceFrameEnd } from '../data/slices';
import { articulate, expand, gearUpPitch, InstanceBatches, meshOf, MESH_STRIDE, NO_PITCH } from './instances';
import { VertexBuffer } from '../race/geometry';
import { figureGlslVs, figureWgsl } from '../render/figureShaders';
import { shaderFunctions } from '../render/shaderRun';
import { packAim, unpackAim } from '../render/gpuTracks/store';

/** A turret on a hull: a yaw joint at the ring, a gun on it raised about its trunnion. One vertex each at the hull, the turret and the muzzle. */
function turretTemplate(): Template {
  const v = (x: number, y: number, z: number) => [x, y, z, 0.5, 0.5, 0.5, 1];
  const fixed = Float32Array.from([...v(-2, 0.5, 0), ...v(1, 1.2, 0.5), ...v(3, 1.5, 0)]);
  const fixedN = Float32Array.from([0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0]);
  return {
    team: new Float32Array(0),
    fixed,
    fixedN,
    teamN: new Float32Array(0),
    min: [-2, 0, -1],
    max: [3, 2, 1],
    anchor: 'ground',
    triangles: 1,
    joints: [
      { kind: 'yaw', pivot: [0, 1, 0], parent: -1, rest: 0 },
      { kind: 'pitch', pivot: [0.5, 1.5, 0], parent: 0, rest: 0, pitch: 0.1 },
    ],
    fixedJ: Uint8Array.from([0, 1, 2]),
    teamJ: new Uint8Array(0),
  } as Template;
}

describe('turrets that turn and guns that rise', () => {
  it('moves a muzzle about the trunnion, then round with the turret', () => {
    const m = meshOf(turretTemplate()).data;
    const out = [0, 0, 0];
    const muzzle = 2 * MESH_STRIDE;
    // As built: nothing moves (the elevation it was built at is 0.1).
    articulate(m, muzzle, 3, 1.5, 0, 0, NO_PITCH, true, out);
    expect(out).toEqual([3, 1.5, 0]);
    articulate(m, muzzle, 3, 1.5, 0, 0, 0.1, true, out);
    expect(out[0]).toBeCloseTo(3);
    expect(out[1]).toBeCloseTo(1.5);
    // Turned 90 degrees right: the muzzle 3 m to the right of the ring.
    articulate(m, muzzle, 3, 1.5, 0, Math.PI / 2, 0.1, true, out);
    expect(out[0]).toBeCloseTo(0);
    expect(out[2]).toBeCloseTo(3);
    // Raised 30 degrees past as built, then turned right.
    const a = Math.PI / 6;
    articulate(m, muzzle, 3, 1.5, 0, Math.PI / 2, 0.1 + a, true, out);
    expect(out[1]).toBeCloseTo(1.5 + 2.5 * Math.sin(a));
    expect(out[2]).toBeCloseTo(0.5 + 2.5 * Math.cos(a));
    expect(out[0]).toBeCloseTo(0);
    // The turret's own vertex turns, not rises; the hull's stays.
    articulate(m, MESH_STRIDE, 1, 1.2, 0.5, Math.PI, 0.6, true, out);
    expect(out).toEqual([expect.closeTo(-1), expect.closeTo(1.2), expect.closeTo(-0.5)]);
    articulate(m, 0, -2, 0.5, 0, Math.PI, 0.6, true, out);
    expect(out).toEqual([-2, 0.5, 0]);
  });

  it('draws the same on the CPU as the instance says', () => {
    const mesh = meshOf(turretTemplate());
    const b = new InstanceBatches();
    b.add(mesh, { o: [10, 0, 0], f: [1, 0, 0], u: [0, 1, 0], r: [0, 0, 1] }, 1, [1, 0, 0], 1, Math.PI / 2, 0.1);
    const out = new VertexBuffer();
    expand(b.list[0], out);
    // The muzzle (third vertex) 3 m right of the ring, which sits at x 10.
    expect(out.data[14]).toBeCloseTo(10);
    expect(out.data[16]).toBeCloseTo(3);
  });

  for (const lang of ['glsl', 'wgsl'] as const) {
    it(`${lang}: moves turrets, guns, gear and propellers as the CPU does`, () => {
      const m = meshOf(turretTemplate()).data;
      const src = lang === 'glsl' ? figureGlslVs() : figureWgsl();
      const out = [0, 0, 0];
      let worst = 0;
      const kinds = new Set<number>();
      const one = (mesh: Float32Array, o: number) => {
        const art = [12, 16, 20].map((s) => Array.from(mesh.subarray(o + s, o + s + 4)));
        kinds.add(art[0][0]);
        const call = shaderFunctions(src, lang, { aArt0: art[0], aArt1: art[1], aArt2: art[2], uSpinTime: 1.3, 'u.camera': [0, 0, 0, 1.3] });
        const both = [Array.from(mesh.subarray(o, o + 3)), Array.from(mesh.subarray(o + 7, o + 10))];
        for (const [yaw, pitch] of [[0, 0], [1.1, 0.3], [-2, -0.1], [0.4, NO_PITCH], [0.7, gearUpPitch(0.2)], [0.7, gearUpPitch(NO_PITCH)]]) {
          const g = call('articulate', both, yaw, pitch, 0, ...(lang === 'glsl' ? [] : art));
          both.forEach((p, col) => {
            articulate(mesh, o, p[0], p[1], p[2], yaw, pitch, col === 0, out, 1.3);
            worst = Math.max(worst, ...out.map((x, i) => Math.abs(x - g[3 * col + i])));
          });
        }
      };
      for (let o = 0; o < m.length; o += MESH_STRIDE) one(m, o);
      // Landing gear on the same corner.
      const n = m.slice(0, MESH_STRIDE);
      n.set([5, 0.5, 1, -0.2], 12);
      one(n, 0);
      expect(kinds.size).toBeGreaterThan(3);
      // A propeller, which only the card spins: a quarter turn about a shaft along z.
      const call = shaderFunctions(src, lang, { aArt0: [4, 0.5, 1, -0.2], aArt1: [0, 0, 1, Math.PI / 2], aArt2: [0, 0, 0, 0], uSpinTime: 1, 'u.camera': [0, 0, 0, 1] });
      const art = [[4, 0.5, 1, -0.2], [0, 0, 1, Math.PI / 2], [0, 0, 0, 0]];
      const g = call('articulate', [[1.5, 1, 0.3], [1, 0, 0]], 0, -3, 0, ...(lang === 'glsl' ? [] : art));
      [0.5, 2, 0.3, 0, 1, 0].forEach((x, i) => expect(g[i]).toBeCloseTo(x, 4));
      expect(worst).toBeLessThan(1e-4);
    });
  }

  it('has shaders that move the parts', () => {
    // Place and normal in one call: a second one makes the shader compiler take twice as long (pipeline_times.rs).
    for (const src of [figureGlslVs(), figureGlslVs(true), figureGlslVs(true, true), figureWgsl(), figureWgsl(true), figureWgsl(true, true, true)]) {
      for (const fn of ['articulate', 'personPose', 'clipPose', 'personLegs', 'personHoldArm']) expect(src.split(`${fn}(`).length - 1, fn).toBe(2);
    }
    // Both atlas variants have the same vertex shader.
    const vs = (surface: boolean) => /@vertex[\s\S]*?@fragment/.exec(figureWgsl(true, surface))![0];
    expect(vs(true)).toBe(vs(false));
    expect(figureGlslVs()).toContain('layout(location = 10) in vec4 aArt2');
    expect(figureWgsl()).toContain('@location(10) art2');
  });

  it('interpolates angles the short way round', () => {
    expect(lerpAngle(3, -3, 0.5)).toBeCloseTo(Math.PI, 2);
    expect(lerpAngle(0.1, 0.3, 0.5)).toBeCloseTo(0.2);
    expect(lerpAngle(NaN, 1, 0.5)).toBe(1);
  });

  it('packs an aim into a key and back', () => {
    const [y, p] = unpackAim(packAim(-2.5, 0.3));
    expect(y).toBeCloseTo(-2.5, 3);
    expect(p).toBeCloseTo(0.3, 3);
    const [y2, p2] = unpackAim(packAim(NaN, NaN));
    expect(Number.isNaN(y2) && Number.isNaN(p2)).toBe(true);
  });
});

function tanks(cols: Record<string, number[]>, times: number[]): Dataset {
  const n = times.length;
  const attrs: AttributeColumn[] = Object.entries(cols).map(([name, v]) => ({ name, kind: 'number', data: Float32Array.from(v), min: 0, max: 1 }) as AttributeColumn);
  return {
    count: n,
    time: Float32Array.from(times),
    personId: new Uint32Array(n),
    personLabels: ['T'],
    timeSorted: true,
    attrs,
  } as unknown as Dataset;
}

describe('aim from the data', () => {
  it('reads War Thunder degrees and interpolates between rows', () => {
    const d = tanks({ turretYaw: [170, -170, NaN], gunPitch: [0, 10, NaN] }, [0, 1, 2]);
    const aim = aimOf(d)!;
    const now = { yaw: 0, pitch: 0 };
    aim.at(0, 0.5, now);
    expect(Math.abs(now.yaw)).toBeCloseTo(Math.PI, 3);
    expect(now.pitch).toBeCloseTo((5 * Math.PI) / 180);
    // A row without an aim keeps the last.
    aim.at(2, 2, now);
    expect(now.yaw).toBeCloseTo((-170 * Math.PI) / 180);
  });

  it('reads World of Tanks radians and gun steps', () => {
    const d = tanks({ turretYaw: [0.5, 0.5], gunStep: [0, 63] }, [0, 1]);
    const now = { yaw: 0, pitch: 0 };
    aimOf(d)!.at(0, 0, now);
    expect(now.yaw).toBeCloseTo(0.5);
    expect(now.pitch).toBeCloseTo((20 * Math.PI) / 180);
    aimOf(d)!.at(1, 1, now);
    expect(now.pitch).toBeCloseTo((-8 * Math.PI) / 180);
  });

  it('has none where the data has no turret', () => {
    expect(aimOf(tanks({ speed: [1] }, [0]))).toBeNull();
  });

  it('keeps the turret and the view apart, the turret from the view only where a vehicle has no turret rows', () => {
    // Two tanks heading east (90 degrees); the first has its turret, the second only where its player looks.
    const d = {
      ...tanks({ turretYaw: [10, NaN], gunPitch: [2, NaN], aimHeading: [150, 120], aimPitch: [5, 4] }, [0, 0]),
      personId: Uint32Array.of(0, 1),
      personLabels: ['A', 'B'],
      yaw: Float32Array.of(Math.PI / 2, Math.PI / 2),
      pitch: new Float32Array(2),
    } as Dataset;
    const aim = aimOf(d)!;
    const now = { yaw: 0, pitch: 0 };
    const deg = (v: number) => (v * Math.PI) / 180;
    // The first's turret by its own column, not by where its player looks (60 degrees right of the hull).
    aim.at(0, 0, now);
    expect(now.yaw).toBeCloseTo(deg(10));
    expect(now.pitch).toBeCloseTo(deg(2));
    aim.view!.at(0, 0, now);
    expect(now.yaw).toBeCloseTo(deg(60));
    // The second's turret from its view, marked so.
    aim.at(1, 0, now);
    expect(now.yaw).toBeCloseTo(deg(30));
    expect(now.pitch).toBeCloseTo(deg(4));
    expect(Array.from(aim.derived!)).toEqual([0, 1]);
    // `viewYaw` before the older `aimHeading`.
    const v = aimOf({ ...d, attrs: [...d.attrs, { name: 'viewYaw', kind: 'number', data: Float32Array.of(100, 100), min: 0, max: 1 } as AttributeColumn] } as Dataset)!;
    v.view!.at(1, 0, now);
    expect(now.yaw).toBeCloseTo(deg(10));
  });

  it('takes the turret from the view where the turret column goes its own way (read a bit off)', () => {
    // 400 rows of one tank heading north: its player aims at 30 degrees right, its turret column all over the place.
    const n = 400;
    const turret = Array.from({ length: n }, (_, i) => ((i * 137) % 360) - 180);
    const d = {
      ...tanks({ turretYaw: turret, gunPitch: turret.map(() => 0), viewYaw: turret.map(() => 30), viewPitch: turret.map(() => 2) }, Array.from({ length: n }, (_, i) => i)),
      yaw: new Float32Array(n),
      pitch: new Float32Array(n),
    } as Dataset;
    const aim = aimOf(d)!;
    expect(aim.turretDropped).toBe(true);
    const now = { yaw: 0, pitch: 0 };
    aim.at(10, 10, now);
    expect(now.yaw).toBeCloseTo((30 * Math.PI) / 180);
    expect(Array.from(aim.derived!)).toEqual([1]);
    // A turret that only lags its view (here 5 degrees) is kept.
    const lag = { ...d, attrs: d.attrs.map((a) => (a.name === 'turretYaw' ? { ...a, data: new Float32Array(n).fill(25) } : a)) } as Dataset;
    expect(aimOf(lag)!.turretDropped).toBe(false);
  });

  it("works out a person's aim when it is first asked for, from that person's rows only", () => {
    // 50 tanks of 400 rows each, interleaved as a recording stores them: the Match tab draws a few of them.
    const persons = 50;
    const n = persons * 400;
    const yawDeg = Array.from({ length: n }, (_, r) => (r % persons) + Math.floor(r / persons) / 1000);
    const d = {
      ...tanks({ turretYaw: yawDeg, gunPitch: yawDeg.map(() => 1) }, Array.from({ length: n }, (_, r) => Math.floor(r / persons))),
      personId: Uint32Array.from({ length: n }, (_, r) => r % persons),
      personLabels: Array.from({ length: persons }, (_, p) => `P${p}`),
    } as Dataset;
    const aim = aimOf(d)!;
    expect(aim.personsBuilt).toBe(0);
    expect(aim.bytes).toBe(0);
    const now = { yaw: 0, pitch: 0 };
    // Person 7's row 207 (its fifth): its own yaw, nobody else's worked out.
    aim.at(207, 4, now);
    expect(now.yaw).toBeCloseTo(((7 + 4 / 1000) * Math.PI) / 180);
    expect(aim.personsBuilt).toBe(1);
    expect(aim.bytes).toBe(400 * 12);
    aim.at(7 + 50 * 399, 399, now);
    expect(aim.personsBuilt).toBe(1);
    expect(aim.derivedFor(7)).toBe(false);
  });

  it('works many persons out in steps, not in the one call that asks (the hit marks)', () => {
    const persons = 4;
    const n = persons * 40_000;
    const d = {
      ...tanks({ turretYaw: Array.from({ length: n }, () => 10) }, Array.from({ length: n }, (_, r) => Math.floor(r / persons))),
      personId: Uint32Array.from({ length: n }, (_, r) => r % persons),
      personLabels: ['A', 'B', 'C', 'D'],
    } as Dataset;
    const aim = aimOf(d)!;
    const g = aim.personsSteps([0, 1, 2, 3]);
    let steps = 0;
    while (!g.next().done) steps++;
    expect(steps).toBeGreaterThanOrEqual(3);
    expect(aim.personsBuilt).toBe(4);
  });

  it('a drawing that asks for many persons at once gets them over frames, each frame within its share (a jump in time)', () => {
    const persons = 40;
    const n = persons * 20_000;
    const d = () =>
      ({
        ...tanks({ turretYaw: Array.from({ length: n }, (_, r) => r % 360) }, Array.from({ length: n }, (_, r) => Math.floor(r / persons))),
        personId: Uint32Array.from({ length: n }, (_, r) => r % persons),
        personLabels: Array.from({ length: persons }, (_, p) => `P${p}`),
      }) as Dataset;
    const whole = aimOf(d())!;
    const stepped = aimOf(d())!;
    const a = { yaw: 0, pitch: 0 };
    const b = { yaw: 0, pitch: 0 };
    try {
      sliceBudget.ms = 4;
      let frames = 0;
      let longest = 0;
      for (; stepped.personsBuilt < persons && frames < 1000; frames++) {
        const t0 = workMs();
        sliceFrame();
        // Every person's figure asks in the same frame.
        for (let p = 0; p < persons; p++) stepped.at(p + persons * 100, 100, a);
        sliceFrameEnd();
        longest = Math.max(longest, workMs() - t0);
      }
      expect(frames).toBeGreaterThan(2);
      expect(stepped.personsBuilt).toBe(persons);
      // A frame: the share and one step past it at most, not 40 persons' rows (800k).
      expect(longest).toBeLessThan(40);
    } finally {
      sliceBudget.ms = Infinity;
    }
    for (let p = 0; p < persons; p++) {
      stepped.at(p + persons * 100, 100, a);
      whole.at(p + persons * 100, 100, b);
      expect(a.yaw).toBe(b.yaw);
    }
    expect(stepped.bytes).toBe(whole.bytes);
  });

  it("splits one person's aim over steps of PERSON_STEP rows, the same aim as asked whole (a jump in time)", () => {
    const n = 6 * PERSON_STEP;
    const d = () =>
      ({
        ...tanks({ turretYaw: Array.from({ length: n }, (_, r) => r % 360) }, Array.from({ length: n }, (_, r) => r)),
        personId: new Uint32Array(n),
        personLabels: ['A'],
      }) as Dataset;
    const stepped = aimOf(d())!;
    const g = stepped.personsSteps([0]);
    let steps = 0;
    while (!g.next().done) steps++;
    expect(steps).toBeGreaterThanOrEqual(5);
    const whole = aimOf(d())!;
    const a = { yaw: 0, pitch: 0 };
    const b = { yaw: 0, pitch: 0 };
    for (const r of [0, 1, 4097, n - 1]) {
      stepped.at(r, r, a);
      whole.at(r, r, b);
      expect(a.yaw).toBe(b.yaw);
    }
    expect(stepped.bytes).toBe(whole.bytes);
    expect(PERSON_STEP).toBeLessThanOrEqual(1 << 13);
  });

  it('turns no turret by where an aircraft player looks', () => {
    const d = {
      ...tanks({ viewYaw: [40, 40], viewPitch: [0, 0] }, [0, 0]),
      personId: Uint32Array.of(0, 1),
      personLabels: ['tank', 'drone'],
      yaw: new Float32Array(2),
      pitch: new Float32Array(2),
    } as Dataset;
    d.attrs.push({ name: 'kind', kind: 'category', data: Uint32Array.of(0, 1), categories: ['tank', 'aircraft'] } as unknown as AttributeColumn);
    const aim = aimOf(d)!;
    expect(Array.from(aim.derived!)).toEqual([1, 0]);
    const now = { yaw: 0, pitch: 0 };
    aim.at(1, 0, now);
    expect(Number.isNaN(now.yaw)).toBe(true);
    // Its view stays: the view cone turns with it.
    aim.view!.at(1, 0, now);
    expect(now.yaw).toBeCloseTo((40 * Math.PI) / 180);
  });
});

describe('a turret turns exactly as the replay recorded it', () => {
  const deg = (r: number) => (r * 180) / Math.PI;
  const yawAt = (d: Dataset, row: number, t: number) => {
    const now = { yaw: NaN, pitch: NaN };
    aimOf(d)!.at(row, t, now);
    return deg(now.yaw);
  };

  it('holds a held angle, follows a slow traverse, and never runs on past the last sample', () => {
    const held = tanks({ turretYaw: [40, 40, 40, 40] }, [0, 1, 2, 3]);
    for (const [r, t] of [[0, 0.5], [1, 1.7], [3, 3], [3, 60]]) expect(yawAt(held, r, t)).toBeCloseTo(40, 3);
    const slow = tanks({ turretYaw: [0, 5, 10, 15] }, [0, 1, 2, 3]);
    expect(yawAt(slow, 1, 1.5)).toBeCloseTo(7.5, 3);
    expect(yawAt(slow, 2, 2.2)).toBeCloseTo(11, 3);
    // Past the last sample: where it was last, not on at the rate before.
    expect(yawAt(slow, 3, 10)).toBeCloseTo(15, 3);
  });

  it('crosses the wrap at 180 degrees the short way: 179 to -179 is 2 degrees', () => {
    const d = tanks({ turretYaw: [179, -179] }, [0, 1]);
    const mid = yawAt(d, 0, 0.5);
    // Half way is the back (±180), never through 0.
    expect(Math.abs(Math.abs(mid) - 180)).toBeLessThan(0.01);
    const quarter = yawAt(d, 0, 0.25);
    expect(quarter).toBeCloseTo(179.5, 2);
  });

  it('holds the last living pose once the unit is dead, whatever the wreck rows say', () => {
    // A wreck whose rows go on turning (as War Thunder sends them): frozen at the pose it died with.
    const d = tanks({ turretYaw: [10, 20, 30, 120, -150, 60], gunPitch: [1, 2, 3, 9, -9, 4], alive: [1, 1, 1, 0, 0, 0] }, [0, 1, 2, 3, 4, 5]);
    for (const [r, t] of [[3, 3], [4, 4.5], [5, 5], [5, 30]]) {
      expect(yawAt(d, r, t)).toBeCloseTo(30, 3);
      const now = { yaw: NaN, pitch: NaN };
      aimOf(d)!.at(r, t, now);
      expect(deg(now.pitch)).toBeCloseTo(3, 3);
    }
    // Alive it still follows its rows.
    expect(yawAt(d, 1, 1.5)).toBeCloseTo(25, 3);
  });

  it('holds it from a death event where the data has no alive column', () => {
    const d = tanks({ turretYaw: [10, 20, 90, 170] }, [0, 1, 2, 3]);
    const ev = { name: 'event', kind: 'category', data: Uint32Array.of(0, 0, 1, 0), categories: ['position', 'dead'] } as unknown as AttributeColumn;
    const withDeath = { ...d, attrs: [...d.attrs, ev] } as Dataset;
    expect(yawAt(withDeath, 3, 3)).toBeCloseTo(20, 3);
  });
});
