/**
 * How a split pyramid's channels are drawn in the heat modes that tell groups
 * apart (Stage 6): a pyramid split by the group column has one channel per
 * group, and the rows' rules apply to each channel as to each row of that
 * group - hidden groups weigh 0, the difference signs them (+1 / -1, times
 * each side's scale), team colours carry the group's Oklab a, b and L as the
 * splat does (render/colors.ts `teamFieldLab`).
 *
 * A channel's group is the dataset's group of the same label; with tiles alone
 * (no rows loaded) the channel's place in the list is its group id.
 *
 * The difference split by another column (a text column's values, a numeric
 * column's ranges) draws from a pyramid split by that column: each channel
 * signed as the rows of its value or range are (`columnSplitSigns`), the
 * other channel's rows on neither side.
 */

import type { SplitRule } from '../../state/types';
import { TEAM_LIGHTNESS, teamFieldLab } from '../colors';
import { noteSideNames } from '../../data/sideColours';
import type { ChannelWeights } from './tileFormat';

export interface ChannelRules {
  /** The pyramid's channel names (the split column's values). */
  names: readonly string[];
  /** The loaded rows' group labels, or null when tiles are drawn alone. */
  groups: readonly string[] | null;
  mode: string;
  /** Per group: +1, -1 or 0 (frameSignTables); null draws every group, unsigned. */
  teamSign: Int8Array | null;
  /**
   * The group lists of the difference's sides: used when there is no group table (tiles alone);
   * both empty splits the named channels as the store's default does (first half +, rest -).
   */
  positive: readonly number[];
  negative: readonly number[];
  visibility: Readonly<Record<number, boolean>>;
  /** The difference's split: 0 by group (the one tiles can follow). */
  splitMode: number;
  splitScale: readonly [number, number];
  teamColors: boolean;
  /** The last channel holds the rows of no listed group (`PyramidInfo.otherChannel`). */
  other?: boolean;
  /**
   * The difference as a rate map (render/rateMap.ts): the channels weighed into the three sums
   * the rows' pass writes - (R, P, S) = (either side, the + side, either side again; the pass
   * squares its kernel for S) - unscaled by the sides' scales.
   */
  rate?: boolean;
  /**
   * The difference split by a column the pyramid is split by: each channel's side (+1, -1, 0),
   * `columnSplitSigns`. Takes the place of the group sides.
   */
  columnSigns?: Int8Array | null;
}

/** What a pyramid's channels split (`PyramidInfo`): the column, and its ranges when numeric. */
export interface ChannelSplit {
  names: readonly string[];
  other?: boolean;
  splitColumn?: string;
  splitRanges?: readonly (readonly [number, number])[];
}

/** A range as the rows' split reads it: ends in order, finite (`filterTables.ts` `normaliseRange`). */
export function orderedRange(r: readonly [number, number]): [number, number] {
  const a = Number.isFinite(r[0]) ? r[0] : 0;
  const b = Number.isFinite(r[1]) ? r[1] : 0;
  return a <= b ? [a, b] : [b, a];
}

/**
 * Each channel's side in a difference split by a column (`SplitRule` categories or range) of a
 * pyramid split by that column, as the rows' split signs the rows of each value or range (an
 * unlisted value on neither side); null when the pyramid's channels are not of that split. A
 * category rule's values are `rule.labels` (heat from tiles alone: the pyramid's names), else
 * `categories` (the loaded rows' values of the column).
 */
export function columnSplitSigns(rule: SplitRule, p: ChannelSplit, categories: readonly string[] | null): Int8Array | null {
  if (rule.kind === 'teams' || !p.splitColumn || p.splitColumn !== rule.column) return null;
  const n = p.names.length;
  const named = p.other ? n - 1 : n;
  const out = new Int8Array(n);
  if (rule.kind === 'range') {
    const r = p.splitRanges ?? [];
    const pos = orderedRange(rule.positive);
    const neg = orderedRange(rule.negative);
    if (r.length !== 2 || named !== 2 || r[0][0] !== pos[0] || r[0][1] !== pos[1] || r[1][0] !== neg[0] || r[1][1] !== neg[1]) return null;
    out[0] = 1;
    out[1] = -1;
    return out;
  }
  if (p.splitRanges && p.splitRanges.length > 0) return null;
  const labels = rule.labels ?? categories;
  if (!labels) return null;
  const pos = new Set(rule.positive.map((i) => labels[i]));
  const neg = new Set(rule.negative.map((i) => labels[i]));
  for (let c = 0; c < named; c++) out[c] = pos.has(p.names[c]) ? 1 : neg.has(p.names[c]) ? -1 : 0;
  return out;
}

