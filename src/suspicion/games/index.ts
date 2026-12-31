/**
 * The detector's games beside Counter-Strike 2, each with its own signals
 * (vehicle ballistics, flight envelopes, fog of war...) on top of the generic
 * aim, information and movement ones. `otherGames(env)` hands them over with
 * what they may read beside the replay (the level, the weapon catalogue, the
 * model pack: `common/env.ts`); in the viewer that is the viewer's own server,
 * `viewerEnv()`.
 */

import type { GameModule } from '../types';
import { acmiModule } from './acmi';
import { browserEnv, type GameEnv } from './common/env';
import { dotaModule } from './dota';
import { r6Module } from './r6';
import { squadModule } from './squad';
import { shipsModule, tanksModule } from './volleys';
import { valorantModule } from './valorant';
import { warThunderModule } from './warthunder';

export type { GameEnv } from './common/env';

export function otherGames(env?: GameEnv): GameModule[] {
  return [warThunderModule(env), acmiModule(env, 'dcs'), acmiModule(env, 'il2'), dotaModule(env), valorantModule(env), r6Module(env), squadModule(env), shipsModule(env), tanksModule(env)];
}

/** The viewer's servers as the environment, from a page or a worker; none where there is no location. */
export function viewerEnv(): GameEnv | undefined {
  const loc = (globalThis as { location?: { origin?: string } }).location;
  return loc?.origin && /^https?:/.test(loc.origin) ? browserEnv(loc.origin) : undefined;
}
