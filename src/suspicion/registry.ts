/**
 * The games and signals the detector knows. A game module registers itself
 * here (`registerGame`); generic signals run for every game whose input has
 * what they need, a game's own signals only for it.
 */

import { cs2Game } from './games/cs2';
import { otherGames, viewerEnv } from './games';
import { AIM_SIGNALS } from './signals/aim';
import { INFO_SIGNALS } from './signals/info';
import { MOVE_SIGNALS } from './signals/move';
import { TIMING_SIGNALS } from './signals/timing';
import type { GameModule, SignalModule } from './types';

const games = new Map<string, GameModule>();

export function registerGame(g: GameModule): void {
  games.set(g.game, g);
}

export function allGames(): GameModule[] {
  return [...games.values()];
}

export function gameOf(id: string): GameModule | undefined {
  return games.get(id);
}

export const GENERIC_SIGNALS: SignalModule[] = [...AIM_SIGNALS, ...INFO_SIGNALS, ...MOVE_SIGNALS, ...TIMING_SIGNALS];

/** Every signal that runs for a game. */
export function signalsFor(game: string): SignalModule[] {
  const g = games.get(game);
  return [...GENERIC_SIGNALS.filter((s) => s.games === '*' || s.games.includes(game)), ...(g?.signals ?? [])];
}

/** Every signal of every game, by id (the scorer's lookup). */
export function signalById(id: string): SignalModule | undefined {
  for (const s of GENERIC_SIGNALS) if (s.id === id) return s;
  for (const g of games.values()) for (const s of g.signals) if (s.id === id) return s;
  return undefined;
}

registerGame(cs2Game);
for (const g of otherGames(viewerEnv())) registerGame(g);
