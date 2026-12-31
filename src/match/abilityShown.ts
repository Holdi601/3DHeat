/**
 * What of the heroes' abilities is on show at a moment: from when to when, its place, its area, its target. Pure
 * numbers, drawn by whoever draws (`ui/replay`, the engine), the same in both layouts and on every render path.
 *
 * An area is only given where the ability's own radius is known AND the table names the place. A place without a
 * known radius is a mark; an ability without a place is its name over the hero.
 */

import { atLevel, radiusAt, type AbilityArea } from './abilityArea';
import type { Use, UseKind } from './abilityUses';

export { atLevel };

/** An ability's numbers from the game's catalogue; a list is one a level. */
export interface AbilityFacts {
  name?: string;
  radius?: number | number[];
  duration?: number | number[];
  channelTime?: number | number[];
  castRange?: number | number[];
  /** Seconds after it went off until its area strikes. */
  delay?: number | number[];
  /** The ground it covers, where the game's files say its shape. */
  area?: AbilityArea;
}

/** The numbers a catalogue entry holds for an ability; null: it is not catalogued. */
export function factsOf(item: { name: string; numbers?: Record<string, number | number[]>; area?: AbilityArea; noTarget?: boolean } | undefined): AbilityFacts | null {
  if (!item) return null;
  const n = item.numbers ?? {};
  // A catalogue without shapes has radii: round the point aimed at, round the hero where it is cast at nothing.
  const area = item.area ?? (n.radius !== undefined ? { shape: 'circle' as const, at: item.noTarget ? ('self' as const) : ('point' as const), radius: n.radius } : undefined);
  return { name: item.name, radius: n.radius, duration: n.duration, channelTime: n.channelTime, castRange: n.castRange, delay: n.delay, ...(area ? { area } : {}) };
}

export interface Shown {
  use: Use;
  name: string;
  phase: 'start' | 'cast' | 'channel';
  /** 0..1 through what is shown. */
  progress: number;
  /** The game's radius now, in the game's units; null: not known, or the table names no place for it. */
  radius: number | null;
  /** The ground it covers; null: its shape is not known. */
  area: AbilityArea | null;
  /** How far it can be cast, in the game's units; null: not known, or no such limit. */
  range: number | null;
  /** Seconds since it went off (below 0: still being cast). */
  since: number;
  /** Whether the length shown is the game's own number, or only long enough to be read. */
  lengthKnown: boolean;
}

/** An ability whose length no one says stays readable this long, seconds. */
export const READ_S = 1.5;
/** Nothing is shown for longer than this after its cast. */
export const LONGEST_S = 30;
/** Jumps and dashes are left out unless asked for: in one Deadlock match they are 8,744 of 10,102 rows. */
export const SHOWN_KINDS: ReadonlySet<UseKind> = new Set(['ability', 'item']);

/** When the persons `mine` says yes to used an ability (jumps and dashes left out), in time order: the timeline's marks. */
export function useTimes(uses: readonly Use[], mine: (person: number) => boolean, kinds: ReadonlySet<UseKind> = SHOWN_KINDS): { time: number; row: number }[] {
  return uses.filter((u) => kinds.has(u.kind) && mine(u.person)).map((u) => ({ time: u.time, row: u.row }));
}

/**
 * An ability the catalogue does not name, readable: the game's id without what every id has in front of it
 * (`citadel_ability_melee` is Melee), each word written large.
 */
export function wordsOfId(id: string): string {
  const bare = id.replace(/^(citadel_)?(ability|item|upgrade|modifier)_(?=\w)/i, '');
  return bare.replace(/_+/g, ' ').trim().replace(/(^|\s)\p{Ll}/gu, (c) => c.toUpperCase());
}

/**
 * What an ability is called. A catalogue without a word for one says its id again (`Citadel Ability Dash`): that is
 * read as an id; the second part of an ability (`..._trigger`) goes by the name of the ability.
 */
export function abilityName(id: string, facts: (ability: string) => AbilityFacts | null): string {
  const said = facts(id)?.name;
  if (said && said.toLowerCase().replace(/ /g, '_') !== id.toLowerCase()) return said;
  const whole = id.replace(/_trigger$/i, '');
  return whole === id ? wordsOfId(id) : abilityName(whole, facts);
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
    const at = { use, name: abilityName(use.ability, facts) + (use.unsure ? ' ?' : ''), radius: use.at || use.placeRow >= 0 ? (f?.area ? radiusAt(f.area, use.level, t - use.time) : atLevel(f?.radius, use.level)) : null, area: f?.area ?? null, range: atLevel(f?.castRange, use.level), since: t - use.time };
    if (t < use.time) {
      if (use.start === null || t < use.start) continue;
      out.push({ ...at, phase: 'start', progress: (t - use.start) / (use.time - use.start), lengthKnown: true });
      continue;
    }
    // Held for as long as it was recorded; the game's own length only where no end is.
    const channel = use.until !== undefined ? use.until - use.time : atLevel(f?.channelTime, use.level);
    const length = channel ?? (((atLevel(f?.duration, use.level) ?? 0) + (atLevel(f?.delay, use.level) ?? 0)) || null);
    const seconds = Math.min(LONGEST_S, Math.max(length ?? 0, READ_S));
    if (t - use.time >= seconds) continue;
    out.push({ ...at, phase: channel !== null && t - use.time < channel ? 'channel' : 'cast', progress: (t - use.time) / seconds, lengthKnown: length !== null });
  }
  return out;
}
