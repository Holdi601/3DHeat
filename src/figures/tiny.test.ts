import { beforeAll, describe, expect, it } from "vitest";
import { CATALOG } from "./catalog";
import { pixelDistance, rasterise, REPLAY_VIEWS } from "./raster";
import { TINY_MAX_SHARE, tinyBuild, tinyReady } from "./tiny";
import type { Template } from "./kit";

beforeAll(() => tinyReady);

/** The corners' joint numbers of a build, each with how many triangles move with it. */
function jointTris(t: Template): Map<number, number> {
  const m = new Map<number, number>();
  for (const [d, j] of [
    [t.team, t.teamJ],
    [t.fixed, t.fixedJ],
  ] as const)
    for (let v = 0; v < d.length / 7; v += 3)
      m.set(j ? j[v] : 0, (m.get(j ? j[v] : 0) ?? 0) + 1);
  return m;
}

describe("tiny builds", () => {
  it("cuts a figure to about the aim, keeping its bounds, its moving parts and each corner whole", () => {
    const t = CATALOG.mbt.build();
    const tiny = tinyBuild(t, 300)!;
    expect(tiny).not.toBeNull();
    expect(tiny.triangles).toBeLessThanOrEqual(450);
    expect(tiny.triangles).toBeGreaterThan(100);
    expect(tiny.min).toEqual(t.min);
    expect(tiny.max).toEqual(t.max);
    expect(tiny.anchor).toBe(t.anchor);
    // Whole triangles, each part with its normals and joints a corner each.
    expect(tiny.team.length % 21).toBe(0);
    expect(tiny.fixed.length % 21).toBe(0);
    expect(tiny.teamN!.length).toBe((tiny.team.length / 7) * 4);
    expect(tiny.fixedJ!.length).toBe(tiny.fixed.length / 7);
    // The turret and the gun are still there, still apart from the hull, and no triangle mixes two of them.
    expect(tiny.joints).toBe(t.joints);
    const was = jointTris(t);
    const now = jointTris(tiny);
    expect([...now.keys()].sort()).toEqual([...was.keys()].sort());
    for (const [d, j] of [
      [tiny.team, tiny.teamJ!],
      [tiny.fixed, tiny.fixedJ!],
    ] as const)
      for (let v = 0; v < d.length / 7; v += 3) {
        expect(j[v + 1]).toBe(j[v]);
        expect(j[v + 2]).toBe(j[v]);
      }
    // Every corner inside the figure's box.
    for (const d of [tiny.team, tiny.fixed])
      for (let o = 0; o < d.length; o += 7)
        for (let c = 0; c < 3; c++) {
          expect(d[o + c]).toBeGreaterThanOrEqual(t.min[c] - 1e-4);
          expect(d[o + c]).toBeLessThanOrEqual(t.max[c] + 1e-4);
        }
  });

  it("keeps every turret and gun of a ship or tank, whatever the aim", () => {
    // Pruned as small loose bits, these lost a moving part (101 catalog figures at the default aim, 2026-12-22).
    let made = 0;
    for (const key of ["ticonderoga", "kirov", "type-054a", "bismarck-battleship", "t-35", "leopard-2a5"]) {
      const t = CATALOG[key].build();
      for (const aim of [100, 300, 600]) {
        const tiny = tinyBuild(t, aim);
        if (!tiny) continue;
        made++;
        expect([...jointTris(tiny).keys()].sort(), `${key} at ${aim}`).toEqual([...jointTris(t).keys()].sort());
      }
    }
    expect(made).toBeGreaterThan(12);
  });

  it("looks like what it stands for at the size it is drawn", () => {
    const t = CATALOG.mbt.build();
    const tiny = tinyBuild(t, 400)!;
    const longest = Math.max(t.max[0] - t.min[0], t.max[2] - t.min[2]);
    for (const v of [REPLAY_VIEWS.threeQuarter, REPLAY_VIEWS.top]) {
      const a = rasterise(t, v, longest / 36, 42, [0.2, 0.4, 0.9], 1);
      const b = rasterise(tiny, v, longest / 36, 42, [0.2, 0.4, 0.9], 1);
      const d = pixelDistance(a, b);
      expect(d.iou).toBeGreaterThan(0.85);
      expect(d.deltaE).toBeLessThan(8);
    }
  });

  it("is none for a figure light already", () => {
    const t = CATALOG.mbt.build();
    expect(tinyBuild(t, t.triangles)).toBeNull();
    expect(
      tinyBuild(t, Math.ceil(t.triangles * TINY_MAX_SHARE * 1.2)),
    ).toBeNull();
    expect(
      tinyBuild({
        ...t,
        team: new Float32Array(0),
        fixed: new Float32Array(0),
        triangles: 0,
      }),
    ).toBeNull();
  });
});
