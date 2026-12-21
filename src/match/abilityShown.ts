/**
 * What of the heroes' abilities is on show at a moment: from when to when, its place, its area, its target. Pure
 * numbers, drawn by whoever draws (`ui/replay`, the engine), the same in both layouts and on every render path.
 *
 * An area is only given where the ability's own radius is known AND the table names the place. A place without a
 * known radius is a mark; an ability without a place is its name over the hero.
 */

import type { Use, UseKind } from './abilityUses';

/** An ability's numbers from the game's catalogue; a list is one a level. */
export interface AbilityFacts {
  name?: string;
  radius?: number | number[];
  duration?: number | number[];
  channelTime?: number | number[];
}

/** The numbers a catalogue entry holds for an ability; null: it is not catalogued. */
export function factsOf(item: { name: string; numbers?: Record<string, number | number[]> } | undefined): AbilityFacts | null {
  if (!item) return null;
  const n = item.numbers ?? {};
  return { name: item.name, radius: n.radius, duration: n.duration, channelTime: n.channelTime };
}

export interface Shown {
  use: Use;
  name: string;
  phase: 'start' | 'cast' | 'channel';
  /** 0..1 through what is shown. */
  progress: number;
  /** The game's radius in the data's units; null: not known, no circle. */
  radius: number | null;
  /** Whether the length shown is the game's own number, or only long enough to be read. */
  lengthKnown: boolean;
}

/** An ability whose length no one says stays readable this long, seconds. */
export const READ_S = 1.5;
/** Nothing is shown for longer than this after its cast. */
export const LONGEST_S = 30;
/** Jumps and dashes are left out unless asked for: in one Deadlock match they are 8,744 of 10,102 rows. */
export const SHOWN_KINDS: ReadonlySet<UseKind> = new Set(['ability', 'item']);

/** The number at a level (1 = first); a level past the list takes its last. Null: none, or not above 0. */
export function atLevel(v: number | number[] | undefined, level: number): number | null {
  const n = Array.isArray(v) ? v[Math.min(Math.max(level, 1), v.length) - 1] : v;
  return n !== undefined && Number.isFinite(n) && n > 0 ? n : null;
}

/** When the persons `mine` says yes to used an ability (jumps and dashes left out), in time order: the timeline's marks. */
export function useTimes(uses: readonly Use[], mine: (person: number) => boolean, kinds: ReadonlySet<UseKind> = SHOWN_KINDS): { time: number; row: number }[] {
  return uses.filter((u) => kinds.has(u.kind) && mine(u.person)).map((u) => ({ time: u.time, row: u.row }));
}

/** The uses on show at `t`, oldest first. `uses` in time order. */
export function shownAt(uses: readonly Use[], t: number, facts: (ability: string) => AbilityFacts | null, kinds: ReadonlySet<UseKind> = SHOWN_KINDS): Shown[] {
  let lo = 0;
  let hi = uses.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (uses[m].time < t - LONGEST_S) lo = m + 1;
    else hi = m;
  }
  const out: Shown[] = [];
  // An order lies at most 3 s before its cast (`abilityUses`), a panel's beginning at most `LONGEST_S` (`siegeUses`).
  for (let i = lo; i < uses.length && uses[i].time <= t + LONGEST_S; i++) {
    const use = uses[i];
    if (!kinds.has(use.kind)) continue;
    const f = facts(use.ability);
    const at = { use, name: (f?.name || use.ability.replace(/_/g, ' ')) + (use.unsure ? ' ?' : ''), radius: use.at || use.placeRow >= 0 ? atLevel(f?.radius, use.level) : null };
    if (t < use.time) {
      if (use.start === null || t < use.start) continue;
      out.push({ ...at, phase: 'start', progress: (t - use.start) / (use.time - use.start), lengthKnown: true });
      continue;
    }
    const channel = atLevel(f?.channelTime, use.level);
    const length = channel ?? atLevel(f?.duration, use.level);
    const seconds = Math.min(LONGEST_S, Math.max(length ?? 0, READ_S));
    if (t - use.time >= seconds) continue;
    out.push({ ...at, phase: channel !== null && t - use.time < channel ? 'channel' : 'cast', progress: (t - use.time) / seconds, lengthKnown: length !== null });
  }
  return out;
}
