/**
 * The insight report: what the built-in detectors found, as plain JSON.
 *
 * Every insight carries its numbers (counts, exposures, the effect with its
 * interval, the test's p and its false-discovery q), the place in world units,
 * the time into the match where one applies and the filters that show it -
 * by names, not by the dataset's category indices - so the report can be
 * saved, compared, and handed as it is to a language model that narrates it
 * (the seam in `seam.ts`). The sentence is a message key with its values: the
 * viewer says it in the viewer's language, a narrator can say it in its own.
 */

import type { LensMetrics } from './lensMetrics';

export const DETECTORS = ['power', 'zones', 'cover', 'spawn', 'classPlace', 'players', 'flow', 'value', 'contrast', 'conditions', 'outcome', 'story', 'suspicion'] as const;
export type DetectorId = (typeof DETECTORS)[number];

/** What the effect measures. All are ratios: 1 is "like the rest of the map". */
export type EffectMeasure =
  /** Events per exposure here over the rate elsewhere. */
  | 'rateRatio'
  /** Odds of a kill (of kills + deaths) here over the odds elsewhere. */
  | 'kdOddsRatio'
  /** Share of spawns or crossings against the rest. */
  | 'shareRatio'
  /** Odds of winning the round with a factor over the odds without it (`outcome`). */
  | 'winOddsRatio'
  /** A fact counted from the rows (`story.ts`): no comparison, no test. */
  | 'count';

export interface InsightEffect {
  measure: EffectMeasure;
  /** Shrunk towards 1 (few events say little): the value ranked by. */
  value: number;
  /** As counted; null when unbounded (nothing expected, or no outcome of the other kind). */
  raw: number | null;
  /** ~95% interval of the raw ratio; null where it is unbounded. */
  lo: number | null;
  hi: number | null;
}

export interface InsightConfidence {
  /** The test's p-value (exact binomial; two-sided unless the detector looks one way). */
  p: number;
  /** Benjamini-Hochberg q over every place or group the detector tried. */
  q: number;
  level: 'high' | 'medium' | 'low';
  /** Tests the q accounts for. */
  tests: number;
  method: string;
}

/** A place in world units (y up), with the volume that holds it. */
export interface InsightPlace {
  x: number;
  y: number;
  z: number;
  /** Ground radius the finding covers. */
  radius: number;
  /** The grid it was found on and that grid's cell size: "to the metre" is a fine cell of 1. */
  grid: 'fine' | 'mid' | 'coarse';
  cell: number;
  /** A route's points (flank routes), in order along it. */
  path?: [number, number, number][];
  /** The ground outline (x, z) of the points it counts, where it is a shape rather than a circle. */
  hull?: [number, number][];
}

/**
 * A number a finding states, with how to count it again from the raw rows
 * (`validate.ts`): kills (kill rows) or deaths (one a destruction) of some
 * tracks or a side, in a match, a time and a ground circle; or the matches a
 * side won.
 */
export type InsightClaim =
  | {
      what: 'kills' | 'deaths';
      value: number;
      /** Person (track) indices; all when absent. */
      tracks?: number[];
      /** Beside `tracks`: the match (index into the story's) each is meant in. */
      inMatch?: number[];
      /** Team index of the row (the killer's for kills, the one who died for deaths). */
      team?: number;
      /** Index into the story's matches; all when absent. */
      match?: number;
      from?: number;
      to?: number;
      /** x, z, radius, world units: the row's place within it. */
      circle?: [number, number, number];
      /** A ground outline (x, z) the row's place lies in. */
      hull?: [number, number][];
      /** Kills of the other side only (a team kill is no kill for the side). */
      againstOther?: boolean;
      /** Only kills whose victim is seen dying. */
      victimNamed?: boolean;
    }
  | { what: 'wins'; value: number; team: number; matches: number[] }
  /** Event rows of these kinds the analysis covers: of a side, with a column's value, in mid cells of the grid, in a stretch of the match (from, to; the end left out). */
  | {
      what: 'rows';
      event: string[];
      value: number;
      team?: number;
      column?: string;
      label?: string;
      cells?: number[];
      clock?: [number, number];
    }
  /**
   * Fights (`conditions.ts`) in which one side had the edge, and those that side won: each pair the killer's and
   * the victim's track, the time and the match.
   */
  | { what: 'duels'; edge: string; value: number; of: number; least: number; less: boolean; column?: string; near: number; pairs: [number, number, number, number][] }
  /** Shots that hit, of all with a known end, from up to `cut` and from beyond it. */
  | { what: 'shots'; near: [number, number]; far: [number, number]; cut: number; distance: string; column?: string; label?: string }
  /** Uses of one thing after which the user made a knock-out within `secs`. */
  | { what: 'uses'; value: number; of: number; events: string[]; eventColumn: string; column: string; label: string; secs: number; near: number }
  /** Rounds at a site a side won, or picks of a hero (`team` absent) whose side won the round. */
  | { what: 'rounds'; column: string; label: string; team?: number; value: number; of: number }
  /** Rows of an event column's own names for a side: objectives it took. */
  | { what: 'taken'; events: string[]; eventColumn: string; team: number; value: number }
  /** Of a side's people (`of`), how many were arrested and stayed alive, and how many died. */
  | { what: 'alive'; team: number; eventColumn: string; events: string[]; value: number; of: number; dead: number }
  /** Shots with a weapon that hit, and those of all the others. */
  | { what: 'aimed'; column: string; label: string; value: number; of: number; others: [number, number] }
  /** What a side's players had of a column at the end, together. */
  | { what: 'gathered'; column: string; team: number; value: number }
  /** Objectives taken by a side ahead in the knock-outs of the `secs` before. */
  | { what: 'objectives'; value: number; of: number; events: string[]; eventColumn: string; secs: number };

