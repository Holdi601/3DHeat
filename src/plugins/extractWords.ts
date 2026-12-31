/**
 * How far a map extract is, in words: "Getting the maps… 3 of 39 · Narcos:
 * building 45 % · 20–45 min left". The tool tells the stage inside a map and the
 * time left as a rough range (`step`), and before the first map how long the
 * whole run is likely to take (`plan`); tools that tell neither keep the count.
 */

import type { Extract } from '../extractors/manager';
import { num, t } from '../i18n';

/** A range of seconds as minutes ("20–45 min") or, from 100 minutes on, hours by the half ("1.5–3 h"). */
export function spanWords(lo: number, hi: number): string {
  if (hi < 100 * 60) {
    const m = (s: number) => Math.max(1, Math.round(s / 60));
    return m(lo) === m(hi) ? t('games.extract.aboutMin', { n: m(hi) }) : t('games.extract.spanMin', { lo: m(lo), hi: m(hi) });
  }
  const h = (s: number) => Math.max(0.5, Math.round(s / 1800) / 2);
  const w = (x: number) => num(x, Number.isInteger(x) ? 0 : 1);
  return h(lo) === h(hi) ? t('games.extract.aboutH', { n: w(h(hi)) }) : t('games.extract.spanH', { lo: w(h(lo)), hi: w(h(hi)) });
}

const STAGES = new Set(['read', 'build', 'write']);

/** The line a game shows while its maps are being extracted. */
export function extractWords(x: Extract | null | undefined): string {
  if (!x?.running || !x.total) return t('games.extracting');
  const done = x.ok + x.failed;
  const parts = [t('games.extractingN', { done, total: x.total })];
  const s = x.step;
  if (s && STAGES.has(s.stage)) {
    parts.push(t('games.extract.step', { map: s.id, stage: t(`games.extract.stage.${s.stage}`), pct: Math.round(s.fraction * 100) }));
  }
  if (s?.runLeft) parts.push(t('games.extract.left', { span: spanWords(s.runLeft[0], s.runLeft[1]) }));
  else if (x.plan && done === 0) parts.push(t('games.extract.plan', { span: spanWords(x.plan[0], x.plan[1]) }));
  return parts.join(' · ');
}

/** How far one map is, for whoever waits for it: "45 % · 2–4 min left"; empty where the tool does not tell. */
export function oneMapWords(x: Extract | null | undefined, id: string): string {
  const s = x?.running && x.step?.id === id ? x.step : null;
  if (!s) return '';
  const left = s.runLeft && x?.total === 1 ? t('games.extract.left', { span: spanWords(s.runLeft[0], s.runLeft[1]) }) : '';
  return [`${num(Math.round(s.fraction * 100), 0)} %`, left].filter(Boolean).join(' · ');
}

/** The share of the whole run done, the map under way counted by its part. */
export function extractShare(x: Extract | null | undefined): number | null {
  if (!x?.running || !x.total) return null;
  return Math.min(1, (x.ok + x.failed + (x.step?.fraction ?? 0)) / x.total);
}
