/**
 * Playing a match round by round: which round is on, the stretch of time it
 * plays, what comes at its end, and going to another one. A round change moves
 * the session (where rounds are sessions) and the playhead and nothing else:
 * the camera, the unit followed, the speed and play or pause stay.
 *
 * In a multiplayer session everyone plays from one line of time
 * (`session/viewSync.ts`). At a round's end each viewer moves that line by the
 * same amount - the gap to the next round's start, or the preparation skipped -
 * so all are in the next round at the same moment without a word sent
 * (`ViewSync.carry`).
 */

import { playbackRange } from '../data/sessions';
import { playbackDriver } from '../state/playbackDriver';
import { useMatchStore } from '../state/matchStore';
import { useRoundStore, type RoundEnd } from '../state/roundStore';
import { useStore } from '../state/store';
import type { Dataset, ViewMode } from '../state/types';
import { roundAt, roundPlanReady, type RoundInfo, type RoundMatch, type RoundPlan } from './roundInfo';

/** Where a round starts to play: at its action when the preparation is skipped. */
export function roundBegin(r: Pick<RoundInfo, 'start' | 'live'>, skip: boolean): number {
  return skip ? r.live : r.start;
}

/** The match whose rounds are shown: the one the session played is (in), else the first. */
export function matchPlayed(plan: RoundPlan, session: number): RoundMatch {
  const r = plan.rounds.find((x) => x.session === session);
  return (r && plan.matches.find((m) => m.id === r.match)) ?? plan.matches[0];
}

/** The round on now, or null for none: every session at once, or (rounds inside a session) none chosen yet. */
export function roundPlayed(plan: RoundPlan, session: number, number: number | null): RoundInfo | null {
  if (plan.ownSessions) return plan.rounds.find((r) => r.session === session) ?? null;
  // One match without a session picked is that match.
  if (session < 0 && plan.matches.length > 1) return null;
  const m = matchPlayed(plan, session);
  const id = m.rounds.find((x) => plan.rounds[x].number === number);
  return id === undefined ? null : plan.rounds[id];
}

/** The round `step` rounds on in the same match, null past its ends. With none on: the first, or the last going back. */
export function roundStep(plan: RoundPlan, m: RoundMatch, now: RoundInfo | null, step: number): RoundInfo | null {
  const i = now ? m.rounds.indexOf(now.id) : step > 0 ? -1 : m.rounds.length;
  const id = m.rounds[i + step];
  return id === undefined ? null : plan.rounds[id];
}

/**
 * What plays when the time `t` has run out of round `now`: a round and the
 * time in it, or null to stop. The time over the end is kept, so a slow frame
 * or a fast speed loses nothing, and every viewer of a session moves by the
 * same amount. Where the next round follows without a gap, nothing moves.
 */
export function afterRound(plan: RoundPlan, m: RoundMatch, now: RoundInfo, t: number, back: boolean, end: RoundEnd, skip: boolean): { round: RoundInfo; time: number } | null {
  if (end === 'stop') return null;
  let r = now;
  let at = t;
  // More than one round at once only at hundreds of times the speed.
  for (let n = 0; n <= m.rounds.length; n++) {
    const begin = roundBegin(r, skip);
    if (back ? at >= begin : at <= r.end) return { round: r, time: Math.min(r.end, Math.max(r.start, at)) };
    const over = back ? begin - at : at - r.end;
    const to = end === 'repeat' ? r : roundStep(plan, m, r, back ? -1 : 1);
    if (!to) return null;
    const from = roundBegin(to, skip);
    if (back) at = to !== r && at <= to.end && at >= from ? at : to.end - over;
    // Already on the next one's stretch (no gap, or a line moved on by another viewer): the time stays.
    else at = to !== r && at >= from && at <= to.end ? at : from + over;
    // A round shorter than the time over it: its start, rather than round and round.
    if (to === r && over > r.end - from) at = back ? r.end : from;
    r = to;
  }
  return { round: r, time: back ? r.end : roundBegin(r, skip) };
}