/** A kill or death a finding rests on: where and when, to watch it in the replay. */
export interface InsightMoment {
  /** Dataset time, seconds. */
  t: number;
  /** Index into the story's matches. */
  match: number;
  /** Seconds into its match. */
  clock: number;
  x: number;
  y: number;
  z: number;
  from?: [number, number, number];
  to?: [number, number, number];
  killer: string;
  victim: string;
  metres: number | null;
}

/** A filter by names: category values of a column, teams or players. */
export type InsightFilter =
  | { by: 'category'; column: string; values: string[] }
  | { by: 'team'; values: string[] }
  | { by: 'person'; values: string[] };

export interface InsightSubject {
  team?: string;
  person?: string;
  /** The person's index in the dataset (resolved to `person` on the main thread). */
  personIndex?: number;
  vehicleClass?: string;
  actor?: string;
  eventKind?: string;
  targetClass?: string;
}

export interface Insight {
  /** What dies are people, not vehicles: said so (the story's words). */
  people?: boolean;
  /** Stable for the same data and scope: detector, kind and the place or group. */
  id: string;
  detector: DetectorId;
  /** The finding's kind, e.g. `power.kd`, `zones.hot`, `spawn.trap`. Also its message's name. */
  kind: string;
  /** `insights.say.<kind>` with these values; numbers raw (the viewer formats them). */
  sentence: { key: string; params: Record<string, number | string> };
  /** 0..1, the order of the list: the shrunk effect times the evidence (`stats.strengthOf`). */
  strength: number;
  effect: InsightEffect;
  confidence: InsightConfidence;
  /** The counts behind it, named. Exposure is seconds of presence, or samples without time. */
  evidence: Record<string, number | string>;
  place: InsightPlace | null;
  /** Seconds into the match it is about, where it is about a time. */
  time: { from: number; to: number; /** Of each round, not of the match. */ round?: boolean } | null;
  filters: InsightFilter[];
  subject: InsightSubject;
  /**
   * The rank the list goes by (`curate.ts`): the evidence times how specific
   * the place is, what the kind of finding is worth and how many events it
   * rests on. Absent on findings merged in after curation (outcome).
   */
  usefulness?: number;
  /** The usefulness before the repeats of its kind counted less (`curate.ts` `rankInsights`). */
  usefulnessBase?: number;
  /** A variant of the kind's wording: `target` for a hot zone hardly anyone stands in. */
  variant?: string;
  /** The mid cells of the analysis grid the place covers, for its spread over the matches. */
  cells?: number[];
  /** How it spreads over the matches (`consistency.ts`); absent with one match. */
  spread?: InsightSpread;
  /** The side that makes most of it, where one does (`team` its name, `share` of the place's events). */
  side?: { team: string; share: number; of: 'kills' | 'deaths' };
  /** The numbers it states, counted again before it is shown (`validate.ts`). */
  claims?: InsightClaim[];
  /** The kills or deaths it rests on, to watch one by one. */
  moments?: InsightMoment[];
  /** The match ids the moments' `match` indices name (story findings). */
  matchIds?: string[];
}

/** A finding over several matches (or rounds): in how many it holds, and how much one makes. */
export interface InsightSpread {
  /** Matches in the data. */
  matches: number;
  /** Matches with any of its events at the place (or, for a rate, with at least one expected). */
  active: number;
  /** Matches in which it holds on its own. */
  holding: number;
  /** The share of its events the biggest match makes, 0..1. */
  topShare: number;
}

export interface DetectorRun {
  id: DetectorId;
  ran: boolean;
  /** Why not, as a message key (`insights.skip.*`). */
  skipped?: string;
  tests: number;
  found: number;
  ms: number;
}

export interface InsightValue {
  column: string;
  total: number;
  rows: number;
  byTeam: Record<string, number>;
  /** The largest by magnitude; `person` is filled in on the main thread. */
  topPlayers: { personIndex: number; person?: string; value: number }[];
}

export interface InsightReport {
  schema: 'heat3d.insights/1';
  dataset: {
    name: string;
    rows: number;
    shownRows: number;
    matches: number;
    persons: number;
    teams: number;
    hasLevel: boolean;
    /** What exposure is counted in. */
    exposure: 'seconds' | 'samples';
    /** World units in a metre (1 where the data does not say). */
    upm?: number;
    /** What a session is: a match, or a round of one. */
    sessionUnit?: 'match' | 'round';
  };
  /** The analysis grids on the ground (x, z), world units. */
  grid: { x0: number; z0: number; fine: number; mid: number; coarse: number; nx: number; nz: number };
  /** Totals the rates are measured against. */
  baseline: { presence: number; kills: number; deaths: number; spawns: number; crossings: number };
  /**
   * What was paid, lost and earned (`data/cost.ts`), per value column: the total,
   * by group, and the players who account for the most. Absent without value columns.
   */
  values?: InsightValue[];
  detectors: DetectorRun[];
  insights: Insight[];
  /** Findings whose numbers did not hold when counted again from the rows (`validate.ts`), with what was off. */
  rejected?: { id: string; kind: string; why: string }[];
  /** Findings that passed their test and were left out as saying nothing, with why (`curate.ts`). */
  dropped?: { id: string; kind: string; reason: string }[];
  /** Where lives start (mid cells with at least 1% of the starts): what explains quiet ground and busy cells there. */
  spawnSpots?: { x: number; z: number; starts: number }[];
  /** Measures of operations analysis over the same rows (`lensMetrics.ts`), for the knowledge lens. */
  lens?: LensMetrics;
  /** Was the false discovery rate controlled at. */
  fdr: number;
  elapsedMs: number;
}
