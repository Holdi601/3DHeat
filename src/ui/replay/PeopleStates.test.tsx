import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Dataset } from "../../state/types";
import { PeopleStates } from "./PeopleStates";

const d = {
  attrs: [
    {
      name: "weaponState",
      kind: "category",
      categories: ["ads", "holstered"],
      data: Uint32Array.from([0, 1]),
      min: 0,
      max: 1,
    },
    {
      name: "surrendered",
      kind: "number",
      data: Float32Array.from([0, 1]),
      min: 0,
      max: 1,
    },
    {
      name: "kind",
      kind: "category",
      categories: ["officer", "civilian"],
      data: Uint32Array.from([0, 1]),
      min: 0,
      max: 1,
    },
  ],
} as unknown as Dataset;

describe("People and stances: weapon, state and side ticks", () => {
  it("ticks what the recording has, all shown at first", () => {
    const html = renderToStaticMarkup(<PeopleStates d={d} />);
    for (const id of ["people-holds", "people-states", "people-sides"])
      expect(html).toContain(`data-testid="${id}"`);
    for (const w of [
      "aiming down sights",
      "holstered",
      "surrendered",
      "player",
      "civilian",
    ])
      expect(html).toContain(w);
    expect(html).not.toContain("AI team mate");
    expect(html.match(/type="checkbox" checked=""/g)?.length).toBe(5);
  });

  it("draws nothing for a recording that says none of it", () => {
    expect(
      renderToStaticMarkup(
        <PeopleStates d={{ attrs: [] } as unknown as Dataset} />,
      ),
    ).toBe("");
  });
});
