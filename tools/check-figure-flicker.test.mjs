import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { alignHeld, dips, gpuShort, poseAgreement, posesAgree } from './check-figure-flicker.mjs';

describe('figure flicker gate', () => {
  it('passes figures that move smoothly', () => {
    const counts = Array.from({ length: 120 }, (_, i) => Math.round(5000 + 800 * Math.sin(i / 9)));
    expect(dips(counts)).toEqual([]);
  });

  it('fails a frame where the figures went and came back', () => {
    const counts = Array.from({ length: 60 }, () => 4000);
    counts[20] = 0;
    counts[41] = 1500;
    expect(dips(counts)).toEqual([20, 41]);
  });

  it('fails figures gone for a few frames, at the first of them', () => {
    const counts = Array.from({ length: 60 }, () => 4000);
    for (let i = 30; i < 33; i++) counts[i] = 0;
    expect(dips(counts)).toContain(30);
  });

  it('does not judge frames around a picture that was not read back, or a view with too few figures', () => {
    expect(dips([4000, -1, 4000, 4000, 4000])).toEqual([]);
    expect(dips([150, 0, 150, 150, 150])).toEqual([]);
  });

  it('fails figures gone for a third of a second after a dataset was sent again (the app, 2026-12-14)', () => {
    const counts = [...Array.from({ length: 60 }, () => 24000), ...Array.from({ length: 20 }, () => 356), ...Array.from({ length: 40 }, () => 10500)];
    expect(dips(counts)).toEqual([60]);
  });

  it('passes a count that steps down and stays (the playhead elsewhere, figures bunched)', () => {
    const counts = [...Array.from({ length: 60 }, () => 24000), ...Array.from({ length: 60 }, (_, i) => 8300 + i * 40)];
    expect(dips(counts)).toEqual([]);
  });

  it('passes figures that leave the view for good', () => {
    const counts = [...Array.from({ length: 30 }, () => 3000), ...Array.from({ length: 30 }, () => 0)];
    expect(dips(counts)).toEqual([]);
  });

  it('fails figures placed by the GPU that draw far fewer pixels than those placed by the CPU (the app, 2026-12-22)', () => {
    // The app's gate: 37 pixels to 30,000 was only "not judged", 676 to 30,000 even "ok".
    expect(gpuShort({ on: { still: 37, orbit: 35 }, off: { still: 29419, orbit: 31031 } })).toEqual(['still', 'orbit']);
    expect(gpuShort({ on: { still: 676 }, off: { still: 30052 } })).toEqual(['still']);
    // Before: 23,000 to 30,000, the same figures.
    expect(gpuShort({ on: { still: 22936, pause: 24000 }, off: { still: 29647, pause: 30000 } })).toEqual([]);
    // A GPU picture not read back while the CPU's was: short too.
    expect(gpuShort({ on: { still: -1 }, off: { still: 30000 } })).toEqual(['still']);
  });

  it('leaves the comparison out where the CPU drew too few to judge or only one side ran', () => {
    expect(gpuShort({ on: { still: 10 }, off: { still: 150 } })).toEqual([]);
    expect(gpuShort({ off: { still: 30000 } })).toEqual([]);
    expect(gpuShort({ on: { still: 37 } })).toEqual([]);
  });

  /** Figures as the gate sees them: a body and two legs, standing (legs `apart` pixels from the middle) or in a split. */
  const W = 400;
  const H = 120;
  const frame = (figures) => {
    const m = new Uint8Array(W * H);
    const box = (x0, y0, w, h) => {
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (x >= 0 && x < W && y >= 0 && y < H) m[y * W + x] = 1;
    };
    // A leg from the hip to the foot, three pixels wide.
    const leg = (x0, y0, x1, y1) => {
      for (let k = 0; k <= 40; k++) box(Math.round(x0 + ((x1 - x0) * k) / 40) - 1, Math.round(y0 + ((y1 - y0) * k) / 40), 3, 1);
    };
    for (const { x, split, apart = 2, lying } of figures) {
      if (lying) box(x - 22, 72, 44, 8);
      else if (split) {
        // The hips down by the legs' spread, the legs out to either side along the ground.
        box(x - 3, 54, 7, 22);
        leg(x, 76, x - 26, 79);
        leg(x, 76, x + 26, 79);
      } else {
        box(x - 3, 40, 7, 22);
        leg(x, 61, x - apart, 80);
        leg(x, 61, x + apart, 80);
      }
    }
    return m;
  };
  const xs = [30, 90, 150, 210, 270, 330];

  it('passes the same figures standing as the CPU has them, their stride at another step', () => {
    const cpu = frame(xs.map((x) => ({ x, apart: 2 })));
    const same = poseAgreement(cpu, cpu, W, H);
    expect(same).toEqual({ figures: 6, median: 1, iou: 1, poor: 0 });
    // The GPU's walk at another point of the stride: the legs a few pixels apart, all else the same.
    const gpu = frame(xs.map((x, i) => ({ x, apart: 2 + (i % 3) * 2 })));
    const r = poseAgreement(gpu, cpu, W, H);
    expect(r.figures).toBe(6);
    expect(r.median).toBeGreaterThan(0.9);
    expect(posesAgree(r)).toBe(true);
  });

  it('fails runners in a split or figures lying where the CPU has them standing (2026-12-22)', () => {
    const cpu = frame(xs.map((x) => ({ x })));
    const split = poseAgreement(frame(xs.map((x, i) => ({ x, split: i % 2 === 0, lying: i % 2 === 1 }))), cpu, W, H);
    expect(split.figures).toBe(6);
    expect(split.median).toBeLessThan(0.9);
    expect(posesAgree(split)).toBe(false);
    // The app's frames of 2026-12-22: the GPU's people running flat out, then as the CPU has them.
    expect(posesAgree({ figures: 53, median: 0.84, iou: 0.53, poor: 6 })).toBe(false);
    expect(posesAgree({ figures: 53, median: 0.96, iou: 0.68, poor: 0 })).toBe(true);
    // People whose model came late, stiff with no ring, which 0.9 and 5 % let through (2026-12-31); the sound runs.
    for (const [median, poor] of [[0.92, 3], [0.91, 2], [0.9, 2], [0.96, 2]]) expect(posesAgree({ figures: 47, median, iou: 0.6, poor })).toBe(false);
    for (const [median, poor] of [[0.96, 0], [0.97, 0], [0.96, 1]]) expect(posesAgree({ figures: 47, median, iou: 0.7, poor })).toBe(true);
    // Two in six lying where the CPU has them stand: a third of the figures, past the share that may.
    const some = poseAgreement(frame(xs.map((x, i) => ({ x, lying: i < 2 }))), cpu, W, H);
    expect(some.median).toBe(1);
    expect(some.poor).toBe(2);
    expect(posesAgree(some)).toBe(false);
  });

  it('counts a figure drawn in one run only as one that disagrees, and leaves out specks', () => {
    const cpu = frame(xs.map((x) => ({ x })));
    const gpu = frame(xs.slice(1).map((x) => ({ x })));
    const r = poseAgreement(gpu, cpu, W, H);
    expect(r.figures).toBe(6);
    expect(r.poor).toBe(1);
    const speck = new Uint8Array(W * H);
    speck[5 * W + 5] = 1;
    expect(poseAgreement(speck, speck, W, H).figures).toBe(0);
  });

  it('compares the two runs when one app window came up narrower: the middle of the wider view (2026-12-23)', () => {
    // The update of 2026-12-23: the GPU's run 1264 px wide, the CPU's 1108, both 864 high, and the poses were left
    // unjudged. At one height the views share their focal length: the narrower is the middle of the wider.
    const cpu = frame(xs.map((x) => ({ x })));
    const pad = 37;
    const wide = new Uint8Array((W + 2 * pad) * H);
    for (let y = 0; y < H; y++) wide.set(cpu.subarray(y * W, (y + 1) * W), y * (W + 2 * pad) + pad);
    const both = alignHeld({ width: W + 2 * pad, height: H, mask: wide }, { width: W, height: H, mask: cpu });
    expect(both.cropped).toBe(true);
    expect(both.width).toBe(W);
    const r = poseAgreement(both.a, both.b, both.width, both.height);
    expect(r).toEqual({ figures: 6, median: 1, iou: 1, poor: 0 });
    // The other way round, and an odd difference (a half pixel off, within the pixel the measure allows).
    const odd = new Uint8Array((W + 2 * pad + 1) * H);
    for (let y = 0; y < H; y++) odd.set(cpu.subarray(y * W, (y + 1) * W), y * (W + 2 * pad + 1) + pad);
    const back = alignHeld({ width: W, height: H, mask: cpu }, { width: W + 2 * pad + 1, height: H, mask: odd });
    expect(posesAgree(poseAgreement(back.a, back.b, back.width, back.height))).toBe(true);
    // Same size: as it was, nothing cut.
    expect(alignHeld({ width: W, height: H, mask: cpu }, { width: W, height: H, mask: cpu })).toEqual({ a: cpu, b: cpu, width: W, height: H, cropped: false });
    // Another height sees the match at another size: not compared.
    expect(alignHeld({ width: W, height: H, mask: cpu }, { width: W, height: H - 8, mask: cpu.subarray(0, W * (H - 8)) })).toBeNull();
    // Split runners in the narrower window still fail.
    const split = frame(xs.map((x) => ({ x, split: true })));
    const bad = alignHeld({ width: W + 2 * pad, height: H, mask: wide }, { width: W, height: H, mask: split });
    expect(posesAgree(poseAgreement(bad.a, bad.b, bad.width, bad.height))).toBe(false);
  });

  it("waits for the last app's DevTools port to close, and says so when the app's page never came up (2026-12-30 unjudged CPU run)", () => {
    const src = readFileSync(new URL('./check-figure-flicker.mjs', import.meta.url), 'utf8');
    const open = src.slice(src.indexOf('async function openApp'), src.indexOf('function show('));
    expect(open.indexOf('/json/version')).toBeGreaterThan(-1);
    expect(open.indexOf('/json/version')).toBeLessThan(open.indexOf('spawn(EXE'));
    expect(open).toMatch(/if \(!page\) \{[\s\S]*launch: true/);
    // A launch is tried again; what the parts judge is not touched.
    expect(src).toMatch(/e\?\.launch \?/);
  });
});
