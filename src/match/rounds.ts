/**
 * The rounds of a match, where the data's sessions are its rounds (CS2's
 * `roundId` "<match> #NN"): each one's number and match, from its label. Also
 * for data whose rounds lie inside a session: `roundInfo.ts`.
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

/** The first round of the match the session `session` is a round of; `session` itself where sessions are no rounds. */
export function firstRound(d: Pick<Dataset, 'sessionLabels' | 'roleColumns' | 'sessionId'>, session: number): number {
  const rounds = roundsOf(d);
  const now = rounds?.[session];
  if (!rounds || !now) return session;
  return rounds.reduce((a, b) => (b.match === now.match && b.number < a.number ? b : a), now).session;
}
