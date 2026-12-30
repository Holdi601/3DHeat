/**
 * How far shots usually pass by (docs/near-misses.md): the median and spread of the miss distance, the main
 * direction (too high, too low, left, right, in front, behind, short, cover), by weapon, distance band, shooter and
 * vehicle, and the same said as one plain sentence. Every median is of the misses counted, which the converter
 * writes up to its far limit: the sentence says that limit, as it shapes the median.
 */

import { t, num } from '../i18n';
import { dirOf, MISS_DIRS, quantile, type MissDir, type NearMiss, type NearMissSet } from './model';

export interface MissSummary {
  /** Misses (rows) and situations among them. */
  shots: number;
  situations: number;
  /** Miss distance, metres: median and the middle half (25th to 75th percentile). */
  median: number;
  p25: number;
  p75: number;
  /** Each direction's share (0..1) of the misses, situations weighed once when `bySituation`. */
  shares: Record<MissDir, number>;
  /** The most common direction, and the median distance of the misses that went that way. */
  main: MissDir | null;
  mainMedian: number;
  /** A histogram of the distance from 0 to the far limit (`HIST_BINS` bins), counts. */
  hist: number[];
  /** The far limit the misses were written up to, m. */
  far: number;
  /** The median shooter range, m, where known. */
  range: number | null;
}

export const HIST_BINS = 10;

/** The summary of some misses. `bySituation`: in the shares each situation counts once (its rows among these share one). */
export function summarize(set: Pick<NearMissSet, 'limits'>, misses: readonly NearMiss[], bySituation = true): MissSummary {
  const far = set.limits.far;
  const shares = Object.fromEntries(MISS_DIRS.map((d) => [d, 0])) as Record<MissDir, number>;
  const byDir = new Map<MissDir, number[]>();
  const dist: number[] = [];
  const ranges: number[] = [];
  const hist = new Array<number>(HIST_BINS).fill(0);
  // Rows of each situation among these.
  const seen = new Map<number, number>();
  for (const m of misses) seen.set(m.situation, (seen.get(m.situation) ?? 0) + 1);
  let total = 0;
  for (const m of misses) {
    const w = bySituation ? 1 / seen.get(m.situation)! : 1;
    const d = dirOf(m);
    shares[d] += w;
    total += w;
    let l = byDir.get(d);
    if (!l) byDir.set(d, (l = []));
    l.push(m.distance);
    dist.push(m.distance);
    if (m.range !== null) ranges.push(m.range);
    const b = Math.min(HIST_BINS - 1, Math.max(0, Math.floor((m.distance / (far || 1)) * HIST_BINS)));
    hist[b]++;
  }
  let main: MissDir | null = null;
  for (const d of MISS_DIRS) {
    if (total > 0) shares[d] /= total;
    if (shares[d] > 0 && (main === null || shares[d] > shares[main])) main = d;
  }
  return {
    shots: misses.length,
    situations: seen.size,
    median: quantile(dist, 0.5),
    p25: quantile(dist, 0.25),
    p75: quantile(dist, 0.75),
    shares,
    main,
    mainMedian: main ? quantile(byDir.get(main) ?? [], 0.5) : NaN,
    hist,
    far,
    range: ranges.length ? quantile(ranges, 0.5) : null,
  };
}

export type GroupBy = 'weapon' | 'band' | 'shooter' | 'vehicle' | 'kind';

export interface MissGroup {
  key: string;
  label: string;
  summary: MissSummary;
}

/** The band a shooter range falls in, as its label ("under 200 m", "200-500 m", "over 800 m"); '' when not known. */
export function bandOf(range: number | null, bands: readonly number[]): string {
  if (range === null || !bands.length) return '';
  const fmt = (m: number) => (m >= 1000 ? t('nearmiss.unit.km', { n: num(m / 1000, 1) }) : t('nearmiss.unit.m', { n: num(m, 0) }));
  if (range < bands[0]) return t('nearmiss.band.under', { d: fmt(bands[0]) });
  for (let i = 1; i < bands.length; i++) if (range < bands[i]) return t('nearmiss.band.between', { a: bands[i - 1] >= 1000 ? num(bands[i - 1] / 1000, 0) : num(bands[i - 1], 0), b: fmt(bands[i]) });
  return t('nearmiss.band.over', { d: fmt(bands[bands.length - 1]) });
}