/** The rounds of the data played now, once they are worked out. */
export function roundsNow(): { d: Dataset; plan: RoundPlan; match: RoundMatch; round: RoundInfo | null } | null {
  const s = useStore.getState();
  const plan = roundPlanReady(s.dataset);
  if (!s.dataset || !plan) return null;
  return { d: s.dataset, plan, match: matchPlayed(plan, s.team.session), round: roundPlayed(plan, s.team.session, useRoundStore.getState().round) };
}

/**
 * The stretch the figure replay plays: the round on, where the data has
 * rounds; else the session's or the data's (`playbackRange`). Asked each frame.
 */
export function playedRange(d: Dataset | null, mode: ViewMode, session: number): [number, number] {
  if (mode === 'team' && d) {
    const plan = roundPlanReady(d);
    const r = plan && roundPlayed(plan, session, useRoundStore.getState().round);
    if (r && r.end > r.start) return [r.start, r.end];
  }
  return playbackRange(d, mode, session);
}

/** Where playing the range again starts: the round's action where its preparation is skipped, else the range's start. */
export function rangeStart(d: Dataset | null, mode: ViewMode, session: number, range: readonly number[]): number {
  const { round, skip } = useRoundStore.getState();
  const plan = skip && mode === 'team' && d ? roundPlanReady(d) : null;
  return (plan ? roundPlayed(plan, session, round)?.live : undefined) ?? range[0];
}

/** Whether a round is on: what comes at its end is then the round choice, not the timeline's Loop. */
export function roundOn(d: Dataset | null, mode: ViewMode, session: number): boolean {
  const plan = mode === 'team' && d ? roundPlanReady(d) : null;
  return !!plan && !!roundPlayed(plan, session, useRoundStore.getState().round);
}

/** Makes `r` the round on, without moving the time. */
export function setRound(plan: RoundPlan, r: RoundInfo): void {
  const s = useStore.getState();
  if (r.session >= 0 && s.team.session !== r.session) s.patchTeam({ session: r.session });
  const number = plan.ownSessions ? null : r.number;
  if (useRoundStore.getState().round !== number) useRoundStore.getState().patch({ round: number });
  // The scoreboard's round detail follows the round played, where the match's summary is loaded.
  const ms = useMatchStore.getState();
  if (ms.round !== r.number && ms.docs.some((doc) => doc.match === r.match && doc.rounds.some((x) => x.number === r.number))) ms.setRound(r.number);
}

/** Plays round `r` from its start (its action's, with the preparation skipped). */
export function goToRound(plan: RoundPlan, r: RoundInfo): void {
  setRound(plan, r);
  const s = useStore.getState();
  // "All" shows no time to go to.
  if (s.timeline.mode === 'all') s.patchTimeline({ mode: 'play' });
  s.seek(roundBegin(r, useRoundStore.getState().skip));
}

/** A round on or back in the match played; false when there is none that way. */
export function stepPlayedRound(step: number): boolean {
  const now = roundsNow();
  const to = now && roundStep(now.plan, now.match, now.round, step);
  if (!to) return false;
  goToRound(now.plan, to);
  return true;
}

/** The round on once more, from its start, playing. False when none is on. */
export function replayRound(): boolean {
  const now = roundsNow();
  if (!now?.round) return false;
  goToRound(now.plan, now.round);
  const s = useStore.getState();
  s.patchTimeline({ mode: 'play', reverse: false });
  s.setPlaying(true);
  return true;
}

/** Whether to start at the action; the round on goes there (or back to its start) when it is before the action. */
export function setSkip(skip: boolean): void {
  useRoundStore.getState().patch({ skip });
  const now = roundsNow();
  if (!now?.round || !(now.round.live > now.round.start)) return;
  const at = playheadNow();
  if (skip ? at < now.round.live : true) useStore.getState().seek(roundBegin(now.round, skip));
}