/** The other channel's colour in team colours: no hue, the team circle's lightness. */
const OTHER_LAB: [number, number, number] = [TEAM_LIGHTNESS, 0, 0];

/** Each channel's side in the difference (+1, -1, 0), unscaled; null when not a difference by group of a split pyramid. */
export function tileSides(r: ChannelRules): Int8Array | null {
  const n = r.names.length;
  if (n < 2 || r.mode !== 'heat-difference') return null;
  if (r.columnSigns) return r.columnSigns.length === n ? r.columnSigns : null;
  if (r.splitMode !== 0) return null;
  const w = tileChannelWeights({ ...r, teamColors: false, rate: false, splitScale: [1, 1] });
  return w ? Int8Array.from(w.w, (v) => Math.sign(v)) : null;
}

/** The weights for these rules, or null when the plain sum is what the rows would draw. */
export function tileChannelWeights(r: ChannelRules): ChannelWeights | null {
  const n = r.names.length;
  if (n < 2) return null;
  if (r.mode === 'heat-difference' && r.columnSigns) {
    const s = r.columnSigns;
    if (s.length !== n) return null;
    if (r.rate) {
      const w = new Float32Array(n * 4);
      s.forEach((v, c) => w.set([v !== 0 ? 1 : 0, v > 0 ? 1 : 0, v !== 0 ? 1 : 0, 0], c * 4));
      return { components: 4, w, rate: true, key: `rate:${Array.from(s).join(',')}` };
    }
    const w = Float32Array.from(s, (v) => (v > 0 ? r.splitScale[0] : v < 0 ? -r.splitScale[1] : 0));
    return { components: 1, w, key: `1:${Array.from(w, (v) => v.toPrecision(6)).join(',')}` };
  }
  const difference = r.mode === 'heat-difference' && r.splitMode === 0;
  if (r.rate && difference) {
    const sides = tileSides(r);
    if (!sides) return null;
    const w = new Float32Array(n * 4);
    sides.forEach((s, c) => w.set([s !== 0 ? 1 : 0, s > 0 ? 1 : 0, s !== 0 ? 1 : 0, 0], c * 4));
    return { components: 4, w, rate: true, key: `rate:${Array.from(sides).join(',')}` };
  }
  const components = r.teamColors ? 4 : 1;
  const named = r.other ? n - 1 : n;
  const count = r.groups ? r.groups.length : named;
  // Tiles alone: the channels are the teams, but for the last one of a pyramid with an other channel.
  const groups = r.groups ?? r.names;
  if (r.teamColors && !r.groups) noteSideNames(r.names);
  const w = new Float32Array(n * components);
  let plain = !r.teamColors;
  for (let c = 0; c < n; c++) {
    // The other channel's rows belong to no group the rows name (or to one past the split's channels).
    const id = c >= named ? -1 : r.groups ? r.groups.indexOf(r.names[c]) : c;
    let sign: number;
    if (id < 0) sign = difference ? 0 : 1;
    else if (r.teamSign) sign = id < r.teamSign.length ? r.teamSign[id] : 1;
    else if (difference && r.positive.length + r.negative.length === 0) sign = id < Math.max(1, Math.ceil(named / 2)) ? 1 : -1;
    else if (difference) sign = r.positive.includes(id) ? 1 : r.negative.includes(id) ? -1 : 0;
    else sign = r.visibility[id] === false ? 0 : 1;
    if (difference && !r.teamSign && r.visibility[id] === false) sign = 0;
    if (difference) sign *= sign > 0 ? r.splitScale[0] : r.splitScale[1];
    if (sign !== 1) plain = false;
    if (components === 1) {
      w[c] = sign;
      continue;
    }
    const [L, a, b] = id < 0 ? OTHER_LAB : teamFieldLab(id, groups, count);
    w.set([sign, sign * a, sign * b, sign * L], c * 4);
  }
  if (plain) return null;
  return {
    components,
    w,
    key: `${components}:${Array.from(w, (v) => v.toPrecision(6)).join(',')}`,
  };
}
