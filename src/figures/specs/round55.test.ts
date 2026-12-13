import { describe, expect, it } from "vitest";
import { figureFor } from "../match";
import { CATALOG } from "../catalog";
import { extent } from "../kit";
import { classOfKind } from "../symbolClass";
import { gadgetFigure } from "../tactical";

/**
 * Round 55: Squad's M1117, PARS III, Convoy Protection Vehicle, trucks and repair station at their published sizes (or
 * labelled estimates); R6's BU-GI auto-breacher, S.E.L.M.A., Kawan hive and EE-ONE-D of their own; the last DCS drop
 * tanks by name; Arma 3's Dzhigit, Starstreak LML, Javelin tripod, Remote Designator, Fuel Truck and BSA M20.
 */
describe("round 55", () => {
  it.each([
    [["BP_M1117"], ["Vehicle", ""], "m1117-guardian"],
    [["BP_PARS3_Desert"], ["Vehicle", ""], "pars-iii-8x8"],
    [["BP_PARS3_M2_Desert"], ["Vehicle", ""], "pars-iii-8x8-rws"],
    [["BP_PARS3_MG3_Desert"], ["Vehicle", ""], "pars-iii-8x8-rws"],
    [["BP_PARS3_MK19_Desert"], ["Vehicle", ""], "pars-iii-8x8-gmg"],
    [["BP_CPV_M134_Red"], ["Vehicle", ""], "cpv-m134"],
    [["BP_CPV_Transport"], ["Vehicle", ""], "cpv-suv"],
    [["BP_TLF_Util_Truck_Desert"], ["Vehicle", ""], "bmc-185"],
    [["BP_TLF_Util_Truck_Logi_Desert"], ["Vehicle", ""], "bmc-185"],
    [["BP_WPMC_Util_Black"], ["Vehicle", ""], "m939"],
    [["BP_WPMC_Util_Black_Logi"], ["Vehicle", ""], "m939"],
    [["BP_vehicle_repair"], ["Deployable", ""], "repair-station"],
    [["PARS III 25mm"], ["Vehicle", ""], "pars-iii-8x8"],
    // Regressions: round 54's blueprints keep theirs.
    [["BP_M1151_M240_WPMC"], ["Vehicle", ""], "m1043-hmmwv-mg"],
    [["BP_Technical4Seater_Transport_Grey"], ["Vehicle", ""], "pickup"],
  ])("Squad %j typed %j is drawn as %s", (names, types, figure) => {
    expect(figureFor(names, types)).toBe(figure);
  });

  it.each([
    ["9K38 (Djigit)", "Static weapon", "dzhigit"],
    ["Starstreak LML", "Static weapon", "starstreak-lml"],
    ["Javelin (High Tripod)", "Static weapon", "javelin-tripod"],
    ["Remote Designator [CSAT]", "Static weapon", "remote-designator"],
    ["Fuel Truck", "Truck", "light-cabover-tanker"],
    ["BSA M20", "Car", "bsa-m20"],
    // Regressions: the named fuel trucks keep their own figures.
    ["Tempest Ammo", "Truck", "ural-typhoon-u"],
    ["Tempest Repair", "Truck", "ural-typhoon-u"],
    ["Zamak Repair", "Truck", "kamaz-43101"],
    ["FV-720 Odyniec", "APC", "kf41-lynx"],
    ["Yava-250N Motorbike", "Car", "jawa-353"],
    ["M1078A1P2-B", "Truck", "m1083-fmtv"],
    ["BRM-1K", "Tank", "bmp-1"],
    ["2S1 (Direct Fire)", "Tank", "2s1-gvozdika"],
    ["PzKpfw VI Ausf.E", "Tank", "tiger-i-e"],
    ["VW Golf", "Car", "car-sedan"],
    ["Mk45 Hammer", "Static weapon", "mk45-gun"],
    ["Mk45 mod. 1 Hammer 2", "Static weapon", "mk45-gun"],
    ["MN230 VLS (Cruise Missile)", "Static weapon", "mk41-vls"],
    // Round 53's decision stands: the Mk30 and Mk32 are game designs.
    ["Mk30 HMG .50", "Static weapon", "emplacement-mg"],
    ["M49 Fuel Truck", "Truck", "m49-tanker"],
    ["Tempest Fuel", "Truck", "ural-typhoon-u"],
  ])("Arma 3 %s (%s) is drawn as %s", (name, type, figure) => {
    expect(figureFor(["", name], [type, "", "other"])).toBe(figure);
  });

  it.each([
    ["fuel tank 1000 gal", "tank-1000-gal"],
    ["fuel tank 1500 l", "ptb-1500"],
    ["RP35 Pylon Fuel Tank (1137 l usable)", "f1-rp35-tank"],
    ["RPL201 Pylon Fuel Tank (2310 l usable)", "f1-rpl201-tank"],
    ["Fuel Tank 335 Gal Right ", "f100-335-gal-tank"],
    ["Fuel Tank 335 Gal Left ", "f100-335-gal-tank"],
    ["LNS_VIGGEN_XTANK", "viggen-tank"],
    ["Fuel Tank 200 Gal ", "f86-200-gal-tank"],
    ["fuel tank 800 l", "ptb-800"],
    ["fuel tank 800 l wing", "ptb-800"],
    ["fuel tank 1000 kg", "tank-1000-kg"],
    ["ub-32", "ub-32"],
    ["B-8V20A", "b-8v20a"],
    ["lau-61", "lau-61"],
    ["ORO57K_S5M_HEFRAG", "oro-57k"],
    ["B-20-OFP2", "rocket-pod-7"],
    ["Fuel Tank 275 Gal Left ", "drop-tank-small"],
    ["Fuel Tank 450 Gal ", "drop-tank"],
    ["PTB-450", "drop-tank-small"],
    ["FUEL_SUB_TANK_330_U", "drop-tank"],
    ["Fuel tank FT600", "drop-tank-large"],
    // Round 54's keep theirs.
    ["fuel_tank_370gal", "f16-370-gal-tank"],
    ["PTB-490C-MIG21", "drop-tank-small"],
  ])("DCS store %j is drawn as %s", (name, figure) => {
    expect(figureFor([name], ["Misc+Container"])).toBe(figure);
  });

  it("draws the published sizes", () => {
    const within = (name: string, length: number, tol = 0.05) => {
      const x = extent(CATALOG[name].build());
      expect(Math.abs(x.length - length) / length, name).toBeLessThan(tol);
    };
    within("m1117-guardian", 6.07);
    within("pars-iii-8x8", 8.0, 0.08);
    within("cpv-suv", 5.7);
    within("bsa-m20", 2.18, 0.06);
    within("javelin-tripod", 1.2, 0.12);
    within("ptb-1500", 5.6);
    within("tank-1000-gal", 7.6);
    within("ub-32", 2.08, 0.07);
    within("b-8v20a", 1.79, 0.07);
    within("lau-61", 1.519, 0.07);
    within("oro-57k", 1.447, 0.07);
    within("mk45-gun", 9.4, 0.06);
    within("mk41-vls", 2.62);
    // M1117: 2.59 m over the turret (published); PARS III: 3.0 m wide; Dzhigit: 1.546 m high in action.
    const m = extent(CATALOG["m1117-guardian"].build());
    expect(m.height).toBeGreaterThan(2.45);
    expect(m.height).toBeLessThan(2.75);
    expect(m.width).toBeLessThan(2.75);
    expect(extent(CATALOG["pars-iii-8x8"].build()).width).toBeLessThan(3.2);
    const d = extent(CATALOG["dzhigit"].build());
    expect(d.height).toBeGreaterThan(1.45);
    expect(d.height).toBeLessThan(1.65);
    // Its feet on a 2.18 m circle, the 1.7 m tubes over them.
    expect(Math.max(d.length, d.width)).toBeGreaterThan(1.8);
    expect(Math.max(d.length, d.width)).toBeLessThan(2.5);
    // The BSA M20's 0.74 m at the bars; the Javelin's launch unit 0.499 m wide beside the tube.
    expect(extent(CATALOG["bsa-m20"].build()).width).toBeLessThan(0.85);
  });

  it("gives the new figures their fighting classes", () => {
    expect(classOfKind("dzhigit")?.cls).toBe("air-defence");
    expect(classOfKind("starstreak-lml")?.cls).toBe("air-defence");
    expect(classOfKind("javelin-tripod")?.cls).toBe("anti-tank");
    expect(classOfKind("pars-iii-8x8")?.cls).toBe("mech-inf");
    expect(classOfKind("m1117-guardian")?.cls).toBe("motor-inf");
    expect(classOfKind("repair-station")?.cls).toBe("installation");
  });

  it("draws R6 gadgets of their own", () => {
    expect(gadgetFigure("BU-GI Auto Breacher")).toBe("bugi-breacher");
    expect(gadgetFigure("S.E.L.M.A. Aqua Breacher")).toBe("selma-breacher");
    expect(gadgetFigure("Kawan Hive Launcher")).toBe("hive-canister");
    expect(gadgetFigure("EE-ONE-D")).toBe("scan-drone");
    expect(CATALOG["bugi-breacher"].cls).toBe("throw-drone");
    // The BU-GI: about the size of a bag of armour plates (estimate 0.55 x 0.34 m, 0.28 m).
    const b = extent(CATALOG["bugi-breacher"].build());
    expect(b.length).toBeGreaterThan(0.45);
    expect(b.length).toBeLessThan(0.7);
    expect(b.height).toBeLessThan(0.35);
  });
});
