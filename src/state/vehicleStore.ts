/**
 * The vehicle heatmap's settings: which vehicle, which hits (matches,
 * shooters, weapons, a layer), how the heat looks and what is drawn over it,
 * the turntable, and whether the flat sheet is open. What the hits are comes
 * from the loaded dataset (`vehicle/hits.ts`); this is only the choice.
 */

import { create } from 'zustand';
import type { ColourBy } from '../vehicle/scene';
import type { Outcome, VehicleHit } from '../vehicle/hits';

export type VehicleLayer = 'all' | 'kills' | 'modules';

export interface VehicleState {
  /** The vehicle id shown; null picks the most-hit one. */
  vehicle: string | null;
  /** Null: every match, shooter, weapon. */
  matches: string[] | null;
  shooters: string[] | null;
  weapons: string[] | null;
  /** What the hits did; null: all. */
  outcomes: Outcome[] | null;
  layer: VehicleLayer;
  /** Whose place the volumes drawn on the level test: the victim's (default) or the shooter's. */
  areaBy: 'victim' | 'shooter';
  /** How the breakdown groups the hits: by shooter, by weapon (or ability), or by the shooter's vehicle. */
  breakdown: 'shooter' | 'weapon' | 'shooterVehicle';
  colourBy: ColourBy;
  /** The hits as marks on the surface, each where it struck. */
  showPoints: boolean;
  /** The heat the hits make on the surface. */
  showHeat: boolean;
  /** What the heat counts: each hit, or the damage each did. */
  heatBy: 'hits' | 'damage';
  showArrows: boolean;
  /** The hit clicked: its card is open and it is ringed. */
  selected: VehicleHit | null;
  /** The armour plates in place of the surface and its heat, each in one colour by its hits, where a local model pack has them. */
  plates: boolean;
  /** Move the hits to where they lie best on the figure (`vehicle/fit.ts`). */
  fit: boolean;
  /** Gaussian radius, m; 0 is automatic. */
  radius: number;
  /** Stops over the automatic exposure. */
  exposure: number;
  turntable: boolean;
  /** Degrees a second. */
  spin: number;
  sheetOpen: boolean;
  patch: (p: Partial<Omit<VehicleState, 'patch' | 'toggle'>>) => void;
  /** Adds or removes one value of a filter list; a list holding every value is all (null) again. */
  toggle: (list: 'matches' | 'shooters' | 'weapons' | 'outcomes', value: string, all: string[]) => void;
}

/**
 * Moves on when something the tab works out a slice a frame is done (the hits, how far they are moved): the panels
 * read it then. Told after the caller: a panel's own drawing may have done the last slice.
 */
export const useVehicleWork = create<{ version: number }>(() => ({ version: 0 }));
export function vehicleWorkDone(): void {
  queueMicrotask(() => useVehicleWork.setState((s) => ({ version: s.version + 1 })));
}

export const useVehicleStore = create<VehicleState>((set, get) => ({
  vehicle: null,
  matches: null,
  shooters: null,
  weapons: null,
  outcomes: null,
  layer: 'all',
  areaBy: 'victim',
  breakdown: 'shooter',
  colourBy: 'outcome',
  showPoints: true,
  showHeat: true,
  heatBy: 'hits',
  showArrows: false,
  selected: null,
  plates: false,
  fit: true,
  radius: 0,
  exposure: 0,
  turntable: true,
  spin: 12,
  sheetOpen: false,
  patch: (p) => set(p),
  toggle: (list, value, all) => {
    const cur = get()[list];
    const now = new Set(cur ?? all);
    if (now.has(value)) now.delete(value);
    else now.add(value);
    const next = all.filter((v) => now.has(v));
    set({ [list]: next.length === all.length ? null : next } as Partial<VehicleState>);
  },
}));

/**
 * The plate under the pointer (an index into the unit's plates, -1 for none): a store of its own, so the pointer
 * moving over the vehicle re-renders only the plate's card.
 */
export const usePlateHover = create<{ plate: number }>(() => ({ plate: -1 }));
