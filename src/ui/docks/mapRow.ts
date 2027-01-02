/**
 * The row "On the map": which kinds of things the players' view draws, each a
 * switch with its word. It holds nothing of its own: every switch is a setting
 * there is already (the names, the trails, the shots...), so the Display page
 * and the row always agree. Which switches there are comes from the loaded
 * rows, never from a list of games: a kind nothing in the data can show is not
 * there at all.
 */

import { eventKindOf, isCanonical } from '../../data/canonical';
import { EFFECTS } from '../../figures/effects';
import { matchIds } from '../../match/together';
import { isOverlay } from '../../match/overlay';
import { useObjectivesStore } from '../../state/objectivesStore';
import { useReplayStore } from '../../state/replayStore';
import { useStore, type TeamSettings } from '../../state/store';
import type { Dataset } from '../../state/types';
import { domainOf, type Domain } from '../replay/kindFields';
import { dropLinesOn } from '../replay/replayData';
import { hasEffectZones } from '../../data/effectZones';
import { hasAbilities } from '../replay/AbilityHeat';
import { hasSiegeUses } from '../../match/siegeUses';

export const ROW_KINDS = ['names', 'trails', 'shots', 'gadgets', 'abilities', 'effects', 'explosions', 'reach', 'sight', 'ranges', 'objectives', 'heights', 'arrows'] as const;
export type RowKind = (typeof ROW_KINDS)[number];

/** The keys of the row (ui/shell/shortcuts.ts); the third is of the sight lines, or of the ranges where there are none. */
export const ROW_KEYS: Partial<Record<RowKind, string>> = { names: 'rowNames', trails: 'rowTrails', shots: 'rowShots', sight: 'rowSight', ranges: 'rowSight', objectives: 'rowObjectives' };

/** Seconds a short trail and a long one are; every length up to the second bound counts as short. */
export const TRAIL_SHORT = 8;
export const TRAIL_LONG = 60;
const SHORT_UP_TO = 20;

/** Tracks looked at for what kinds of units there are. */
const LOOKED_AT = 96;
const domainsIn = new WeakMap<Dataset, Set<Domain>>();

/** What moves in the data: people on foot, vehicles, ships, aircraft. */
export function domainsOf(d: Dataset): Set<Domain> {
  let out = domainsIn.get(d);
  if (out) return out;
  out = new Set();
  const n = d.personLabels.length;
  const step = Math.max(1, Math.ceil(n / LOOKED_AT));
  for (let p = 0; p < n; p += step) out.add(domainOf(d, p));
  domainsIn.set(d, out);
  return out;
}

/**
 * Whose abilities a recording holds: a hero game's ('hero', the switch "Abilities" in the place of "Explosions") or
 * Rainbow Six's ('siege': the operators' gadgets, reinforcements and barricades, on the one switch "Gadgets").
 */
export function abilityGame(d: Dataset | null): 'hero' | 'siege' | null {
  if (!d || !hasAbilities(d)) return null;
  return hasSiegeUses(d) ? 'siege' : 'hero';
}

/** The abilities on or off; Rainbow Six: one switch for what is thrown and what the operators set, as its word "Gadgets" says. */
export const abilitiesPatch = (d: Dataset | null, on: boolean): Partial<TeamSettings> => (abilityGame(d) === 'siege' ? { abilities: on, gadgets: on } : { abilities: on });

const eventWords = (d: Dataset): string[] => d.attrs.filter((a) => a.kind === 'category' && /^events?(.?(type|name))?$/i.test(a.name.trim()) && !isCanonical(a.name)).flatMap((a) => a.categories ?? []);

/** The switches the data has something for, in the row's order. */
export function kindsHeld(d: Dataset, has: { objectives: boolean }): RowKind[] {
  if (!d.personId || !d.time) return [];
  const domains = domainsOf(d);
  const people = domains.has('person');
  const vehicles = ['ground', 'sea', 'air'].some((x) => domains.has(x as Domain));
  const words = eventWords(d);
  const events = new Set(words.map(eventKindOf));
  const some = (...k: Parameters<typeof events.has>[0][]) => k.some((x) => events.has(x));
  const held: Record<RowKind, boolean> = {
    names: true,
    trails: true,
    shots: some('fire', 'launch'),
    gadgets: words.some((w) => w.trim().toLowerCase() in EFFECTS),
    // Of a person nothing explodes; what is thrown is the row's "gadgets".
    explosions: vehicles && some('explosion', 'hit', 'damage', 'kill', 'death', 'destroyed', 'crash', 'launch'),
    reach: hasEffectZones(d),
    sight: people && !!d.yaw,
    ranges: vehicles,
    objectives: has.objectives,
    heights: domains.has('air'),
    arrows: domains.has('air'),
    abilities: false,
    effects: false,
  };
  // The abilities take the place of the explosions (hero games) or of the gadgets (Rainbow Six): the row keeps its length.
  const game = abilityGame(d);
  if (game) {
    held.abilities = true;
    held.effects = true;
    if (game === 'hero') held.explosions = false;
    else held.gadgets = false;
  }
  return ROW_KINDS.filter((k) => held[k]);
}

/** A switch as it stands: on or off, and the word of a kind with more than two states. */
export interface RowState {
  on: boolean;
  word?: 'short' | 'long' | 'one' | 'all';
}

