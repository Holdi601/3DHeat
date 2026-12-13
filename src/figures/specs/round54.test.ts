import { describe, expect, it } from "vitest";
import { figureFor } from "../match";
import { CATALOG } from "../catalog";
import { extent } from "../kit";
import { classOfKind } from "../symbolClass";
import { vehicleClassOf } from "../../data/canonical";
import { droneFigure, gadgetFigure } from "../tactical";

/**
 * Round 54: Arma 3's ejection seats (recorded as vehicles typed Car) are seats, not trucks; R6 drones by whose they
 * are; Squad's converter types (0.6.0: `vehicle`, `type`, `role`) and blueprint names; DCS drop tanks of their own;
 * Arma 3 rows with a published size (TOW, AGS-30, M3 scout car, Jawa 353, Wrangler, kart, unarmed RHIB) and Cyrillic
 * rows of vehicles the catalogue has.
 */
describe("round 54", () => {
  it.each([
    ["K36D-5 Ejection Seat", "Car", "k-36d-seat"],
    ["Aces II Ejection Seat", "Car", "aces-ii-seat"],
    ["M41A4 TOW", "Static weapon", "m220-tow-tripod"],
    ["AGS-30 (6P17)", "Static weapon", "ags-30-tripod"],
    ["Scout M3", "Truck", "m3-scout-car"],
    ["Jawa 353", "Car", "jawa-353"],
    ["Jeep Wrangler", "Car", "jeep-wrangler-jk"],
    ["Jeep Wrangler LMG", "Car", "jeep-wrangler-lmg"],
    ["Kart (Vrana)", "Car", "go-kart"],
    ["Rhib (Unarmed)", "Boat", "nsw-rib"],
    ["2С6М Тунгуска-М", "Tank", "2k22-tunguska"],
    ["ГАЗ Тигр-М (Арбалет-ДМ)", "Car", "gaz-tigr"],
    ["КамАЗ-63968 Тайфун-К (МТО)", "Truck", "ural-typhoon-u"],
    ["Tempest Fuel", "Truck", "ural-typhoon-u"],
    ["Zamak Medical", "Truck", "kamaz-43101"],
    ["PRP-3", "Tank", "bmp-1"],
    ["FV4201 'Chieftain'", "Tank", "chieftain-mk3"],
    ["Octavia", "Car", "car-sedan"],
    ["Lance Grenade Individuel (LGI)", "Mortar", "m6-895-mortar"],
    // Regression: the bracketed launcher of a car keeps the car (a bare 'AGS-30' alias took it over).
    ["VDV UAZ-3151 (AGS-30)", "Car", "uaz-469"],
    ["UAZ-3151 (AGS-30)", "Car", "uaz-469"],
  ])("Arma 3 %s (%s) is drawn as %s", (name, type, figure) => {
    expect(figureFor(["", name], [type, "", "other"])).toBe(figure);
  });

  it("lets a seat through whatever type the game gives it, and gives it no fighting class", () => {
    expect(figureFor(["K36D-5 Ejection Seat"], ["Air+FixedWing"])).toBe("k-36d-seat");
    expect(vehicleClassOf(["", "K36D-5 Ejection Seat"], ["Car"])).toBe("other");
    expect(classOfKind("aces-ii-seat")?.cls).toBe("misc");
    const k36 = extent(CATALOG["k-36d-seat"].build());
    expect(k36.height).toBeGreaterThan(1.35);
    expect(k36.height).toBeLessThan(1.55);
    // ACES II: the bucket 0.51 m wide (published), the handles a little past it.
    const aces = extent(CATALOG["aces-ii-seat"].build());
    expect(aces.width).toBeGreaterThan(0.48);
    expect(aces.width).toBeLessThan(0.62);
  });

  it("draws the published sizes", () => {
    const within = (name: string, length: number, tol = 0.05) => {
      const x = extent(CATALOG[name].build());
      expect(Math.abs(x.length - length) / length, name).toBeLessThan(tol);
    };
    within("m3-scout-car", 5.61);
    within("jeep-wrangler-jk", 4.173);
    within("go-kart", 1.82);
    within("m220-tow-tripod", 2.0, 0.1);
    within("f16-370-gal-tank", 5.56);
    within("fpu-8a-tank", 4.9);
    // The F-16's 370 gal tank: 0.673 m across (published); the lathe's polygon reads a little wider.
    const t = extent(CATALOG["f16-370-gal-tank"].build());
    expect(t.width).toBeGreaterThan(0.64);
    expect(t.width).toBeLessThan(0.75);
    expect(extent(CATALOG["m3-scout-car"].build()).width).toBeLessThan(2.15);
  });

  it.each([
    ["fuel_tank_370gal", "f16-370-gal-tank"],
    ["fuel_tank_300gal", "f16-300-gal-tank"],
    ["Fuel tank 300 gal", "f16-300-gal-tank"],
    ["FPU_8A", "fpu-8a-tank"],
    ["HB_F-4E_EXT_Center_Fuel_Tank", "f4-600-gal-tank"],
    ["HB_F-4E_EXT_WingTank", "f4-370-gal-tank"],
    ["800L Tank", "ptb-800"],
    ["1100L Tank", "ptb-1150"],
    ["PTB-1150-29", "ptb-1150"],
    ["M2KC_RPL_522", "rpl-522"],
    ["PTB760_MIG19", "ptb-760"],
    // Tanks without a figure of their own keep the capacity-sized ones.
    ["fuel tank 1000 gal", "tank-1000-gal"], // its own (by capacity) since round 55
    ["PTB-490C-MIG21", "drop-tank-small"],
  ])("DCS store %s is drawn as %s", (name, figure) => {
    expect(figureFor([name], ["Misc+Container"])).toBe(figure);
  });

  it("draws R6 drones by whose they are", () => {
    expect(droneFigure("Echo")).toBe("yokai-drone");
    expect(droneFigure("Twitch")).toBe("shock-drone");
    expect(droneFigure("Capitão")).toBe("siege-drone");
    expect(droneFigure("")).toBe("throw-drone");
    expect(gadgetFigure("Yokai")).toBe("yokai-drone");
    expect(gadgetFigure("Kludge Drone")).toBe("kludge-drone");
    expect(gadgetFigure("RCE-Ratero Charge")).toBe("ratero-drone");
    expect(gadgetFigure("Shock Drone")).toBe("shock-drone");
    // The standard drone at the Throwbot 2's published 20.1 cm across the wheels and 11.4 cm high.
    const d = extent(CATALOG["siege-drone"].build());
    expect(d.width).toBeGreaterThan(0.18);
    expect(d.width).toBeLessThan(0.23);
    expect(d.height).toBeLessThan(0.13);
    for (const k of ["siege-drone", "shock-drone", "kludge-drone", "ratero-drone", "yokai-drone"]) expect(CATALOG[k].cls, k).toBe("throw-drone");
  });

  it.each([
    [["BP_M60T_WPMC"], ["Vehicle", ""], "m60a3"],
    [["BP_Loach_CAS_Small"], ["Helicopter", ""], "ah-6-little-bird"],
    [["BP_M1151_M240_WPMC"], ["Vehicle", ""], "m1043-hmmwv-mg"],
    [["BP_Technical4Seater_Transport_Grey"], ["Vehicle", ""], "pickup"],
    [["BP_Technical4Seater_Logi_Tan"], ["Vehicle", ""], "pickup"],
    [["BP_Technical2Seater_Mortar_Grey"], ["Vehicle", ""], "technical-mortar"],
    [["BP_Technical4Seater_M134_Black"], ["Vehicle", ""], "technical-hmg"],
    [["BP_Kord_Tripod"], ["Static weapon", ""], "kord-6t7"],
    [["BP_DShK"], ["Static weapon", ""], "dshkm-tripod"],
    [["BP_BGM71TOW_Tripod_USA"], ["Static weapon", ""], "m220-tow-tripod"],
    [["BP_m252mortar_Deployable"], ["Mortar", ""], "m252-mortar"],
    [["BP_Ammocrate_TLF"], ["Deployable", ""], "ammo-crate"],
    [["BP_ACV-15_M2_Desert"], ["Vehicle", ""], "m113"],
    [["BP_Cobra2_RWS_M2_Desert"], ["Vehicle", ""], "otokar-cobra"],
    [[""], ["Soldier", ""], "soldier"],
    [[""], ["Soldier", "medic"], "medic"],
    [[""], ["Soldier", "leader"], "squad-leader"],
    [[""], ["Soldier", "mg"], "machine-gunner"],
    [[""], ["Soldier", "crewman"], "crew"],
  ])("Squad %j typed %j is drawn as %s", (names, types, figure) => {
    expect(figureFor(names, types)).toBe(figure);
  });
});
