/**
 * Into the replay at a situation: the match's round played alone, the
 * playhead a little before the moment and paused, the camera in the player's
 * own eyes (or, without their track, over the place), and the situation drawn
 * in 3D (`lines.ts`). Works when the match is part of the loaded data; else
 * says so.
 */

import { roundSession } from '../match/focus';
import { matchesOf } from '../match/matches';
import { ANY_MATCH, matchOfRow } from '../data/matchRows';
import { toWorld } from '../match/objectives';
import type { Engine } from '../render/engine';
import { useRaceStore } from '../state/raceStore';
import { useReplayStore } from '../state/replayStore';
import { useStore } from '../state/store';
import type { Dataset } from '../state/types';
import { unitsOf } from '../ui/replay/units';
import { selectAndFollow } from '../ui/replay/ReplayOverlay';
import { tablePoint, type ExplainResult } from './explain';
import { situationLines, useSuspicionLines } from './lines';

/** Lead-in before the moment (s). */
const LEAD = 1.5;

/** Whether `long` has `short` in it as a whole word: "m1" is not in "m10". */
function hasName(long: string, short: string): boolean {
  const i = long.indexOf(short);
  return short.length > 0 && i >= 0 && !/[\p{L}\p{N}]/u.test(`${long[i - 1] ?? ''}${long[i + short.length] ?? ''}`);
}

/**
 * Which of the loaded rows are of a match, by the names of its files without their endings (its table's, its
 * container's): its number as the rows have it (`matchOfRow`), `ANY_MATCH` where the data is that match alone, null
 * where it is not loaded. Its rows name it as the files do, or by the id at the end of their names.
 */
export function matchIn(ds: Dataset, names: readonly string[]): number | null {
  const { entries } = matchesOf(ds);
  const of = entries.find((e) => names.includes(e.id) || (!!e.file && names.includes(e.file))) ?? entries.find((e) => names.some((n) => (e.id.length > 3 && hasName(n, e.id)) || hasName(e.id, n)));
  if (of) return entries.length > 1 ? of.index : ANY_MATCH;
  return !entries.some((e) => e.file) && names.some((n) => hasName(ds.name, n)) ? ANY_MATCH : null;
}

/** The loaded data's row of this player in this round of this match nearest to match time t, or -1. */
export function rowFor(ds: Dataset, match: string, round: number | null, player: string, t: number, container?: string): number {
  if (!ds.time || !ds.personId) return -1;
  const origin = ds.timeOrigin ?? 0;
  const sess = round !== null && ds.sessionLabels ? ds.sessionLabels.indexOf(roundSession(match, round)) : -1;
  // Another match loaded has the same player at that second too: that is not the moment.
  const only = sess >= 0 ? ANY_MATCH : matchIn(ds, container ? [match, container] : [match]);
  if (only === null) return -1;
  const person = ds.personLabels.indexOf(player);
  if (person < 0) return -1;
  let best = -1;
  let bestD = Infinity;
  for (let r = 0; r < ds.count; r++) {
    if (ds.personId[r] !== person) continue;
    if (sess >= 0 && ds.sessionId && ds.sessionId[r] !== sess) continue;
    if (only !== ANY_MATCH && matchOfRow(ds, r) !== only) continue;
    const d = Math.abs(ds.time[r] + origin - t);
    if (d < bestD) [best, bestD] = [r, d];
  }
  return bestD < 5 ? best : -1;
}

let timer = 0;

/**
 * Go to the moment. Returns false when the match is not in the loaded data (the caller offers to load it).
 */
export function watch(engine: Engine | null, q: { match: string; container?: string; round: number | null; player: string; t0: number; clock0?: number; explain: ExplainResult | null; view: 'eyes' | 'above' }): boolean {
  const st = useStore.getState();
  const ds = st.dataset;
  if (!ds) return false;
  // The moment on the table's own clock.
  const at = q.t0 + (q.clock0 ?? 0);
  const row = rowFor(ds, q.match, q.round, q.player, at, q.container);
  if (row < 0) return false;
  clearTimeout(timer);
  const go = () => {
    const s = useStore.getState();
    const d = s.dataset;
    if (!d?.time) return;
    const r = d === ds ? row : rowFor(d, q.match, q.round, q.player, at, q.container);
    if (r < 0) return;
    const session = d.sessionId ? d.sessionId[r] : -1;
    if (session >= 0 && s.team.session !== session) s.patchTeam({ session });
    s.patchTimeline({ mode: 'play' });
    s.setPlaying(false);
    s.seek(Math.max(0, at - LEAD - (d.timeOrigin ?? 0)));
    const p = d.personId ? d.personId[r] : -1;
    const index = unitsOf(d);
    const u = p >= 0 ? index.units[index.personUnit[p]] : undefined;
    const replay = useReplayStore.getState();
    if (u && q.view === 'eyes') {
      if (replay.followMode !== 'cockpit') replay.patchSaved({ followMode: 'cockpit' });
      selectAndFollow(u, p);
    } else {
      replay.stopFollow();
      if (engine && q.explain?.samples.length) {
        // From above and behind the player, looking over the place where it happened.
        const a = q.explain.samples[0].eye;
        const b = q.explain.samples[q.explain.samples.length - 1].target ?? a;
        const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
        const c = toWorld(tablePoint(q.explain, mid), d.axes);
        const span = Math.hypot(a[0] - b[0], a[1] - b[1]) * q.explain.unitScale * (d.axes?.scale || 1);
        engine.frameAround(c[0], c[1], c[2], Math.max(span * 0.9, 10 * q.explain.unitScale * (d.axes?.scale || 1)));
      }
    }
    if (q.explain) useSuspicionLines.getState().set(situationLines(q.explain, d.axes));
    engine?.invalidate(2);
  };
  const race = useRaceStore.getState();
  if (race.tab !== 'match' || st.mode !== 'team') {
    if (race.tab !== 'match') race.setTab('match');
    else st.setMode('team');
    timer = window.setTimeout(go, 150);
    return true;
  }
  go();
  return true;
}

export function clearSituationLines(engine: Engine | null): void {
  useSuspicionLines.getState().set(null);
  engine?.invalidate(2);
}
