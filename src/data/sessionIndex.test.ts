import { describe, expect, it } from "vitest";
import { sessionIndexSteps, sessionRowsFromIndex } from "./sessionIndex";
import type { Dataset } from "../state/types";

function drain<T>(g: Generator<unknown, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

describe("session index", () => {
  it("lists each session’s rows in row order, once worked out", () => {
    const sessionId = Uint32Array.from([1, 0, 1, 2, 0, 1]);
    const d = {
      count: 6,
      sessionId,
      sessionLabels: ["a", "b", "c"],
    } as unknown as Dataset;
    expect(sessionRowsFromIndex(d, 1)).toBeNull();
    const ix = drain(sessionIndexSteps(d))!;
    expect([...ix.start]).toEqual([0, 2, 5, 6]);
    expect([...sessionRowsFromIndex(d, 0)!]).toEqual([1, 4]);
    expect([...sessionRowsFromIndex(d, 1)!]).toEqual([0, 2, 5]);
    expect([...sessionRowsFromIndex(d, 2)!]).toEqual([3]);
    expect(sessionRowsFromIndex(d, 3)).toBeNull();
    // A dataset with fewer rows over the same column does not take it.
    expect(sessionRowsFromIndex({ ...d, count: 4 } as Dataset, 0)).toBeNull();
  });

  it("makes room for sessions beyond the labels", () => {
    const d = {
      count: 3,
      sessionId: Uint32Array.from([0, 3, 0]),
      sessionLabels: ["a"],
    } as unknown as Dataset;
    const ix = drain(sessionIndexSteps(d))!;
    expect([...ix.start]).toEqual([0, 2, 2, 2, 3]);
    expect([...sessionRowsFromIndex(d, 3)!]).toEqual([1]);
  });
});
