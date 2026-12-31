/**
 * Players worth a look as findings of "Find what stands out" (`src/insights`). Only those the check is fairly sure
 * about, only when they are in the loaded data, always with the caution in the sentence itself. The name stands in the
 * sentence, the filter and the subject only, never in the id or the numbers; `later.ts` keeps these findings out of
 * everything that goes to a language model.
 */

import { mergeLater } from '../insights/later';
import type { DetectorRun, Insight, InsightReport } from '../insights/types';
import type { Scored } from './score';
import type { PlayerVerdict } from './types';

/** From this chance on a player is told of among the findings; the panel lists everyone. */
export const TOLD_FROM = 0.5;
/** Reasons said in the sentence. */
const REASONS = 3;

/** A short tag for a player's key, so the id is the same after the next check and says nothing about who it is. */
function tag(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/** The panel's own ceiling: more than this is never promised. */
const cap = (x: number) => Math.min(0.95, Math.round(x * 1000) / 1000);

export function suspicionInsight(p: PlayerVerdict, person: number): Insight {
  const reasons = Object.entries(p.signals).filter(([, s]) => s.llr > 0.05).sort((a, b) => b[1].llr - a[1].llr);
  const [lo, hi] = p.range ?? [p.likelihood, p.likelihood];
  return {
    id: `suspicion.look:${tag(p.key)}`,
    detector: 'suspicion',
    kind: 'suspicion.look',
    sentence: {
      key: 'insights.say.suspicion.look',
      params: { player: p.name, reasons: reasons.slice(0, REASONS).map(([id]) => id).join(','), helpPct: cap(p.likelihood), loPct: cap(lo), hiPct: cap(hi) },
    },
    strength: Math.round(p.likelihood * 500) / 1000,
    effect: { measure: 'count', value: 1, raw: null, lo: null, hi: null },
    confidence: { p: 1, q: 1, level: lo >= TOLD_FROM ? 'medium' : 'low', tests: 0, method: 'docs/suspicion.md' },
    evidence: { moments: p.moments, matches: p.matches.length, reasons: reasons.length },
    place: null,
    time: null,
    filters: [{ by: 'person', values: [p.name] }],
    subject: { person: p.name, personIndex: person },
  };
}

/** The checked players who are told of, as far as the loaded data has them. */
export function suspicionInsights(scored: Scored, persons: readonly string[], ms = 0): { run: DetectorRun; list: Insight[] } {
  const list: Insight[] = [];
  for (const p of scored.players) {
    const person = persons.indexOf(p.name);
    if (p.likelihood >= TOLD_FROM && person >= 0) list.push(suspicionInsight(p, person));
  }
  return { run: { id: 'suspicion', ran: true, tests: scored.players.length, found: list.length, ms }, list };
}

export function withSuspicion(r: InsightReport, scored: Scored, persons: readonly string[]): InsightReport {
  const { run, list } = suspicionInsights(scored, persons);
  return mergeLater(r, run, list);
}
