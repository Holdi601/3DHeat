/**
 * The Library at a glance (look.ts): whose picture a card shows, which filter groups stand in the column, and the
 * status line. Design review RA-30, RA-31, RA-33. Every value here is made up.
 */
import { describe, expect, it } from "vitest";
import { filterQuery, folded } from "./api";
import {
  anyFilter,
  facetPlan,
  hasChoice,
  moreIsSet,
  pictureOf,
  statusParts,
} from "./look";

describe("the picture of a card", () => {
  it("is its own, else the one the catalogue names, else none", () => {
    expect(pictureOf({ id: 4, thumb: true, thumbOf: 9 })).toBe(4);
    expect(pictureOf({ id: 4, thumb: false, thumbOf: 9 })).toBe(9);
    expect(pictureOf({ id: 4, thumb: false, thumbOf: null })).toBeNull();
    expect(pictureOf({ id: 4, thumb: false })).toBeNull();
  });
});

describe("the filter column", () => {
  const facets = {
    game: [{ v: "warthunder", n: 5 }],
    map: [{ v: "made_up_field", n: 5 }],
    mode: [{ v: "", n: 5 }],
    type: [{ v: "", n: 5 }],
    kind: [{ v: "match", n: 5 }],
    conv: [{ v: "na", n: 5 }],
    outcome: [],
    year: [{ v: "2026", n: 5 }],
    format: [{ v: "3dheat", n: 5 }],
  };

  it('leaves out a group whose only entry is "nobody told", and a group with one thing to pick between', () => {
    expect(facetPlan(facets, {})).toEqual({ main: ["map", "year"], more: [] });
    expect(hasChoice("mode", [{ v: "", n: 5 }], undefined)).toBe(false);
    expect(
      hasChoice(
        "mode",
        [
          { v: "", n: 2 },
          { v: "Conquest", n: 3 },
        ],
        undefined,
      ),
    ).toBe(true);
    expect(
      hasChoice(
        "game",
        [
          { v: "cs2", n: 1 },
          { v: "dcs", n: 1 },
        ],
        undefined,
      ),
    ).toBe(true);
  });

  it("keeps a picked group in sight, so it can be taken back", () => {
    expect(facetPlan(facets, { mode: [""] }).main).toContain("mode");
    expect(hasChoice("format", [], ["3dheat"])).toBe(true);
  });

  it('puts the rare groups under "More filters" and opens it while one of them is set', () => {
    const many = {
      ...facets,
      kind: [
        { v: "match", n: 5 },
        { v: "replay", n: 2 },
      ],
      event: [{ v: "Made Up Cup", n: 1 }],
      player: [{ v: "Alice", n: 5 }],
    };
    expect(facetPlan(many, {}).more).toEqual(["event", "player", "kind"]);
    expect(moreIsSet({})).toBe(false);
    expect(moreIsSet({ map: ["x"] })).toBe(false);
    expect(moreIsSet({ player: ["Alice"] })).toBe(true);
    expect(moreIsSet({ from: 1 })).toBe(true);
    expect(moreIsSet({ fold: false })).toBe(true);
  });

  it("offers to save a filter only once there is one", () => {
    expect(anyFilter({})).toBe(false);
    expect(anyFilter({ collection: 3, root: 1, map: [] })).toBe(false);
    expect(anyFilter({ map: ["x"] })).toBe(true);
  });
});

describe("one entry per match", () => {
  it("is what a listing asks for unless the filter says every file", () => {
    expect(filterQuery(folded({ map: ["x"] })).get("fold")).toBe("1");
    expect(filterQuery(folded({ fold: false })).get("fold")).toBe("0");
  });
});

describe("the status line", () => {
  it("says no size and no hours where there are none", () => {
    expect(statusParts(0, 0, 0)).toEqual({ size: false, hours: null });
    expect(statusParts(5, 40_000, 0)).toEqual({ size: true, hours: null });
    expect(statusParts(5, 40_000, 7200)).toEqual({ size: true, hours: 2 });
    expect(statusParts(5, 40_000, 100)).toEqual({ size: true, hours: null });
  });
});
