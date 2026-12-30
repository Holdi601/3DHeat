/**
 * Where the figures' settings are drawn (`FigureControls`), so they are never on a page twice. The match replay has
 * its own part for them: in the new layout "Style and figures", in the classic one "Figures"; the team viewer has them
 * on every other tab.
 */
export type FiguresPart = "style" | "figures" | "team";

export function figuresPart(
  layout: "docks" | "classic",
  tab: string,
): FiguresPart {
  if (tab !== "match") return "team";
  return layout === "docks" ? "style" : "figures";
}
