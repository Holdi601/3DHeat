import { describe, expect, it } from "vitest";
import { figureFor } from "../match";
import { CATALOG } from "../catalog";
import { extent } from "../kit";
import { classify, classOfKind, Domain } from "../symbolClass";
import { vehicleClassOf } from "../../data/canonical";

/**
 * Round 53: Arma 3 machine guns on the generic MG emplacement get their own tripods at published lengths, the mortars
 * and the mortar pickup their own figures, the 'Small Boat' an outboard runabout instead of the armed patrol boat, and
 * the Kornet its tripod launcher. Mod helpers that are no object get no type symbol either.
 */
describe("round 53: Arma 3 crewed guns, mortars and small boats", () => {
  it.each([
    ["KORD (6U16)", "Static weapon", "kord-6u16"],
    ["KORD (6T7)", "Static weapon", "kord-6t7"],
    ["NSV (6T7)", "Static weapon", "nsv-6t7"],
    ["PKM MG Nest", "Static weapon", "pkm-nest"],
    ["PKM MG Desert Nest", "Static weapon", "pkm-nest"],
    ["PKM (High)", "Static weapon", "pkm-tripod-high"],
    ["MG 42", "Static weapon", "mg42-lafette"],
    ["MG 42 (Low)", "Static weapon", "mg42-lafette-low"],
    ["MG42 (Low)", "Static weapon", "mg42-lafette-low"],
    ["MG 34", "Static weapon", "mg34-lafette"],
    ["M1919A4 Browning", "Static weapon", "m1919a4-tripod"],
    ["DShKM", "Static weapon", "dshkm-tripod"],
    ["DShKM (Anti-Air)", "Static weapon", "dshkm-aa"],
    ["DSHkM Minitripod", "Static weapon", "dshkm-minitripod"],
    ["M2 HMG .50 (Raised)", "Static weapon", "m2-hmg-raised"],
    ["L111A1 (Low)", "Static weapon", "m2-hmg-tripod"],
    ["L111A1 (High)", "Static weapon", "m2-hmg-raised"],
    ["L134A1 (High)", "Static weapon", "hk-gmg-tripod-high"],
    ["L7A2 GPMG (Sustained Fire - Low)", "Static weapon", "l7a2-sf-low"],
    ["L7A2 GPMG (Sustained Fire - Mid)", "Static weapon", "l7a2-sf-mid"],
    ["L7A2 GPMG (Sustained Fire - High)", "Static weapon", "l7a2-sf-high"],
    ["9K133-1 'Kornet-M'", "Static weapon", "kornet-tripod"],
    ["Hilux (Mortar)", "Car", "technical-mortar"],
    ["Mk6 Mortar", "Mortar", "mk6-mortar"],
    ["Small Boat (Closed)", "Boat", "outboard-skiff-cabin"],
    ["Small Boat (Open)", "Boat", "outboard-skiff"],
    // Rows on a class figure whose real one the catalogue already has (or a tripod of their own).
    ["BT-7A", "Tank", "bt-7"],
    ["BT-7TU Model 1937", "Tank", "bt-7"],
    ["2S3M1", "Tank", "2s3-akatsiya"],
    ["БТР-82А", "APC", "btr-82a"],
    ["M1245 (CROWS/M2)", "Car", "m-atv"],
    ["M1277 (CROWS/M2)", "Car", "m-atv"],
    ["M977A4-B (O-GPK/M2/Repair)", "Truck", "hemtt"],
    ["M978A4-B", "Truck", "hemtt-tanker"],
    ["Toyota VDJ79 (M2)", "Car", "technical-hmg"],
    ["QF 40 mm Mark III", "Static weapon", "bofors-40mm"],
    ["Volga GAZ-24", "Car", "car-sedan"],
    ["Vickers MG .303", "Static weapon", "vickers-mg-tripod"],
    ["9K115-2 'Metis-M'", "Static weapon", "metis-m-tripod"],
  ])("%s (%s) is drawn as %s", (name, type, figure) => {
    expect(figureFor(["", name], [type, "", "other"])).toBe(figure);
  });

  it("keeps the game designs (Mk30, Mk32) on the MG emplacement", () => {
    expect(figureFor(["", "Mk30 HMG .50 (Raised)"], ["Static weapon"])).toBe("emplacement-mg");
    expect(figureFor(["", "Mk32 GMG 25 mm (Raised)"], ["Static weapon"])).toBe("emplacement-mg");
  });

  it("draws a bare 'M6' as Hirtenberger's mortar only when the data types it a mortar", () => {
    expect(figureFor(["", "M6"], ["Mortar", "", "artillery"])).toBe("m6-895-mortar");
    expect(figureFor(["", "M6"], ["Tank"])).not.toBe("m6-895-mortar");
    expect(figureFor(["", "M6"], ["Car"])).not.toBe("m6-895-mortar");
    expect(figureFor(["", "M6A2"], ["APC"])).toBe("m6a2e1");
  });

  it("draws the new guns as installations and the small boats as small boats", () => {
    for (const f of ["kord-6u16", "pkm-nest", "mg42-lafette", "dshkm-aa", "m2-hmg-raised", "l7a2-sf-mid", "hk-gmg-tripod"]) {
      expect(CATALOG[f].cls).toBe("emplacement-mg");
      expect(classOfKind(f)?.cls).toBe("installation");
    }
    expect(classOfKind("technical-mortar")?.cls).toBe(classOfKind("technical-hmg")?.cls);
    expect(classOfKind("outboard-skiff")?.cls).toBe("small-boat");
    expect(classOfKind("outboard-skiff-cabin")?.cls).toBe("small-boat");
    // A fishing boat is no warship.
    expect(classOfKind("fishing-boat")?.cls).toBe("merchant");
  });

  it.each([
    // Length, width, height in metres over the whole figure: the gun at its published length over the tripod's legs
    // (their reach and the bore height are estimates; see sources.md), the pickup and the boat at published sizes.
    ["kord-6u16", 2.04, 0.78, 0.52],
    ["nsv-6t7", 1.84, 1.11, 0.6],
    ["pkm-tripod", 1.28, 0.69, 0.43],
    ["pkm-tripod-high", 1.29, 0.93, 0.98],
    ["mg42-lafette", 1.54, 0.78, 0.7],
    ["m1919a4-tripod", 1.13, 0.75, 0.42],
    ["m2-hmg-tripod", 1.88, 1.05, 0.43],
    ["dshkm-aa", 2.01, 1.47, 2.19],
    ["kornet-tripod", 1.21, 0.93, 0.74],
    ["technical-mortar", 5.3, 1.85, 2.02],
    ["outboard-skiff", 5.28, 2.21, 1.45],
  ])("builds %s at %f x %f x %f m", (name, l, w, h) => {
    const t = CATALOG[name].build();
    const e = extent(t);
    expect(Math.abs(e.length - l) / l).toBeLessThan(0.05);
    expect(Math.abs(e.width - w) / w).toBeLessThan(0.05);
    expect(Math.abs(e.height - h) / h).toBeLessThan(0.05);
  });

  it("draws the guns at their own published lengths, not one emplacement size", () => {
    const len = (f: string) => {
      const t = CATALOG[f].build();
      return t.max[0] - t.min[0];
    };
    expect(len("m2-hmg-tripod")).toBeGreaterThan(len("m1919a4-tripod") + 0.4);
    expect(len("m6-895-mortar")).toBeLessThan(len("mk6-mortar"));
  });

  it.each([
    ["Stretcher", "Tank"],
    ["Stretcher", "Car"],
    ["Connector Rope Helper", "Car"],
  ])("%s typed %s gets no figure and no type symbol, as other no-object rows", (name, type) => {
    const kind = figureFor(["", name], [type]);
    expect(kind).toBeNull();
    expect(classify(kind, type).domain).toBe(Domain.Unknown);
    expect(vehicleClassOf(["", name], [type])).toBe("other");
    // The same as a row that is no object by design (a Dota thinker).
    expect(classify(figureFor(["npc_dota_thinker"], ["CDOTA_BaseNPC"]), "CDOTA_BaseNPC").domain).toBe(Domain.Unknown);
  });
});
