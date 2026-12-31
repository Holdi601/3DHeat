/**
 * Findings that arrive after a search: a check of its own, slower than the search, puts what it found at the end of
 * the report (`mergeLater`), and takes out what it had put there before.
 *
 * A finding about a named person's play (`suspicion`) is for the user's own eyes: it stands in the list and nowhere
 * else. What is handed to a language model, written into a debrief or copied goes through `withoutPersonal`.
 */

import type { DetectorRun, Insight, InsightReport } from './types';

/** A new report with these findings of one detector at the end, in place of its earlier ones. */
export function mergeLater(r: InsightReport, run: DetectorRun, list: Insight[]): InsightReport {
  return {
    ...r,
    insights: [...r.insights.filter((i) => i.detector !== run.id), ...list],
    detectors: [...r.detectors.filter((d) => d.id !== run.id), run],
  };
}

/** Is it about how a named person played, and so for the user's own eyes only? */
export const isPersonal = (i: Insight): boolean => i.detector === 'suspicion';

/** The report without them: the same report when it has none. */
export function withoutPersonal(r: InsightReport): InsightReport {
  const run = r.detectors.some((d) => d.id === 'suspicion');
  if (!run && !r.insights.some(isPersonal)) return r;
  return { ...r, insights: r.insights.filter((i) => !isPersonal(i)), detectors: r.detectors.filter((d) => d.id !== 'suspicion') };
}
