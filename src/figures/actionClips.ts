/**
 * Which clip a hero's doing is drawn in at a moment, how far into it, and how much of it shows: the ability's own
 * cast, held, released and ended clips, strikes, stuns. `clipWords.ts` mixes it over standing and running. Of the
 * moment alone, so it is the same after a jump, paused, slowed down and backwards.
 *
 * A clip's own moment (`eventAt`: the hook leaves the hand) falls on the recorded one. Where the recording says when
 * the cast began, the clip runs from there at the speed that fits, as the game plays it; else it starts its own
 * length earlier.
 */

import type { BakedClip, PoseSet } from './clipFigure';

/** An action a figure has a clip for, going off at `time`; `until`: it lasts to there (a state, a channel). */
export interface ClipAction {
  /** Which match it is of, where several are loaded (`data/matchRows.ts`). */
  match?: number;
  kind: 'stun' | 'attack' | 'cast' | 'channel';
  time: number;
  until?: number;
  ability?: string;
  /** When it began, recorded. */
  from?: number;
  /** When it was broken off before it went off. */
  stopped?: number;
  /** An ability that stays on to here: its own clip for that (`active:`), if it has one. */
  active?: number;
}

export interface ActionPose {
  clip: BakedClip;
  /** Seconds into the clip, and whether it goes round and round. */
  at: number;
  loops: boolean;
  /** How much of it shows, 0 to 1. */
  share: number;
}

/** Seconds an action comes in and goes out over. */
export const IN_S = 0.12;
export const OUT_S = 0.2;
/** A clip is played no slower and no faster than this to fit a recorded cast: beyond, it is another movement. */
const RATE = [0.3, 4] as const;

const ease = (x: number) => {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
};

const has = (s: PoseSet, name: string): BakedClip | null => (Object.hasOwn(s.clips, name) ? s.clips[name] : null);
const first = (s: PoseSet, names: readonly string[]): BakedClip | null => {
  for (const n of names) {
    const c = has(s, n);
    if (c) return c;
  }
  return null;
};

/** One stretch of an action in one clip: from when to when, and where in the clip it starts and how fast it runs. */
interface Part {
  clip: BakedClip;
  from: number;
  to: number;
  start: number;
  rate: number;
  loops: boolean;
}

/** A clip whose moment falls on `time`, begun at `from` where that is recorded. */
function timed(clip: BakedClip, x: ClipAction): Part {
  const event = clip.eventAt ?? 0;
  const took = x.from === undefined ? NaN : x.time - x.from;
  if (took > 0 && event > 0) {
    const rate = Math.min(RATE[1], Math.max(RATE[0], event / took));
    // A cast far longer than its clip's: it starts late enough to end right.
    const from = x.time - event / rate;
    return { clip, from: Math.max(from, x.from!), to: from + clip.seconds / rate, start: (Math.max(from, x.from!) - from) * rate, rate, loops: false };
  }
  return { clip, from: x.time - event, to: x.time - event + clip.seconds, start: 0, rate: 1, loops: false };
}

/** The clips of one action in the order they play; empty: the figure has none for it. */
function partsOf(set: PoseSet, x: ClipAction): Part[] {
  if (x.kind === 'stun') {
    const clip = has(set, 'stun');
    return clip && x.until! > x.time ? [{ clip, from: x.time, to: x.until!, start: 0, rate: 1, loops: clip.loop || x.until! - x.time > clip.seconds }] : [];
  }
  if (x.kind === 'attack') {
    const clip = has(set, 'attack');
    return clip ? [cut(timed(clip, x), x)] : [];
  }
  const id = x.ability ?? '';
  const out: Part[] = [];
  const cast = has(set, `cast:${id}`);
  const held = x.kind === 'channel' && x.until! > x.time ? first(set, [`channel:${id}`, 'channel']) : null;
  const release = has(set, `release:${id}`);
  // A general cast stands in only where the ability has nothing of its own at all.
  const lead = cast ?? (held || release || has(set, `active:${id}`) ? null : has(set, 'cast'));
  if (lead) out.push(cut(timed(lead, x), x));
  if (x.stopped !== undefined) return out;
  if (release) out.push({ clip: release, from: x.time, to: x.time + release.seconds, start: 0, rate: 1, loops: false });
  let end = x.time;
  if (x.kind === 'channel' && x.until! > x.time) {
    end = x.until!;
    if (held) out.push({ clip: held, from: x.time, to: end, start: 0, rate: 1, loops: held.loop || end - x.time > held.seconds });
    // No clip of its own to hold it in: its cast's last pose, held.
    else if (lead) out.push({ clip: lead, from: x.time, to: end, start: lead.eventAt ?? 0, rate: 1, loops: false });
  }
  const active = has(set, `active:${id}`);
  if (active && (x.active ?? 0) > end) {
    out.push({ clip: active, from: end, to: x.active!, start: 0, rate: 1, loops: active.loop || x.active! - end > active.seconds });
    end = x.active!;
  }
  const over = has(set, `end:${id}`);
  if (over && end > x.time) out.push({ clip: over, from: end, to: end + over.seconds, start: 0, rate: 1, loops: false });
  return out;
}

const cut = (p: Part, x: ClipAction): Part => (x.stopped === undefined ? p : { ...p, to: Math.min(p.to, x.stopped + OUT_S) });

/** What of a figure's doing shows at `t`: the latest of what outranks the rest (a stun, then an ability, then a strike); null: nothing it has a clip for. */
export function actionPose(set: PoseSet, actions: readonly ClipAction[], t: number): ActionPose | null {
  let rank = 0;
  let out: ActionPose | null = null;
  for (const x of actions) {
    const r = x.kind === 'stun' ? 3 : x.kind === 'attack' ? 1 : 2;
    if (r < rank) continue;
    const parts = partsOf(set, x);
    // The last that has begun: a release takes over from the cast.
    let k = -1;
    for (const [i, p] of parts.entries()) if (t >= p.from && t <= p.to) k = i;
    if (k < 0) continue;
    const p = parts[k];
    const span = p.to - p.from;
    // Between two clips of one action nothing of standing shows through.
    const before = parts.some((q, i) => i !== k && q.from < p.from && q.to >= p.from - 0.05);
    const after = parts.some((q, i) => i !== k && q.from <= p.to + 0.05 && q.to > p.to);
    const came = before ? 1 : ease((t - p.from) / Math.min(IN_S, span / 2));
    const goes = after ? 1 : ease((p.to - t) / Math.min(OUT_S, span / 2));
    rank = r;
    out = { clip: p.clip, at: p.start + (t - p.from) * p.rate, loops: p.loops, share: Math.min(came, goes) };
  }
  return out;
}
