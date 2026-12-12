import { describe, expect, it } from "vitest";
import { SORT_BLOCK, sortByKeySteps } from "./sortSteps";

function run(g: Generator<void, void, void>): number {
  let yields = 0;
  for (let r = g.next(); !r.done; r = g.next()) yields++;
  return yields;
}

describe("sortByKeySteps", () => {
  it("sorts as a whole stable sort does, a slice at a time", () => {
    for (const n of [
      0,
      1,
      7,
      SORT_BLOCK,
      SORT_BLOCK + 1,
      3 * SORT_BLOCK + 17,
      200_003,
    ]) {
      // Few distinct keys: ties everywhere, so stability shows.
      const key = Float32Array.from(
        { length: n },
        (_, i) => ((i * 7919) % 101) / 4,
      );
      const want = Array.from({ length: n }, (_, i) => i).sort(
        (a, b) => key[a] - key[b],
      );
      const rows = Uint32Array.from({ length: n }, (_, i) => i);
      const yields = run(sortByKeySteps(rows, key, 1 << 12));
      expect(Array.from(rows)).toEqual(want);
      if (n > 1 << 16) expect(yields).toBeGreaterThan(n >> 12);
    }
  });

  it("sorts a part of a larger array (a person of an index) in place", () => {
    const key = Float64Array.from({ length: 50_000 }, (_, i) => (i * 31) % 977);
    const rows = Uint32Array.from({ length: 50_000 }, (_, i) => i);
    const part = rows.subarray(10_000, 40_000);
    run(sortByKeySteps(part, key));
    const want = Array.from({ length: 30_000 }, (_, i) => i + 10_000).sort(
      (a, b) => key[a] - key[b],
    );
    expect(Array.from(part)).toEqual(want);
    expect(rows[0]).toBe(0);
    expect(rows[49_999]).toBe(49_999);
  });
});