export interface RowSettings {
  team: Pick<TeamSettings, 'trailSeconds' | 'weapons' | 'shots' | 'explosions' | 'gadgets' | 'showLookDirection' | 'abilities' | 'abilityEffects' | 'effectRadius'>;
  names: boolean;
  look: boolean;
  ranges: boolean;
  objectives: boolean;
  heights: boolean;
  arrows: boolean;
  /** Matches that play together: whose explosions are drawn is said then. */
  many: boolean;
  /** All of theirs are drawn, not one match's. */
  allOfThem: boolean;
}

export function stateOf(kind: RowKind, s: RowSettings): RowState {
  switch (kind) {
    case 'names':
      return { on: s.names };
    case 'trails':
      return s.team.trailSeconds > 0 ? { on: true, word: s.team.trailSeconds <= SHORT_UP_TO ? 'short' : 'long' } : { on: false };
    case 'shots':
      return { on: s.team.weapons && s.team.shots };
    case 'gadgets':
      return { on: s.team.gadgets };
    case 'abilities':
      return { on: s.team.abilities !== false };
    // The abilities' effects are a part of them: off with them.
    case 'effects':
      return { on: s.team.abilities !== false && s.team.abilityEffects !== false };
    case 'explosions': {
      const on = s.team.weapons && s.team.explosions;
      return on && s.many ? { on, word: s.allOfThem ? 'all' : 'one' } : { on };
    }
    case 'reach':
      return { on: s.team.effectRadius !== false };
    case 'sight':
      return { on: s.team.showLookDirection && s.look };
    case 'ranges':
      return { on: s.ranges };
    case 'objectives':
      return { on: s.objectives };
    case 'heights':
      return { on: s.heights };
    case 'arrows':
      return { on: s.arrows };
  }
}

/** What the shots, explosions and the one setting over both become when one of the two is switched. */
export function weaponsWith(t: Pick<TeamSettings, 'weapons' | 'shots' | 'explosions'>, p: { shots?: boolean; explosions?: boolean }): Pick<TeamSettings, 'weapons' | 'shots' | 'explosions'> {
  const shots = p.shots ?? (t.weapons && t.shots);
  const explosions = p.explosions ?? (t.weapons && t.explosions);
  // With both off the one over them is; the two are as they were made for when it is on again.
  return shots || explosions ? { weapons: true, shots, explosions } : { weapons: false, shots: true, explosions: true };
}

/** How the switches stand now; `scope`: whose effects the view draws (`Engine.effectsShown`), how many matches play at once. */
export function settingsNow(d: Dataset | null, scope: { scope: number; atOnce: number }): RowSettings {
  const s = useStore.getState();
  const r = useReplayStore.getState();
  return {
    team: s.team,
    names: isOverlay(d) ? r.overlayLabels : r.labels,
    look: r.aids.look !== 'off',
    ranges: r.ranges.on,
    objectives: useObjectivesStore.getState().on,
    heights: !!d && dropLinesOn(d, r.dropLines),
    arrows: r.aids.vectors !== 'off',
    // One match played alone (`team.session`) is all of its own: whose explosions is no question then.
    many: scope.atOnce > 1 && s.team.session < 0,
    allOfThem: scope.scope === -1,
  };
}

/** One step on: off and on, or the next of the states a kind has. */
export function step(kind: RowKind, d: Dataset | null, scope: { scope: number; atOnce: number }): void {
  const now = settingsNow(d, scope);
  const st = stateOf(kind, now);
  const { patchTeam } = useStore.getState();
  const r = useReplayStore.getState();
  switch (kind) {
    case 'names':
      return r.patchSaved(isOverlay(d) ? { overlayLabels: !st.on } : { labels: !st.on });
    case 'trails':
      return patchTeam({ trailSeconds: !st.on ? TRAIL_SHORT : st.word === 'short' ? TRAIL_LONG : 0 });
    case 'shots':
      return patchTeam(weaponsWith(now.team, { shots: !st.on }));
    case 'gadgets':
      return patchTeam({ gadgets: !st.on });
    case 'abilities':
      return patchTeam(abilitiesPatch(d, !st.on));
    case 'effects':
      return patchTeam(st.on ? { abilityEffects: false } : { ...(now.team.abilities === false ? abilitiesPatch(d, true) : {}), abilityEffects: true });
    case 'explosions':
      if (st.word === 'one') return patchTeam({ effects: 'all' });
      if (st.on) return patchTeam(weaponsWith(now.team, { explosions: false }));
      return patchTeam({ ...weaponsWith(now.team, { explosions: true }), ...(now.many ? { effects: 'one' } : {}) });
    case 'reach':
      return patchTeam({ effectRadius: !st.on });
    case 'sight':
      if (st.on) return patchTeam({ showLookDirection: false });
      if (r.aids.look === 'off') r.setAids({ look: 'all' });
      return patchTeam({ showLookDirection: true });
    case 'ranges':
      return r.setRanges({ on: !st.on });
    case 'objectives':
      return useObjectivesStore.getState().setOn(!st.on);
    case 'heights':
      return r.setDropLines(!st.on);
    case 'arrows':
      return r.setAids({ vectors: st.on ? 'off' : 'all' });
  }
}

/** How many matches the data holds, for "all 10 matches". */
export const matchesHeld = (d: Dataset): number => matchIds(d)?.labels.filter((l) => l.trim()).length || 1;
