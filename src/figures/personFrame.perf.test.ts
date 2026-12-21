/**
 * The page's work a frame for animated people (`personRig.ts`): thousands of soldiers walking, running, crouching,
 * firing and reloading, their figures' instances written by `FigureReplay.build` with the gait and pose words, as
 * the viewer runs it a frame. Run by hand (`PERSON_FRAME_PERF=1`, `PERSON_FRAME_UNITS` people, 3000 by default);
 * prints the milliseconds a frame and fails above `PERSON_FRAME_P99_MS` (6 ms by default: a tenth of a 60 fps frame
 * would be 1.7 ms, the rest of the frame's work is the GPU's).
 */
import { describe, expect, it } from 'vitest';
import { DatasetBuilder } from '../data/builder';
import { CUBE_STRIDE, TrackCursor } from '../data/tracks';
import { FigureReplay, type FigureReplayOptions } from './replay';
import { endsSoon } from '../data/despawn';
import { sliceFrame, sliceFrameEnd } from '../data/slices';
import { actionsSoon } from './personActions';
import { deathsSoon } from '../data/deaths';
import { CATALOG } from './catalog';

const RUN = !!process.env.PERSON_FRAME_PERF;
const UNITS = Number(process.env.PERSON_FRAME_UNITS ?? 3000);
const P99 = Number(process.env.PERSON_FRAME_P99_MS ?? 6);

function load(units: number, seconds: number, hz: number) {
  const n = units * seconds * hz;
  const px = new Float32Array(n);
  const py = new Float32Array(n);
  const pz = new Float32Array(n);
  const time = new Float64Array(n);
  const pid = new Uint32Array(n);
  const team = new Uint32Array(n);
  const ev = new Uint32Array(n);
  const stance = new Uint32Array(n);
  let r = 0;
  for (let k = 0; k < seconds * hz; k++) {
    const t = k / hz;
    for (let u = 0; u < units; u++) {
      // Walking (1.4 m/s) or running (4.5 m/s) round circles, a crouch now and then, shots and reloads.
      const v = u % 3 === 0 ? 4.5 : 1.4;
      const R = 20 + (u % 50);
      const a = (u * 2.399) % (2 * Math.PI);
      const w = v / R;
      px[r] = (u % 60) * 50 + Math.cos(a + t * w) * R;
      pz[r] = Math.floor(u / 60) * 50 + Math.sin(a + t * w) * R;
      py[r] = 0;
      time[r] = t;
      pid[r] = u;
      team[r] = u % 2;
      ev[r] = (k + u) % 40 === 0 ? 1 : (k + u) % 211 === 0 ? 2 : 0;
      stance[r] = Math.floor((t + u) / 6) % 4 === 3 ? 1 : 0;
      r++;
    }
  }
  const b = new DatasetBuilder(n);
  b.append({
    rows: n,
    px,
    py,
    pz,
    time,
    timeIsAbsolute: false,
    yaw: null,
    pitch: null,
    personIds: pid,
    personLabels: Array.from({ length: units }, (_, i) => `player ${i}`),
    teamIds: team,
    teamLabels: ['T', 'CT'],
    sessionIds: null,
    sessionLabels: [],
    attrs: [
      { name: 'event', kind: 'category', data: ev, min: 0, max: 2, categories: ['', 'fire', 'reload'] },
      { name: 'stance', kind: 'category', data: stance, min: 0, max: 1, categories: ['standing', 'crouching'] },
    ],
    rejected: 0,
  } as unknown as Parameters<DatasetBuilder['append']>[0]);
  return b.finish('people frame');
}

function frames(d: ReturnType<typeof load>): { ms: number[]; people: number } {
    const cursor = new TrackCursor(d);
    const fr = new FigureReplay();
    // The actions and deaths are worked out a slice a frame, as in the viewer: frames until they are there.
    for (let k = 0; k < 20000 && (!actionsSoon(d) || !deathsSoon(d)); k++) {
      sliceFrame();
      sliceFrameEnd();
    }
    const ms: number[] = [];
    let people = 0;
    for (let f = 0; f < 400; f++) {
      const t = 5 + f / 60;
      sliceFrame();
      cursor.setSession(-1);
      cursor.update(t);
      const live = cursor.buildCubes(t, true, 3, () => true, endsSoon(d));
      const opts: FigureReplayOptions = {
        scale: 1,
        unknown: 'soldier',
        minPixels: 0,
        finePx: Infinity,
        fullPx: 40,
        pixelSize: () => 0.01,
        time: t,
        farMode: 0,
        symbolThreshold: 2,
        symbolPx: 14,
        origin: [0, 0, 0],
        session: -1,
      };
      const t0 = performance.now();
      fr.build(d, live.data!, live.count, cursor.cubeRows, opts);
      ms.push(performance.now() - t0);
      people = fr.batches.list.filter((b) => b.mesh.person).reduce((s, b) => s + b.count, 0);
      sliceFrameEnd();
      void CUBE_STRIDE;
    }
    return { ms: ms.slice(100), people };
}

describe.runIf(RUN)('people a frame on the page', () => {
  it(`${UNITS} people walking, running, crouching and firing`, () => {
    const d = load(UNITS, 30, 10);
    const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)];
    const line = (what: string, s: number[]) => `${what}: build p50 ${q(s, 0.5).toFixed(2)} p99 ${q(s, 0.99).toFixed(2)} max ${Math.max(...s).toFixed(2)} ms`;
    const on = frames(d);
    // The same soldiers without their rig: the figures as drawn before people moved.
    const build = CATALOG.soldier.build;
    CATALOG.soldier.build = () => {
      const t = build();
      delete t.rig;
      return t;
    };
    const off = frames(d);
    CATALOG.soldier.build = build;
    process.stdout.write(`\n${line(`people animated ${on.people}`, on.ms)}\n${line('the same unrigged', off.ms)}\n`);
    expect(on.people).toBeGreaterThan(UNITS * 0.9);
    expect(off.people).toBe(0);
    expect(q(on.ms, 0.99)).toBeLessThan(P99);
    // What the animation adds a frame, at the median.
    expect(q(on.ms, 0.5) - q(off.ms, 0.5)).toBeLessThan(Number(process.env.PERSON_FRAME_EXTRA_MS ?? 2.5));
  });
});