/** Index of the band (0..bands.length), for ordering; -1 when not known. */
export function bandIndex(range: number | null, bands: readonly number[]): number {
  if (range === null) return -1;
  for (let i = 0; i < bands.length; i++) if (range < bands[i]) return i;
  return bands.length;
}

/** The misses grouped (biggest first; distance bands near to far), each with its summary. Groups under `min` misses are left out. */
export function groupMisses(set: NearMissSet, misses: readonly NearMiss[], by: GroupBy, bySituation = true, min = 3): MissGroup[] {
  const groups = new Map<string, NearMiss[]>();
  const keyOf = (m: NearMiss): string => {
    switch (by) {
      case 'weapon':
        return m.ammo ? `${m.weapon || '?'} (${m.ammo})` : m.weapon || '?';
      case 'band':
        return String(bandIndex(m.range, set.limits.bands));
      case 'shooter':
        return m.shooter || '?';
      case 'vehicle':
        return m.vehicle || m.victim || '?';
      case 'kind':
        return m.kind;
    }
  };
  for (const m of misses) {
    const k = keyOf(m);
    let l = groups.get(k);
    if (!l) groups.set(k, (l = []));
    l.push(m);
  }
  const out: MissGroup[] = [];
  for (const [key, list] of groups) {
    if (list.length < min) continue;
    let label = key;
    if (by === 'band') label = key === '-1' ? t('nearmiss.band.unknown') : bandOf(list.find((m) => m.range !== null)?.range ?? null, set.limits.bands);
    else if (by === 'kind') label = t(`nearmiss.kind.${key}`);
    out.push({ key, label, summary: summarize(set, list, bySituation) });
  }
  if (by === 'band') out.sort((a, b) => Number(a.key) - Number(b.key));
  else out.sort((a, b) => b.summary.shots - a.summary.shots);
  return out;
}

const metres = (v: number): string => (v >= 1000 ? t('nearmiss.unit.km', { n: num(v / 1000, 1) }) : t('nearmiss.unit.m', { n: num(v, v < 10 ? 1 : 0) }));

/**
 * The summary as one plain sentence: "Usually 0.8 m too low", "60 % of the misses land short, usually 12 m in
 * front", with the distance band when given ("..., at over 800 m"). Empty for no misses.
 */
export function sentenceOf(s: MissSummary, band = ''): string {
  if (!s.shots || !s.main) return '';
  const share = Math.round(s.shares[s.main] * 100);
  const d = metres(s.mainMedian);
  let out: string;
  if (s.main === 'short') out = t('nearmiss.say.short', { share, d });
  else if (s.main === 'cover') out = t('nearmiss.say.cover', { share });
  else if (share >= 50) out = t('nearmiss.say.usually', { d, dir: t(`nearmiss.dir.${s.main}`) });
  else out = t('nearmiss.say.mostly', { share, d, dir: t(`nearmiss.dir.${s.main}`) });
  return band ? t('nearmiss.say.atBand', { s: out, band }) : out;
}

/** What the counting covers, said plainly: "Counted up to 10 m: 120 shots in 45 situations." `far`: the range asked for, m. */
export function countedOf(s: MissSummary, far: number): string {
  return t('nearmiss.say.counted', { far: metres(far), shots: s.shots, situations: s.situations });
}

/** The misses that pass a distance range (metres), kind and role filter. */
export function filterMisses(misses: readonly NearMiss[], f: { lo?: number; hi?: number; bystanders?: boolean; kinds?: ReadonlySet<string> }): NearMiss[] {
  const lo = f.lo ?? 0;
  const hi = f.hi ?? Infinity;
  return misses.filter((m) => m.distance >= lo && m.distance <= hi && (f.bystanders !== false || m.role === 'target') && (!f.kinds || f.kinds.has(m.kind)));
}
