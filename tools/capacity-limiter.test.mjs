import { describe, expect, it } from "vitest";
import {
  held,
  heldAt,
  lateOf,
  limiterOf,
  seenOf,
  shownOf,
  midway,
  partOf,
  topPasses,
  hangOf,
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

  it("lays each late present on the stage of its packet's way that grew", () => {
    const per = 1000 / 60;
    // Page frames on time, each sent 5 ms after it began, 1 ms on the way, presented 2 ms after it came; frame 3
    // came 18 ms late on the way, frame 6 the viewport presented 12 ms late, frame 9 the page began a frame late.
    const transit = [];
    const presentAt = [];
    const steps = [];
    let began = 1000;
    for (let i = 0; i < 12; i++) {
      began += i === 9 ? 2 * per : per;
      const sent = began + 5;
      const recv = sent + 1 + (i === 3 ? 18 : 0);
      transit.push([i, sent, recv, recv, 0, 1, 1000, began]);
      presentAt.push(recv + 2 + (i === 6 ? 12 : 0));
      steps.push([-1, 0.1, 0.1, 0.1, 1, 0.1, 1, 0, 0]);
    }
    const intervals = presentAt.map((t, i) => (i ? t - presentAt[i - 1] : per));
    const l = lateOf({ intervals, presentAt, transit, steps }, per);
    expect(l.late).toBe(3);
    expect(l.by).toEqual({ transit: 1, viewport: 1, "page clock": 1 });
    expect(l.worst[0].ms).toBeGreaterThan(1.5 * per);
  });

  it("names the viewport's own pictures and presents without a packet", () => {
    const l = lateOf(
      { intervals: [16, 40, 40], presentAt: [100, 140, 180], transit: [], steps: [null, [0, 0, 0, 0, 1, 0, 0, 1, 0], null] },
      1000 / 60,
    );
    expect(l.by).toEqual({ carried: 1, unknown: 1 });
  });

  it("counts what the screen showed: repeats and pictures never shown", () => {
    const per = 1000 / 60;
    // Presents 1..6 each shown a refresh apart, then 7 two refreshes after 6 (a repeat), then 8 and 9 in one
    // refresh (8 never shown), then 10 at the next.
    const s = [
      [1, 100, 100],
      [2, 101, 101],
      [3, 102, 102],
      [4, 103, 103],
      [5, 104, 104],
      [6, 105, 105],
      [7, 107, 107],
      [9, 108, 108],
      [10, 109, 109],
    ];
    const r = shownOf(s, per);
    expect(r.repeats).toBe(1);
    expect(r.dropped).toBe(1);
    expect(r.refreshes).toBe(9);
    expect(r.max).toBeCloseTo(2 * per);
    expect(r.p50).toBeCloseTo(per);
    expect(shownOf([], per)).toBe(null);
  });

  it("judges by what the screen showed where it says (hand-over spread is not a late picture)", () => {
    // 2026-12-14, heat 3D at 120M: presents handed over p99 19.5 ms, page frames 19.3, yet the screen showed a new
    // picture at every refresh but one in 481.
    const shown = { n: 480, p99: 16.7, max: 16.7, refreshes: 481, repeats: 0, dropped: 0 };
    const r = mode(6, { p99: 19.3, present: { p99: 19.5 }, gpuUtilP50: 25, phases: [{ phase: "orbit", p99: 19.3, presentP99: 19.5, gpuP99: 6, shown }] });
    const part = partOf({ ...r, shown }, "view");
    expect(seenOf(part)).toBeCloseTo(16.7);
    expect(heldAt(part, 60)).toBe(true);
    expect(limiterOf(load(120e6, [part]), part, 60).kind).toBe("none");
    // Without the screen's statistics (Vulkan, older results): the hand-over times as before.
    const old = { ...part, shown: null, phases: part.phases.map((p) => ({ ...p, shown: null })) };
    expect(heldAt(old, 60)).toBe(false);
    expect(limiterOf(load(120e6, [old]), old, 60).kind).toBe("present");
    // The screen late (close zoom): pacing named from its own numbers.
    const late = { ...part, shown: { ...shown, p99: 33.3, repeats: 21 } };
    expect(heldAt(late, 60)).toBe(false);
    expect(limiterOf(load(120e6, [late]), late, 60).text).toMatch(/21 of 481 refreshes/);
  });
});


describe("hangOf", () => {
  const gpuLine = (total, extra = "") =>
    `viewport profile gpu ms p50/p99/max: n=180 TOTAL 1.00/${total}/${total} | bin 0.50/0.90/1.00${extra} | tail 0.00/0.01/0.02`;
  const cpuLine = (submit, acquire = 0.05) =>
    `viewport profile cpu ms p50/p99/max: n=180 absorb 0.00/0.01/0.01 | acquire 0.02/0.04/${acquire} | submit 0.30/1.00/${submit} | gpuMs Some(0.7)`;

  it("passes a log whose frames are all short", () => {
    const h = hangOf([gpuLine(12.5), cpuLine(5.8)].join("\n"));
    expect(h.over).toBe(false);
    expect(h.gpu).toBe(12.5);
    expect(h.submit).toBe(5.8);
  });

  it("fails a lost device (the 2026-12-14 ladder: lines at 5M, a 3.7 s submit)", () => {
    const log = [
      gpuLine(9.56),
      cpuLine(4.95, 1014.87),
      "viewport: GPU device lost (Unknown): Device is lost",
      "viewport profile gpu ms p50/p99/max: n=0 ",
      cpuLine(3713.28, 1003.37),
    ].join("\n");
    const h = hangOf(log);
    expect(h.over).toBe(true);
    expect(h.lost).toBe(true);
    expect(h.submit).toBe(3713.28);
    expect(h.acquire).toBe(1014.87);
    expect(h.text).toMatch(/device lost/);
  });

  it("fails one long pass without a lost device (a 4.2 s sums build step at 700M)", () => {
    const h = hangOf(gpuLine(4228.78, " | presum.build 3138.96/4228.52/4228.52"));
    expect(h.over).toBe(true);
    expect(h.lost).toBe(false);
    expect(h.pass).toEqual({ pass: "presum.build", ms: 4228.52 });
    expect(h.text).toMatch(/presum\.build 4228\.5 ms/);
  });

  it("takes its limit from the caller", () => {
    expect(hangOf(gpuLine(120)).over).toBe(false);
    expect(hangOf(gpuLine(120), 100).over).toBe(true);
  });
});
