import { describe, expect, it } from "vitest";
import { CATALOG } from "../catalog";
import { extent } from "../kit";
import { figureForName } from "../match";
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

describe("round 58: Arma 3 drones and planes of their own", () => {
  it.each([
    ["aero-commander-500", 11.22, 14.95, 4.42],
    ["pchela-1t", 2.78, 3.25, 1.12],
  ])("%s at its published size (%s x %s m, at most %s m high)", (name, length, span, height) => {
    const x = extent(CATALOG[name].build());
    expect(x.length).toBeCloseTo(length, 2);
    expect(x.width).toBeCloseTo(span, 2);
    expect(x.height).toBeLessThanOrEqual(height + 0.01);
    expect(x.height).toBeGreaterThan(height * 0.7);
  });
  it("the Black Hornet is a 16 cm nano helicopter under a 12 cm rotor", () => {
    const x = extent(CATALOG["black-hornet"].build());
    expect(CATALOG["black-hornet"].domain).toBe("heli");
    expect(x.width).toBeCloseTo(0.12, 3);
    expect(x.length).toBeGreaterThanOrEqual(0.168);
    expect(x.length).toBeLessThan(0.2);
    expect(x.height).toBeLessThan(0.06);
  });
  it("the Pchela-1T's landing legs are gear; its ring duct is not", () => {
    expect(gear("pchela-1t")).toHaveLength(2);
    // The duct's side plate and its two corner blocks, mirrored.
    expect(plain("pchela-1t").filter((o) => (o.side ?? 0) > 0.2)).toHaveLength(3);
  });
  it.each([
    ["Tayran AR-2", "quadcopter"],
    ["AR-2e Trayan", "quadcopter"],
    ["Jinaah AL-6", "hexacopter"],
    ["Crocus AP", "quadcopter"],
    ["Crocus AT", "quadcopter"],
    ["Black Hornet", "black-hornet"],
    ["Aero Commander 500", "aero-commander-500"],
    ["Pchela-1T", "pchela-1t"],
    ["MAZ 543 Scud Launcher", "scud-b-tel"],
    ["Tractor (Old)", "zetor-7211"],
    ["R-73U (RED)", "r-73"],
  ])("%s is drawn as %s", (name, figure) => {
    expect(figureForName(name)).toBe(figure);
  });
});
