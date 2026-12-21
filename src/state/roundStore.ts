/**
 * How rounds are played (`match/roundPlay.ts`): the round played where a
 * match's rounds are stretches of one session (Siege; where each round is a
 * session, as CS2's, the session played says it), what happens at a round's
 * end, whether its preparation is skipped, and what the time bar spans. The
 * three choices are kept for the next visit.
 */

import { create } from 'zustand';

/** At a round's end: on to the next one, the same again, or stop. */
export type RoundEnd = 'next' | 'repeat' | 'stop';
export const ROUND_ENDS: readonly RoundEnd[] = ['next', 'repeat', 'stop'];

export interface RoundState {
  /** The round played, by its number in the match; null while none was chosen, and for data whose rounds are sessions. */
  round: number | null;
  end: RoundEnd;
  /** Start at the action: without CS2's freeze time or Siege's drone phase. */
  skip: boolean;
  /** The time bar spans the whole match instead of the round. */
  whole: boolean;
  patch: (p: Partial<Pick<RoundState, 'round' | 'end' | 'skip' | 'whole'>>) => void;
}

const KEY = 'heat3d.rounds';

/** The choices kept, each checked; what is missing or odd is the default: the full round, then the next. */
export function parseRoundChoices(text: string | null): Pick<RoundState, 'end' | 'skip' | 'whole'> {
  let v: Record<string, unknown> = {};
  try {
    const o: unknown = JSON.parse(text ?? 'null');
    if (o && typeof o === 'object') v = o as Record<string, unknown>;
  } catch {
    // Not what was kept: the defaults.
  }
  return { end: ROUND_ENDS.includes(v.end as RoundEnd) ? (v.end as RoundEnd) : 'next', skip: v.skip === true, whole: v.whole === true };
}

function kept(): Pick<RoundState, 'end' | 'skip' | 'whole'> {
  try {
    return parseRoundChoices(localStorage.getItem(KEY));
  } catch {
    return parseRoundChoices(null);
  }
}

export const useRoundStore = create<RoundState>((set, get) => ({
  round: null,
  ...kept(),
  patch: (p) => {
    set(p);
    if (!('end' in p || 'skip' in p || 'whole' in p)) return;
    const { end, skip, whole } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ end, skip, whole }));
    } catch {
      // Blocked storage: the choice lasts this session only.
    }
  },
}));
