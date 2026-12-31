/**
 * Influences: what helped or hindered a unit's shooting or casting, over a span of the match - an upgrade fitted before
 * the battle, a signal flag, a consumable running, a gunner knocked out, crouching, being flashed, a hero's slow.
 *
 * One shape for every game. Converters write `event = "influence"` rows (the row format: docs/influences.md); games whose
 * files already hold such spans in rows of their own (Dota and Deadlock `modifier` / `status` rows) are turned into the
 * same shape by an adapter registered here, so the files the user already has work without a second conversion.
 *
 * Nothing here is guessed: a span is only what a file says or what follows from it plus the game's own values. A size
 * the game does not give stays absent.
 */

import type { Dataset } from '../state/types';

/** +1 helps, -1 hinders, 0 the game does not say which (crouched, leaning) or it does both. */
export type InfluenceEffect = -1 | 0 | 1;

/** One thing an influence changes, with its size in the game's own numbers where known. */
export interface InfluenceChange {
  /** `spread`, `sigma`, `reload`, `range`, `aimTime`, `recoil`, `sway`, `castRange`, `damageTaken` ... (docs/influences.md). '' unknown. */
  what: string;
  /** The game multiplies by this (0.93 = 7 % smaller). */
  factor?: number;
  /** The game adds this (sigma +0.1), in `unit`. */
  add?: number;
  unit?: string;
}

export interface InfluenceSpan {
  /** The dataset row the span was read from (its first row, for adapters joining an on and an off row). */
  row: number;
  session: number;
  /**
   * The later sessions it also holds in, when the sessions are the rounds of one match and the span runs to the match's
   * end (items fitted once, written with round 1): the rounds of the same match only, never another match's.
   */
  sessions?: readonly number[];
  /** The unit it acts on: the row's person as the table names it, and its track. */
  unit: string;
  person: number;
  /** Stable id: the game's own (`PCM027_ConcealmentMeasures_Mod_I`, `modifier_lich_frostnova_slow`) or a shared one (`crouched`). */
  id: string;
  /** The game's own English name, for display when the id has no translation. */
  name: string;
  /** `upgrade`, `skill`, `signal`, `consumable`, `instruction`, `equipment`, `damage`, `crew`, `movement`, `stance`, `scope`, `recoil`, `status`, `load`. */
  kind: string;
  effect: InfluenceEffect;
  /** Effect 0 because its rows help one thing and hinder another (else 0 is: the recording does not say which). */
  mixed?: boolean;
  /** Seconds on the dataset's clock. `to` null: still on when the unit died or the file ended. */
  from: number;
  to: number | null;
  /** Who or what caused it ('' the unit's own), and that causer's slot or entity ('' no player). */
  by: string;
  bySlot: string;
  /** `own`: it changes this unit's own shots; `incoming`: shots fired at this unit (WoWs Concealment System Mod 1). */
  on: 'own' | 'incoming';
  /** `recorded` the file says it; `worked` recorded state plus the game's own values. */
  source: 'recorded' | 'worked';
  /** Where the size comes from: `recorded`, `game-files`, `developer` (direction only), '' no size. */
  sizeSource: '' | 'recorded' | 'game-files' | 'developer';
  /** Strength where it changes during the span (stamina 0-1, stacks), in `levelUnit`; or the column carrying it per frame. */
  level: number | null;
  levelUnit: string;
  levelColumn: string;
  changes: InfluenceChange[];
  /** Racing: lap time it cost (+) or gained (-) over the span; null when nobody can say. `simulated`: a lap simulation. */
  seconds?: number | null;
  secondsSource?: '' | 'simulated';
}

/**
 * Makes the spans of one dataset from rows it already holds. Returns null when the dataset has none of its rows, and
 * undefined while it is still working them out (a slice a frame, columns still loading): the view asks again on a
 * later frame and keeps nothing from an undefined. The view asks while it draws, never inside a load.
 *
 * An adapter returns the same array while nothing changed and a new one when it did (sizes from a catalogue that
 * arrived later): the view compares by identity and rebuilds only then.
 */
export type InfluenceAdapter = (dataset: Dataset) => readonly InfluenceSpan[] | null | undefined;

const adapters = new Map<string, InfluenceAdapter>();

/**
 * Registers an adapter under a name (a game id, or `rows` for the built-in `event = "influence"` reader). A second
 * registration under the same name replaces the first, so a module reloaded in development does not count twice.
 */
export function registerInfluenceSource(name: string, adapter: InfluenceAdapter): void {
  adapters.set(name, adapter);
}

/** Every registered adapter, in registration order. */
export function influenceSources(): readonly [string, InfluenceAdapter][] {
  return [...adapters.entries()];
}
