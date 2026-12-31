/**
 * A card of the Library's grid (LibraryGrid.tsx): its picture and the marks on it. Design review RA-30. Made-up items.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n";
import type { Item } from "./api";
import { Card } from "./LibraryGrid";

const item = (over: Partial<Item>): Item => ({
  id: 7,
  kind: "match",
  format: "3dheat",
  name: "made_up.3dheat",
  title: "Made up",
  game: "warthunder",
  map: "made_up_field",
  mode: null,
  type: null,
  started: null,
  duration: null,
  players: null,
  outcome: null,
  size: 10,
  thumb: false,
  rating: 0,
  flag: 0,
  label: null,
  missing: false,
  conv: null,
  converter: null,
  converterVersion: null,
  event: null,
  teams: null,
  rows: null,
  ...over,
});
const card = (over: Partial<Item>) =>
  renderToStaticMarkup(
    <Card
      it={item(over)}
      index={0}
      selected={false}
      focused={false}
      token="tok"
    />,
  );

describe("a card of the Library", () => {
  it("says that the replay of a match is kept, in the row where other marks go", () => {
    const html = card({ original: true });
    expect(html).toMatch(
      new RegExp(
        `<span class="lib-marks"><span class="lib-mark"[^>]*>${t("library.mark.original")}</span></span>`,
      ),
    );
    expect(card({ original: false })).toContain(
      '<span class="lib-marks"></span>',
    );
  });

  it("shows its own picture, else the one the catalogue names, else the mark of its game", () => {
    expect(card({ thumb: true })).toMatch(
      /<img class="lib-thumb-img" src="[^"]*thumb\/tok\/7"/,
    );
    expect(card({ thumbOf: 12 })).toMatch(
      /<img class="lib-thumb-img" src="[^"]*thumb\/tok\/12"/,
    );
    expect(card({})).toContain("lib-thumb-none");
  });
});
