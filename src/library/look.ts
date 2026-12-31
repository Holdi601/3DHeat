/**
 * How the Library looks at a glance: whose picture a card shows, which filters stand in the column and which wait
 * under "More filters", and the words of the status line. Plain functions, so the rules are tested without a window.
 */

import type { FacetValue, Filter, Item } from "./api";

/** The item whose picture a card shows: its own, else the one the catalogue names for it (its match, its level). */
export function pictureOf(
  it: Pick<Item, "id" | "thumb" | "thumbOf">,
): number | null {
  if (it.thumb) return it.id;
  return it.thumbOf ?? null;
}

export type FacetKey =
  | "game"
  | "map"
  | "mode"
  | "type"
  | "outcome"
  | "kind"
  | "format"
  | "tag"
  | "player"
  | "converter"
  | "year"
  | "conv"
  | "event"
  | "team";

/** The filters most searches start with, in the order of the column: map > mode > match, by date, by result, by tag. */
export const MAIN_FACETS: FacetKey[] = [
  "game",
  "map",
  "mode",
  "type",
  "outcome",
  "year",
  "tag",
];
/** The rest: there when asked for. */
export const MORE_FACETS: FacetKey[] = [
  "event",
  "team",
  "player",
  "kind",
  "conv",
  "converter",
  "format",
];

/**
 * Whether a filter group has anything to choose: at least one named value. A group whose only entry is "nobody
 * told" narrows nothing and is left out. What is picked stays in sight, so it can be taken back.
 */
export function hasChoice(
  dim: FacetKey,
  values: FacetValue[] | undefined,
  picked: string[] | undefined,
): boolean {
  if (picked?.length) return true;
  const named = (values ?? []).filter(
    (x) => String(x.v ?? "") !== "" && !(dim === "conv" && x.v === "na"),
  );
  // One game, one kind, one file type: nothing to pick between.
  if (
    dim === "game" ||
    dim === "kind" ||
    dim === "format" ||
    dim === "conv" ||
    dim === "converter"
  )
    return named.length > 1;
  return named.length > 0;
}

/** The groups of the column and of "More filters" that have something to choose now. */
export function facetPlan(
  facets: Record<string, unknown> | null | undefined,
  filter: Filter,
): { main: FacetKey[]; more: FacetKey[] } {
  const ok = (d: FacetKey) =>
    hasChoice(
      d,
      facets?.[d] as FacetValue[] | undefined,
      filter[d] as string[] | undefined,
    );
  return { main: MAIN_FACETS.filter(ok), more: MORE_FACETS.filter(ok) };
}

/** Whether something under "More filters" is set, so the fold opens by itself and never hides an active filter. */
export function moreIsSet(filter: Filter): boolean {
  return (
    MORE_FACETS.some((d) => (filter[d] as string[] | undefined)?.length) ||
    filter.from !== undefined ||
    filter.to !== undefined ||
    filter.dupes === true ||
    filter.missing === true ||
    filter.fold === false
  );
}

/** Whether any filter narrows the listing (a folder or a collection is a place, not a filter). */
export function anyFilter(filter: Filter): boolean {
  return Object.entries(filter).some(
    ([k, v]) =>
      k !== "collection" &&
      k !== "root" &&
      v !== undefined &&
      v !== "" &&
      !(Array.isArray(v) && !v.length),
  );
}

/** The parts of the status line worth saying: no "0 B", no "0.0 h". */
export function statusParts(
  total: number,
  bytes: number | undefined,
  seconds: number | undefined,
): { size: boolean; hours: number | null } {
  const h = seconds ? Math.round(seconds / 360) / 10 : 0;
  return {
    size: total > 0 && !!bytes,
    hours: total > 0 && h >= 0.1 ? h : null,
  };
}
