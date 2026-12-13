import { describe, expect, it } from "vitest";
import { figureFor } from "../match";
import { CATALOG } from "../catalog";
import { extent } from "../kit";
import { PROP_VARIANTS } from "./prop-variants";
import { WOT_BUILT } from "./wot-built";

/**
 * Round 57: the float biplanes' fins, tailplanes and wing places, the Walrus and the T32 fitted to the WT reference;
 * Squad's pilot and Raider kits drawn as their own figures.
 */
describe("round 57: Squad pilot and Raider", () => {
  // Before, both roles fell through to the plain soldier.
  it.each([
    ["pilot", "heli-pilot"],
    ["raider", "raider"],
  ])("a Squad soldier with role %j is drawn as %s", (role, figure) => {
    expect(figureFor([""], ["Soldier", role])).toBe(figure);
  });
  it("an ejected pilot named Pilot still hangs under a canopy (the figure is not named 'pilot')", () => {
    expect(figureFor(["Pilot"], ["Ground+Light+Human+Air+Parachutist"])).toBe("parachutist");
    expect(CATALOG["pilot"]).toBeUndefined();
  });
  it.each(["heli-pilot", "raider"])("%s stands a person's height", (name) => {
    const x = extent(CATALOG[name].build());
    expect(CATALOG[name].domain).toBe("person");
    expect(x.height).toBeGreaterThan(1.75);
    expect(x.height).toBeLessThan(2.0);
  });
  it("the pilot carries no backpack: shallower front to back than the soldier", () => {
    const p = CATALOG["heli-pilot"].build();
    const s = CATALOG["soldier"].build();
    // The soldier's pack hangs behind the back.
    expect(p.min[0]).toBeGreaterThan(s.min[0]);
  });
});

type Fin = [number, number][];
const air = PROP_VARIANTS.air as Record<string, { length: number; finPlan?: Fin; tail?: { tailSpan: number } }>;

describe("round 57: the float biplanes' fins and tailplanes", () => {
  // Before, every float biplane had the WWI fighter's narrow round fin (its root 1 m long) and a tailplane of a third
  // of the span; the WT reference's fins reach 1.2-2.4 m forward along the body and stand lower.
  it.each([
    ["kor-1", 1.64, 4.49],
    ["soc-1", 1.54, 4.48],
    ["ro-43", 1.15, 3.52],
    ["e7k2", 1.76, 4.13],
    ["fairey-iiif", 2.35, 4.36],
    ["osprey", 3.0, 3.65],
  ])("%s: the fin's root reaches %s m forward of the tail, the tailplane spans %s m", (name, root, span) => {
    const s = air[name];
    const tail = Math.min(...s.finPlan!.map((p) => p[0]));
    expect(s.finPlan![0][0] - tail).toBeCloseTo(root, 2);
    expect(s.tail!.tailSpan).toBeCloseTo(span, 2);
  });
  it("a WWI biplane without the fitted values keeps the old fin and tailplane", () => {
    const s = air["sopwith-pup"];
    const tail = Math.min(...s.finPlan!.map((p) => p[0]));
    expect(s.finPlan![0][0] - tail).toBeCloseTo(1.0, 5);
    expect(s.finPlan!.length).toBe(7);
    expect(s.tail!.tailSpan).toBeCloseTo(2 * Math.max(1.2, 8.08 * 0.17), 5);
  });
  it("ro-43's float still sinks so the whole stands its published 3.51 m with the lower fin", () => {
    // Its upper wing's tips (raised by the dihedral) are its top now, not the fin.
    const x = extent(CATALOG["ro-43"].build());
    expect(Math.abs(x.height - 3.51) / 3.51).toBeLessThan(0.02);
  });
});

describe("round 57: Walrus", () => {
  it("keeps its published 11.46 x 13.97 x 4.65 m", () => {
    const x = extent(CATALOG["walrus"].build());
    expect(Math.abs(x.length - 11.46) / 11.46).toBeLessThan(0.03);
    expect(Math.abs(x.width - 13.97) / 13.97).toBeLessThan(0.02);
    expect(Math.abs(x.height - 4.65) / 4.65).toBeLessThan(0.05);
  });
  it("its fin's leading edge sweeps from 2.6 m ahead of the tail, its top under 2.6 m", () => {
    const fin = air["walrus"].finPlan!;
    expect(fin[0][0] - Math.min(...fin.map((p) => p[0]))).toBeGreaterThan(2.5);
    expect(Math.max(...fin.map((p) => p[1]))).toBeLessThan(2.6);
  });
});

describe("round 57: T32", () => {
  const spec = (WOT_BUILT.ground as Record<string, { turret?: { x: number; outline?: { plan: [number, number][]; bottom: [number, number][] } } }>)["t32"];
  it("keeps its published 7.07 m hull, 10.84 m with the gun, 3.77 m width and 2.81 m height", () => {
    const x = extent(CATALOG["t32"].build());
    expect(Math.abs(x.length - 10.84) / 10.84).toBeLessThan(0.02);
    expect(Math.abs(x.width - 3.77) / 3.77).toBeLessThan(0.02);
    expect(Math.abs(x.height - 2.81) / 2.81).toBeLessThan(0.04);
  });
  it("its turret reaches forward to its mantlet over the glacis and its bustle overhangs the deck", () => {
    // Before, a generic cast turret 3.5 m long stood 0.4 m too far back (turret side 0.86 against 0.95 now).
    const t = spec.turret!;
    const front = t.x + Math.max(...t.outline!.plan.map((p) => p[0]));
    expect(front).toBeGreaterThan(2.2);
    expect(t.outline!.bottom[0][1]).toBeGreaterThan(0.2);
  });
});
