import { describe, expect, it } from "vitest";
import {
  held,
  heldAt,
  limiterOf,
  midway,
  partOf,
  topPasses,
} from "./capacity-limiter.mjs";

const pass = (gpu) => ({ gpu, cpu: { absorb: [0.2, 0.5, 0.6, 100] } });
/** A mode measured at a load: GPU p99 `gpu` ms, the given passes in the pan. */
const mode = (gpu, over = {}) => ({
  mode: "heat3d",
  p99: 17,
  present: { p99: 17 },
  cpu: { p99: 1 },
  viewportGpu: { p99: gpu },
  drawnMin: 1,
  live: { droppedRows: 0 },
  gpuUtilP50: 99,
  phases: [
    {
      phase: "orbit",
      passes: pass({
        TOTAL: [10, 12, 13, 99],
        bin: [6, 8, 9, 99],
        fold: [2, 3, 3, 99],
      }),
    },
    {
      phase: "pan",
      passes: pass({
        TOTAL: [30, 40, 41, 99],
        bin: [20, 30, 31, 99],
        "fold.wait": [9, 9, 9, 99],
        resolve: [3, 4, 4, 99],
      }),
    },
  ],
  ...over,
});
const load = (rows, modes, over = {}) => ({
  rows,
  modes,
  errors: [],
  memory: {
    peakApp: rows * 54,
    freeBefore: 40 * 2 ** 30,
    minFree: 40 * 2 ** 30 - rows * 38,
  },
  ...over,
});

