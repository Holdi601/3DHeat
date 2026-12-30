import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { figuresPart } from "./figuresPart";

describe("the figures settings have one part", () => {
  it("match replay: Style and figures in the new layout, Figures in the classic one; the team viewer elsewhere", () => {
    expect(figuresPart("docks", "match")).toBe("style");
    expect(figuresPart("classic", "match")).toBe("figures");
    expect(figuresPart("docks", "heat")).toBe("team");
    expect(figuresPart("classic", "heat")).toBe("team");
  });

  it("each panel that draws them asks first", () => {
    const src = (p: string) =>
      readFileSync(new URL(p, import.meta.url), "utf8");
    expect(src("../panels/TeamPanel.tsx")).toMatch(
      /=== 'team' && <FigureControls/,
    );
    expect(src("./TacticalLookPanel.tsx")).toMatch(/=== 'style' &&/);
    expect(src("./ReplayPanel.tsx")).toMatch(/!== 'figures'\) return null/);
  });
});
