import { describe, expect, it } from "vitest";
import type { Outline } from "../parts";
import { AIR_EXTRA } from "./air-extra";
import { PROP_VARIANTS } from "./prop-variants";

/**
 * Round 58: landing gear tagged on the bodies that draw it, so a measure of the airframe alone (the silhouette
 * checker's bare mode) leaves all of it out: before, the WWI biplanes' cross axle and the Walrus's wheels stayed in.
 */
type AirSpec = { length: number; bodies?: Outline[] };
const air = { ...(PROP_VARIANTS.air as Record<string, AirSpec>), ...(AIR_EXTRA.air as Record<string, AirSpec>) };
const lowest = (o: Outline) => Math.min(...o.bottom.map((p) => p[1]));
const gear = (name: string) => (air[name].bodies ?? []).filter((o) => o.gear);
const plain = (name: string) => (air[name].bodies ?? []).filter((o) => !o.gear);

describe("round 58: landing gear is tagged", () => {
  it.each(["wm-21", "sopwith-camel", "gladiator", "swordfish", "i-15", "cr-42", "he-51"])(
    "%s: wheel, leg and the axle between the wheels are gear",
    (name) => {
      const g = gear(name);
      expect(g.length).toBe(3);
      // The axle: one bar across the centre line (no side), the wheels' height.
      const axle = g.filter((o) => !o.side);
      expect(axle).toHaveLength(1);
      expect(Math.max(...axle[0].plan.map((p) => p[1]))).toBeGreaterThan(0.6);
    },
  );
  it("wm-21 without its gear reaches no lower than its body's underside (WT's gearless model: 2.53 m tall)", () => {
    // Before, the axle stayed in: the bare figure stood 3.32 m tall.
    const low = Math.min(...plain("wm-21").map(lowest));
    const g = Math.min(...gear("wm-21").map(lowest));
    expect(low).toBeGreaterThan(-0.8);
    expect(g).toBeLessThan(-1.5);
  });
  it("the Walrus's wheels are gear, its wing floats are not", () => {
    const g = gear("walrus");
    expect(g).toHaveLength(2);
    for (const o of g) expect(Math.abs(o.side!)).toBeCloseTo(1.35, 2);
    const floats = plain("walrus").filter((o) => Math.abs(o.side ?? 0) > 4 && lowest(o) < 0);
    expect(floats.length).toBeGreaterThanOrEqual(1);
  });
  it("the Fury's radiator under its nose is not gear, its wheel and leg are", () => {
    expect(gear("fury-mk1")).toHaveLength(2);
    expect(plain("fury-mk1").some((o) => !o.side && lowest(o) < -0.8)).toBe(true);
  });
  it("no centred bar hangs under a biplane untagged (the axle signature: short along the body, wide, low)", () => {
    const bad: string[] = [];
    for (const [name, s] of Object.entries(PROP_VARIANTS.air as Record<string, AirSpec & { cls?: string }>)) {
      if (!s.cls?.startsWith("biplane")) continue;
      for (const o of s.bodies ?? []) {
        const xs = o.plan.map((p) => p[0]);
        const bar = !o.side && Math.max(...xs) - Math.min(...xs) <= 0.2 && Math.max(...o.plan.map((p) => p[1])) > 0.5;
        if (bar && lowest(o) < -1.0 && !o.gear) bad.push(name);
      }
    }
    expect(bad).toEqual([]);
  });
});
