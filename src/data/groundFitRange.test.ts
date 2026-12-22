import { describe, expect, it } from "vitest";
import { heightRangeSteps, RANGE_STEP } from "./groundFitRun";

describe("the ground fit handing its heights over", () => {
  it("finds their lowest and highest in steps, not in one go over every row (18M rows held a frame 31 ms)", () => {
    const n = 5 * RANGE_STEP + 7;
    const py = new Float32Array(n).fill(2);
    py[3] = -40;
    py[n - 1] = 900;
    const g = heightRangeSteps(py);
    let steps = 0;
    let r = g.next();
    for (; !r.done; r = g.next()) steps++;
    expect(r.value).toEqual([-40, 900]);
    expect(steps).toBe(5);
    expect(RANGE_STEP).toBeLessThanOrEqual(1 << 17);
  });

  it("gives nothing found for no rows", () => {
    const r = heightRangeSteps(new Float32Array(0)).next();
    expect(r.done).toBe(true);
    expect(r.value).toEqual([Infinity, -Infinity]);
  });
});