describe("capacity limiter", () => {
  it("names the dearest pass of the dearest part when the GPU is the limit", () => {
    const r = mode(40);
    expect(topPasses(r).phase).toBe("pan");
    expect(topPasses(r).gpu.map((p) => p.pass)).toEqual(["bin", "resolve"]);
    const l = limiterOf(load(700e6, [r]), r, 30);
    expect(l.kind).toBe("gpu:bin");
    expect(l.text).toContain("bin 20.0/30.0");
  });

  it('says "pass unknown" without the profile, and "none" with the headroom when in time', () => {
    const r = mode(12, { phases: [] });
    expect(limiterOf(load(1e6, [r]), r, 60)).toEqual({
      kind: "none",
      text: "in time: GPU 12.0 ms p99 of 16.7 (72 %); pass unknown",
    });
    expect(
      limiterOf(
        load(1e6, [mode(40, { phases: [] })]),
        mode(40, { phases: [] }),
        60,
      ).text,
    ).toContain("pass unknown");
  });

  it("books the stop at low free memory to RAM, with the bytes a row", () => {
    const l = limiterOf(
      load(700e6, [], { aborted: "free memory under 6 GB" }),
      {
        mode: "bars",
        error: "Target page, context or browser has been closed",
      },
      60,
    );
    expect(l.kind).toBe("ram");
    expect(l.text).toContain("38 B a row");
  });

  it("books a device lost to out of memory to the card, ahead of everything else", () => {
    const res = load(700e6, [], {
      errors: [
        "3DHeat: the native renderer stopped (GPU device lost (Unknown): Out of memory)",
      ],
    });
    expect(limiterOf(res, { mode: "bars", error: "closed" }, 60).kind).toBe(
      "vram",
    );
  });

  it("tells a sampled frame, rows off the card, the CPU, the page and late presents apart", () => {
    const L = (over) => limiterOf(load(1e6, []), mode(5, over), 60).kind;
    expect(L({ drawnMin: 0.5 })).toBe("plan");
    expect(L({ live: { droppedRows: 10 } })).toBe("vram");
    expect(L({ cpu: { p99: 20 } })).toBe("cpu");
    expect(L({ p99: 30 })).toBe("page");
    expect(L({ present: { p99: 30 } })).toBe("present");
    // Waiting for a swap-chain image is the GPU behind, not CPU work (heat3d at 100M, zoom: acquire p99 34.8 ms).
    expect(
      limiterOf(
        load(100e6, []),
        mode(26.7, {
          viewportGpu: { p99: 26.7 },
          phases: [
            {
              phase: "zoom",
              passes: {
                gpu: { TOTAL: [3, 26.7, 30, 9], fold: [2.7, 24.5, 26, 9] },
                cpu: { acquire: [0.02, 34.8, 41, 9], submit: [1, 2.5, 2.8, 9] },
              },
            },
          ],
        }),
        30,
      ).kind,
    ).toBe("none");
    // Both late, the work in time: the pacing, not the page (bars at 300M, 2026-12-13).
    expect(L({ p99: 35.4, present: { p99: 35.8 } })).toBe("present");
  });

  it("books passes slowed by a full card to its memory", () => {
    const r = mode(90, { gpuMemMaxMb: 15_800 });
    expect(
      limiterOf(load(400e6, [r], { gpuTotalMb: 16_303 }), r, 60).kind,
    ).toBe("vram");
    expect(
      limiterOf(
        load(400e6, [r], { gpuTotalMb: 16_303 }),
        mode(90, { gpuMemMaxMb: 12_000 }),
        60,
      ).kind,
    ).toBe("gpu:bin");
  });

  it("holds a mark only where the mode was measured and kept it", () => {
    const res = load(1e6, [
      { mode: "bars", fps60: true, fps30: true },
      { mode: "lines", error: "x" },
    ]);
    expect(held(res, "bars", 60)).toBe(true);
    expect(held(res, "lines", 30)).toBe(false);
    expect(held(res, "heat3d", 30)).toBe(false);
    expect(held(null, "bars", 60)).toBe(false);
  });

  it("bisects between a pass and a miss in whole 10M, none when they are next to each other", () => {
    expect(midway(400e6, 700e6)).toBe(530e6);
    expect(midway(5e6, 10e6)).toBe(7e6);
    expect(midway(400e6, 410e6)).toBe(null);
  });

  it("judges the whole map in view (orbit, pan) apart from close zoom", () => {
    // heat3d at 100M rows (2026-12-13): in time with the map in view, the fold's spikes only in close zoom.
    const r = mode(28.3, {
      p99: 17.5,
      present: { p99: 30.3 },
      phases: [
        {
          phase: "orbit",
          p99: 17.7,
          presentP99: 18.9,
          gpuP99: 14.9,
          passes: pass({ TOTAL: [10, 14.9, 15, 9], bin: [9.7, 11.4, 12, 9] }),
        },
        {
          phase: "pan",
          p99: 17.5,
          presentP99: 18.7,
          gpuP99: 13.1,
          passes: pass({ TOTAL: [9, 13.1, 14, 9], bin: [9, 10, 11, 9] }),
        },
        {
          phase: "zoom",
          p99: 17.5,
          presentP99: 38.8,
          gpuP99: 28.3,
          passes: pass({ TOTAL: [12, 28.3, 30, 9], fold: [2.7, 26, 27, 9] }),
        },
      ],
    });
    const view = partOf(r, "view");
    expect(view.phases.map((p) => p.phase)).toEqual(["orbit", "pan"]);
    expect(view.present.p99).toBe(18.9);
    expect(heldAt(view, 60)).toBe(true);
    // The page's frames in time are not enough: the presents (what is on screen) and the GPU time count.
    expect(
      heldAt(
        { p99: 17.3, present: { p99: 27.0 }, viewportGpu: { p99: 15.8 } },
        60,
      ),
    ).toBe(false);
    expect(
      heldAt(
        { p99: 17.3, present: { p99: 18.0 }, viewportGpu: { p99: 24.0 } },
        60,
      ),
    ).toBe(false);
    expect(
      heldAt(
        { p99: 17.3, present: { p99: 18.0 }, viewportGpu: { p99: 14.9 } },
        60,
      ),
    ).toBe(true);
    const zoom = partOf(r, "zoom");
    expect(heldAt(zoom, 60)).toBe(false);
    expect(limiterOf(load(100e6, [r]), zoom, 60).kind).toBe("gpu:fold");
    // GPU 28.3 of 33.3 ms with presents late: the card, not the pacing.
    expect(limiterOf(load(100e6, [r]), zoom, 30).kind).toBe("gpu:fold");
    expect(
      held(
        { modes: [{ ...r, fps60: true, zoom60: false }] },
        "heat3d",
        60,
        "zoom",
      ),
    ).toBe(false);
  });
});
