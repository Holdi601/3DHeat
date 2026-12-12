/**
 * The board's question to a movement map: from a side's spawn or a spot, to a
 * spot, for a class of gun - how long it takes. Answered twice and shown
 * honestly side by side:
 *
 * - what players did (the demos baked into the map): the fastest and the
 *   median, with n and whether the demos are pro matches or public games;
 *   from a spawn per square of the map, from a spot by the call-out places the
 *   two spots lie in. Shown as measured only with enough player-rounds behind
 *   it (the map's `minFastest`, `minMedian`);
 * - what the map allows (the walkable graph at the class's run speed, or with
 *   the knife out): the least time possible, the estimate used where the demos
 *   have too few.
 */

import { speedTable, toMetresPerSecond } from "../speeds";
import type { MoveMap } from "./format";
import {
  cs2Profile,
  nearestSpot,
  pathTo,
  placeOf,
  route,
  seenBetween,
  seenFromStart,
  spotX,
  spotZ,
  type MoveField,
  type MoveProfile,
  type Seen,
} from "./route";

export interface Point {
  x: number;
  y: number;
  z: number;
}

export type MoveFrom =
  { kind: "spawn"; origin: number } | { kind: "spot"; point: Point };

/** The speed profile (`speeds/cs2.json`) each class of gun runs with in hand. */
export const CLASS_PROFILE: Record<string, string> = {
  rifle: "ak-47",
  dmr: "awp",
  smg: "mp9",
  pistol: "glock-18",
  shotgun: "nova",
  lmg: "m249",
};

/** Run speed (the map's units a second) for a class of gun, or with the knife out (the fastest anyone runs). */
export function classSpeed(game: string, cls: string, knife: boolean): number {
  const table = speedTable(game);
  const id = knife || cls === "all" ? "knife" : CLASS_PROFILE[cls];
  const p =
    table.profiles?.find((x) => x.id === id) ??
    table.profiles?.find((x) => x.id === "knife");
  const run = p?.modes.run ?? table.classes.infantry?.modes.run ?? 250;
  // The table's own unit (CS2: units a second, as the map).
  return table.unit === "u/s" ? run : toMetresPerSecond(table, run);
}

export function profileFor(
  m: MoveMap,
  cls: string,
  knife: boolean,
): MoveProfile {
  return cs2Profile(classSpeed(m.head.game, cls, knife));
}

/** The spots a question starts from: a side's spawn points, or the spot under a point. */
export function sourceSpots(m: MoveMap, from: MoveFrom): number[] {
  if (from.kind === "spot") {
    const s = nearestSpot(m, from.point.x, from.point.y, from.point.z);
    return s >= 0 ? [s] : [];
  }
  const origin = m.obs?.origins[from.origin] ?? ["T", "CT"][from.origin];
  const points = m.head.spawns?.[origin] ?? [];
  return [
    ...new Set(
      points.map((p) => nearestSpot(m, p[0], p[1], p[2])).filter((s) => s >= 0),
    ),
  ];
}

export interface MoveAnswer {
  to: number;
  /** The least seconds the map allows at the profile's speed; null where it does not reach. */
  allowed: number | null;
  /** What players did, null without demos in the map. */
  seen: Seen | null;
  /** How `seen` was taken: from the round's start in this square, or between the two call-out places. */
  seenBy: "start" | "places" | null;
  places: [string, string] | null;
  /** The headline: the demos' fastest where enough were seen, else the map's estimate. */
  headline: { seconds: number; basis: "seen" | "estimate" } | null;
  path: Point[];
  /** pro / public, as the map says. */
  source: string | null;
}

/** The field for a question's start (the expensive part, kept while only the target moves). */
export function fieldFor(
  m: MoveMap,
  from: MoveFrom,
  p: MoveProfile,
): MoveField {
  return route(m, sourceSpots(m, from), p);
}

export function answer(
  m: MoveMap,
  field: MoveField,
  from: MoveFrom,
  to: Point,
  cls: string,
): MoveAnswer {
  const s = nearestSpot(m, to.x, to.y, to.z);
  const ci = Math.max(0, m.obs?.classes.indexOf(cls) ?? 0);
  let seen: Seen | null = null;
  let seenBy: MoveAnswer["seenBy"] = null;
  let places: MoveAnswer["places"] = null;
  if (m.obs && s >= 0) {
    if (from.kind === "spawn") {
      seen = seenFromStart(m, s, from.origin, ci);
      seenBy = "start";
    } else {
      const a = placeOf(m, field.sources[0] ?? -1);
      const b = placeOf(m, s);
      if (a >= 0 && b >= 0 && a !== b) {
        seen = seenBetween(m, a, b, ci);
        seenBy = "places";
        places = [m.obs.places[a], m.obs.places[b]];
      }
    }
  }
  const t = s >= 0 ? field.t[s] : Infinity;
  const allowed = Number.isFinite(t) ? t : null;
  // Only times from the round's start are spot to spot; a place-to-place time runs from leaving one place to
  // entering the other (next to each other: a tenth of a second), so beside a picked start it is shown, never the
  // headline.
  const headline =
    seenBy === "start" && seen?.fastest != null
      ? { seconds: seen.fastest, basis: "seen" as const }
      : allowed !== null
        ? { seconds: allowed, basis: "estimate" as const }
        : null;
  const path = pathTo(field, s).map((k) => ({
    x: spotX(m, k),
    y: m.y[k],
    z: spotZ(m, k),
  }));
  return {
    to: s,
    allowed,
    seen,
    seenBy,
    places,
    headline,
    path,
    source: m.obs?.source ?? null,
  };
}