/** The engine's playhead, the store's while there is no engine (tests). */
let playheadNow: () => number = () => useStore.getState().timeline.playhead;
export function readPlayhead(read: () => number): void {
  playheadNow = read;
}

/**
 * The round follows the time: sought from elsewhere (an event, a note, a
 * bookmark, the whole-match bar, another viewer of the session), the round of
 * the same match that time is in is on. Runs with every seek, before anything
 * reads the range.
 */
export function followSeek(): void {
  followTime(useStore.getState().timeline.playhead);
}

function followTime(t: number): void {
  const s = useStore.getState();
  const d = s.dataset;
  if (s.mode !== 'team' || !d) return;
  const plan = roundPlanReady(d);
  if (!plan) return;
  const session = s.team.session;
  const number = useRoundStore.getState().round;
  const now = roundPlayed(plan, session, number);
  if (now ? t >= now.start && t <= now.end : session < 0 && plan.matches.length > 1) return;
  if (!now && plan.ownSessions) return;
  const m = matchPlayed(plan, session);
  const id = roundAt(plan, m.rounds, t);
  if (id >= 0 && plan.rounds[id] !== now) setRound(plan, plan.rounds[id]);
}

/** Where the time stood as the figure replay opened, while its rounds are worked out: the frames until then hold it in the first. */
let opened: number | null = null;

/**
 * The figure replay opens where the time stands: in the round of that moment. Told when it opens and when the
 * rounds are worked out, whichever is later.
 */
export function openRounds(): void {
  const s = useStore.getState();
  if (s.mode !== 'team') return;
  const t = opened ?? playheadNow();
  if (!s.dataset || !roundPlanReady(s.dataset)) {
    opened = t;
    return;
  }
  opened = null;
  followTime(t);
  const round = roundsNow()?.round;
  // A session's clock says the time itself.
  if (!round || (playbackDriver.session && s.timeline.playing)) return;
  const at = t < round.start || t >= round.end ? roundBegin(round, useRoundStore.getState().skip) : t;
  if (at !== playheadNow()) useStore.getState().seek(at);
}

useStore.subscribe((s, was) => {
  if (s.dataset !== was.dataset || s.mode !== 'team') opened = null;
  if (s.timeline.seekNonce !== was.timeline.seekNonce) {
    opened = null;
    followSeek();
  } else if (s.mode === 'team' && was.mode !== 'team') openRounds();
});

/** Told around a round's end, when playback goes on in another round (or the same again): `after` how far the time moved. */
let carry: { before: () => void; after: (dt: number) => void } = { before: () => {}, after: () => {} };
export function onRoundCarried(hooks: typeof carry): void {
  carry = hooks;
}

/**
 * A viewer whose page draws no frames (a tab in the background) still passes the rounds' ends with the others: the
 * session's timer asks, with the time its line says. The figures wait for the next frame.
 */
export function passRoundEnd(t: number): void {
  const s = useStore.getState();
  if (!s.timeline.playing || !roundOn(s.dataset, s.mode, s.team.session)) return;
  const [lo, hi] = playedRange(s.dataset, s.mode, s.team.session);
  const back = !!s.timeline.reverse;
  if (back ? t < lo : t > hi) runOutOfRound(s.dataset, s.mode, s.team.session, t, back);
}

/**
 * The time `t` has run out of the round on: the time to play on at, the round
 * changed with it; null to stop, undefined where the data has no rounds. For
 * the engine's frame.
 */
export function runOutOfRound(d: Dataset | null, mode: ViewMode, session: number, t: number, back: boolean): number | null | undefined {
  const plan = mode === 'team' && d ? roundPlanReady(d) : null;
  if (!plan) return undefined;
  const { round, end, skip } = useRoundStore.getState();
  const now = roundPlayed(plan, session, round);
  if (!now) return undefined;
  const next = afterRound(plan, matchPlayed(plan, session), now, t, back, end, skip);
  if (!next) return null;
  carry.before();
  setRound(plan, next.round);
  useStore.getState().seek(next.time);
  carry.after(next.time - t);
  return next.time;
}
