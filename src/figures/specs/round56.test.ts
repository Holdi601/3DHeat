import { describe, expect, it } from "vitest";
import { figureFor } from "../match";
import { CATALOG } from "../catalog";
import { extent } from "../kit";
import { AIR_FIT } from "./air-fit";
import { AIR_OUTLINE_FIT } from "./outline-fit";

/**
 * Round 56: the figures of rounds 41-55 measured against the WT reference. Squad's bots carry their role since the
 * converter's 0.6.1 (the role settings each bot names); every role word the converter writes draws its kit figure.
 */
describe("round 56: Squad roles", () => {
  it.each([
    ["at", "anti-tank"],
    ["gl", "grenadier"],
    ["marksman", "sniper"],
    ["sniper", "sniper"],
    ["engineer", "engineer"],
    ["medic", "medic"],
    ["leader", "squad-leader"],
    ["mg", "machine-gunner"],
    ["crewman", "crew"],
    ["rifleman", "soldier"],
    ["", "soldier"],
  ])("a Squad soldier with role %j is drawn as %s", (role, figure) => {
    expect(figureFor([""], ["Soldier", role])).toBe(figure);
  });
});

describe("round 56: the Do 217 J/N and Do 17 carry the Do 217's fit", () => {
  // Before, only the Do 217 itself had its fitted body, wing place and outlines: the variants built on its outlines
  // stood 0.4 m too shallow in the side view (side 0.73 against 0.85 now).
  it.each(["do-217j-1", "do-217j", "do-217n", "do-17z", "do-17e"])("%s has a fitted wing place and body", (name) => {
    expect(AIR_FIT[name]?.dx).toBeGreaterThan(0);
    expect(AIR_FIT[name]?.kb).toBeDefined();
    expect(AIR_OUTLINE_FIT[name]).toEqual(AIR_OUTLINE_FIT["do-217"]);
  });
  it("the J's body stands as deep as the Do 217's within a tenth", () => {
    const j = extent(CATALOG["do-217j-1"].build());
    const e = extent(CATALOG["do-217"].build());
    expect(j.height / e.height).toBeGreaterThan(0.9);
  });
});

describe("round 56: float biplanes on their own airframes", () => {
  // Before, the airframe was the whole published length (which counts the float reaching ahead of the nose), so the
  // tail stood 0.4-1.8 m too far back and the fin and the gap were too small (side 0.54-0.69, now 0.74-0.80).
  it.each([
    ["kor-1", 8.67, 11.0, 3.8],
    ["soc-1", 9.58, 10.97, 4.5],
    ["ro-43", 9.71, 11.57, 3.51],
    ["o3u-1", 8.37, 11.0, 3.9],
    ["f1m2", 9.5, 11.0, 4.0],
    ["e7k2", 10.41, 14.0, 4.85],
    ["fairey-iiif", 10.46, 13.94, 4.3],
    ["osprey", 8.94, 11.35, 3.9],
  ])("%s keeps its published length %s m (float to tail), span %s m and height %s m", (name, length, span, height) => {
    const x = extent(CATALOG[name].build());
    // The taller fitted fin must not lift the whole above the published height: the float sinks instead.
    expect(Math.abs(x.height - height) / height).toBeLessThan(0.02);
    expect(Math.abs(x.length - length) / length).toBeLessThan(0.06);
    expect(Math.abs(x.width - span) / span).toBeLessThan(0.02);
  });
});

describe("round 56: FV4202 keeps its published height", () => {
  // The WT reference fits best with a hull lower than the published 2.75 m allows; only the hull's length was fitted.
  it("stands within 5% of 2.75 m", () => {
    const x = extent(CATALOG["fv4202"].build());
    expect(Math.abs(x.height - 2.75) / 2.75).toBeLessThan(0.05);
  });
});
