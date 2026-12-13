/**
 * The page's own work a frame for the figure overlay's figures on the CPU path (no GPU tracks), measured
 * in node on a synthetic load: the live positions, the motion model, the figures' instances and the kept
 * trails, as `Engine.frame` runs them. Run by hand (`FIGURE_FRAME_PERF=1`); prints the milliseconds a
 * frame by part. With `--cpu-prof` on the worker it shows where the time goes.
 */
import { describe, expect, it } from 'vitest';
import { DatasetBuilder } from '../data/builder';
import { CUBE_STRIDE, TrackCursor } from '../data/tracks';
import { MotionRefiner } from '../figures/motion';
import { FigureReplay, type FigureReplayOptions } from '../figures/replay';
import { endsSoon } from '../data/despawn';
import { sliceFrame, sliceFrameEnd } from '../data/slices';
import { MotionModel } from '../figures/motion';

const RUN = !!process.env.FIGURE_FRAME_PERF;
const UNITS = Number(process.env.FIGURE_FRAME_UNITS ?? 1000);

function load(units: number, seconds: number, hz: number) {
  const n = units * seconds * hz;
  const px = new Float32Array(n);
  const py = new Float32Array(n);
  const pz = new Float32Array(n);
  const time = new Float64Array(n);
  const pid = new Uint32Array(n);
  const team = new Uint32Array(n);
  let r = 0;
  // In time order: each sample time, every unit.
  for (let k = 0; k < seconds * hz; k++) {
    const t = k / hz;
    for (let u = 0; u < units; u++) {
      const a = (u * 2.399) % (2 * Math.PI);
      px[r] = 2500 + Math.cos(a + t * 0.05) * (500 + (u % 40) * 50);
      pz[r] = 2500 + Math.sin(a + t * 0.05) * (500 + (u % 40) * 50);
      py[r] = (u % 3) * 128;
      time[r] = t;
      pid[r] = u;
      team[r] = u % 2;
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
    attrs: [],
    rejected: 0,
  });
  return b.finish('figure frame');
}

describe.runIf(RUN)('figure frame on the page', () => {
  it(`${UNITS} figures`, () => {
    const d = load(UNITS, 60, 16);
    const cursor = new TrackCursor(d);
    const motion = new MotionRefiner();
    const fr = new FigureReplay();
    const parts: Record<string, number[]> = { cubes: [], motion: [], figures: [] };
    const counts = { live: 0, refined: 0 };
    // The motion model, made a slice a frame as in the viewer: frames until it is there.
    for (let k = 0; k < 20000 && !MotionModel.of(d); k++) {
      sliceFrame();
      sliceFrameEnd();
    }
    process.stdout.write(`\nmotion model ready: ${!!MotionModel.of(d)}`);
    for (let f = 0; f < 400; f++) {
      const t = 5 + f / 60;
      sliceFrame();
      let t0 = performance.now();
      cursor.setSession(-1);
      cursor.update(t);
      const live = cursor.buildCubes(t, true, 3, () => true, endsSoon(d));
      let t1 = performance.now();
      parts.cubes.push(t1 - t0);
      t0 = t1;
      const m = motion.refine(d, live.data, CUBE_STRIDE, live.count, cursor.cubeRows, t, -1);
      const count = m ? motion.count : live.count;
      counts.live = live.count;
      counts.refined = count;
      t1 = performance.now();
      parts.motion.push(t1 - t0);
      t0 = t1;
      const eye = [2500, 3000, -1000];
      const opts: FigureReplayOptions = {
        scale: 40,
        unknown: 'soldier',
        minPixels: 4,
        finePx: Infinity,
        fullPx: 40,
        pixelSize: (x, y, z) => Math.hypot(x - eye[0], y - eye[1], z - eye[2]) / 1200,
        poses: m ? motion.poses : undefined,
        posed: m ? motion.posed : undefined,
        time: t,
        farMode: 0,
        symbolThreshold: 2,
        symbolPx: 14,
        exact: m ? motion.exact : undefined,
        origin: [0, 0, 0],
        session: -1,
      };
      fr.build(d, live.data!, count, cursor.cubeRows, opts);
      t1 = performance.now();
      parts.figures.push(t1 - t0);
      sliceFrameEnd();
    }
    const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)];
    for (const [k, a] of Object.entries(parts)) process.stdout.write(`\n` + `${k.padEnd(8)} p50 ${q(a.slice(100), 0.5).toFixed(2)} p99 ${q(a.slice(100), 0.99).toFixed(2)} ms`);
    process.stdout.write(`\nmotion model ${!!motion.count} poses ${motion.poses?.length}\nlive ${counts.live} refined ${counts.refined} batches ${fr.batches.list.length} instances ${fr.batches.list.reduce((s, b) => s + b.count, 0)} rest ${fr.restCount}\n`);
    expect(parts.figures.length).toBe(400);
  });
});
