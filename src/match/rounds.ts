/**
 * The rounds of a match, where the data's sessions are its rounds (CS2's
 * `roundId` "<match> #NN", Rainbow Six Siege's rounds): which rounds belong to
 * the match being played, which one is played now, and the one before or
 * after it. The replay plays one round at a time; the round picker
 * (ui/match/RoundPicker.tsx) and its keys step through them with this.
 */

import type { Dataset } from '../state/types';

export interface Round {
  /** The session index of the round. */
  session: number;
  /** Its number in the match, from 1. */
  number: number;
  /** The match it is of: the label before " #NN", '' where the labels name no match. */
  match: string;
}

/** A round's session label: "<match> #12", "<match> round 12", "<match>_r12". */
const ROUND_LABEL = /^(.*?)(?:\s*#\s*|(?:^|[\s_:-]+)round[\s_-]*|_r)(\d+)$/i;

/** A session column that holds rounds by its name. */
const ROUND_COLUMN = /round/i;

const cache = new WeakMap<object, Round[] | null>();

/**
 * Every round of the data, by session, or null when the sessions are not
 * rounds. Kept per dataset's session labels.
 */
export function roundsOf(d: Pick<Dataset, 'sessionLabels' | 'roleColumns' | 'sessionId'>): Round[] | null {
  const labels = d.sessionLabels;
  if (!d.sessionId || labels.length < 1) return null;
  const hit = cache.get(labels);
  if (hit !== undefined) return hit;
  const parsed = labels.map((l) => ROUND_LABEL.exec(l.trim()));
  const byColumn = ROUND_COLUMN.test(d.roleColumns?.session ?? '');
  let out: Round[] | null = null;
  if (parsed.every(Boolean)) out = parsed.map((m, session) => ({ session, number: Number(m![2]), match: m![1] }));
  else if (byColumn) {
    // Rounds by the column's name, labels of no pattern: numbered as the data lists them.
    out = labels.map((l, session) => ({ session, number: Number.isFinite(Number(l)) && l.trim() !== '' ? Number(l) : session + 1, match: '' }));
  }
  cache.set(labels, out);
  return out;
}

/** Whether the data's sessions are rounds of matches. */
export function sessionsAreRounds(d: Pick<Dataset, 'sessionLabels' | 'roleColumns' | 'sessionId'>): boolean {
  return roundsOf(d) !== null;
}

/**
 * The rounds of the match the session `session` is of, in round order; the
 * first match's where no round is played (`session` -1).
 */
export function matchRounds(rounds: Round[], session: number): Round[] {
  if (!rounds.length) return [];
  const now = rounds.find((r) => r.session === session) ?? rounds[0];
  return rounds.filter((r) => r.match === now.match).sort((a, b) => a.number - b.number || a.session - b.session);
}

/**
 * The round `step` rounds on from the one played (back for a negative step),
 * within its match; null past the first or the last. With none played, the
 * first round going forward and the last going back.
 */
export function stepRound(rounds: Round[], session: number, step: number): Round | null {
  const list = matchRounds(rounds, session);
  if (!list.length) return null;
  const i = list.findIndex((r) => r.session === session);
  if (i < 0) return step >= 0 ? list[0] : list[list.length - 1];
  return list[i + step] ?? null;
}
