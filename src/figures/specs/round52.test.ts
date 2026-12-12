import { describe, expect, it } from "vitest";
import { figureFor } from "../match";
import { CATALOG } from "../catalog";
import { extent } from "../kit";
import { vehicleClassOf } from "../../data/canonical";

/**
 * Round 52: Arma 3 rows still on the plain truck, the generic emplaced gun or the main battle tank (a forklift, the
 * M274 Mule, the Mk49 Spartan, the Nebelwerfer 41, the R-750 radars, the T-15 and the ED-1D drones), mod helpers that
 * are no object (a stretcher typed Tank, the rope helper typed Car), the infantry mortars on the generic one and the
 * Ikarus bus on the generic bus.
 */
describe("round 52: Arma 3 vehicles and statics", () => {
  it.each([
    // Before: the plain truck, the generic emplaced gun, the main battle tank.
    ["Forklift", "Car", "forklift"],
    ["M274 Mule Cargo", "Car", "m274-mule"],
    ["Mk49 Spartan", "Static weapon", "mk49-ram-launcher"],
    ["Nebelwerfer 41", "Static weapon", "nebelwerfer-41"],
    ["R-750 Cronus Radar", "Static weapon", "nasams-mpq-64-sentinel"],
    ["R-750CB Artillery Radar", "Static weapon", "nasams-mpq-64-sentinel"],
    ["T-15", "Tank", "t-15"],
    ["Akinaka ED-1D", "Tank", "small-ugv"],
    ["ED-1D Pelter", "Tank", "small-ugv"],
    ["Bus (Ikarus)", "Truck", "ikarus-260"],
    ["2A18M (D-30A)", "Static weapon", "d-30"],
    ["SPG-9", "Static weapon", "spg-9"],
    ["SPG-9M", "Static weapon", "spg-9"],
    ["Spiderhole (Cover/ VC)", "Static weapon", "spider-hole"],
    ["M49 Fuel Truck", "Truck", "m49-tanker"],
    ["PTF Nasty Boat (40mm, Black)", "Boat", "ptf-nasty"],
  ])("%s (%s) is drawn as %s", (name, type, figure) => {
    expect(figureFor(["", name], [type, "", "other"])).toBe(figure);
  });

  it("draws the T-15 as an infantry fighting vehicle, not a tank", () => {
    expect(CATALOG["t-15"].cls).toBe("ifv");
    expect(vehicleClassOf(["", "T-15"], ["Tank"])).toBe("armoured");
    expect(vehicleClassOf(["", "T-72"], ["Tank"])).toBe("tank");
  });

  it("draws the ED-1D as a ground drone, not a tank", () => {
    expect(CATALOG["small-ugv"].cls).toBe("drone-ground");
    expect(vehicleClassOf(["", "Akinaka ED-1D"], ["Tank"])).not.toBe("tank");
  });

  it.each([
    ["Stretcher", "Tank"],
    ["Stretcher", "Car"],
    ["Connector Rope Helper", "Car"],
  ])("%s typed %s is no object", (name, type) => {
    expect(figureFor(["", name], [type, "", "other"])).toBeNull();
    expect(figureFor([name], [type])).toBeNull();
  });

  it("keeps the type figure for other names", () => {
    expect(figureFor(["", "Stretcher Bearer Truck"], ["Car"])).not.toBeNull();
    expect(figureFor([""], ["Tank"])).toBe("mbt");
  });

  it.each([
    ["M252", "m252-mortar"],
    ["M29 81mm Mortar", "m29-mortar"],
    ["M2 60mm Mortar", "m2-60mm-mortar"],
    ["BM-37", "bm-37-mortar"],
    ["Type 53 82mm Mortar", "bm-37-mortar"],
    ["2B14-1 'Podnos'", "2b14-podnos"],
  ])("mortar %s is %s", (name, figure) => {
    expect(figureFor(["", name], ["Mortar", "", "artillery"])).toBe(figure);
  });

  it.each([
    // Length, width, height in metres: published (T-15, Mule, Ikarus) or the class's estimate (forklift, UGV, Mk 49, Nebelwerfer).
    ["t-15", 9.5, 3.5, 3.5],
    ["m274-mule", 3.0, 1.27, 1.2],
    ["forklift", 3.57, 1.15, 2.1],
    ["small-ugv", 0.86, 0.57, 0.58],
    ["mk49-ram-launcher", 3.2, 3.0, 2.9],
    ["nebelwerfer-41", 2.8, 2.05, 1.3], // the trails opened wider than the 1.65 m wheels
    ["ikarus-260", 11.0, 2.5, 3.05],
    ["d-30", 5.4, 4.8, 1.3], // in action: the trails spread round the jack, the barrel near level
    ["spg-9", 2.11, 1.0, 0.8],
    ["spider-hole", 1.4, 1.4, 0.8],
    ["m49-tanker", 7.0, 2.44, 2.8],
    ["ptf-nasty", 24.5, 7.5, 6.0],
  ])("%s is built at its size", (name, length, width, height) => {
    const e = extent(CATALOG[name].build());
    expect(e.length).toBeGreaterThan(length * 0.9);
    expect(e.length).toBeLessThan(length * 1.12);
    expect(e.width).toBeGreaterThan(width * 0.88);
    expect(e.width).toBeLessThan(width * 1.12);
    expect(e.height).toBeGreaterThan(height * 0.85);
    expect(e.height).toBeLessThan(height * 1.15);
  });

  it("builds the mortars at their published barrel lengths, the 60 mm smallest", () => {
    const h = (n: string) => extent(CATALOG[n].build()).height;
    expect(h("m2-60mm-mortar")).toBeLessThan(h("bm-37-mortar"));
    expect(h("bm-37-mortar")).toBeLessThan(h("m252-mortar"));
    expect(h("m252-mortar")).toBeLessThan(h("2b11-mortar"));
  });
});
