/**
 * Rainbow Six Siege for the detector: the converter's table (`r6-replay`:
 * every operator 30-40 times a second with the look vector, kills with
 * headshots, rounds). The look has no pitch in these replays (the vector is
 * level), so aim kinematics read the turn only; the map's walls are not read,
 * so there is no line of sight and the information signals stay quiet. Drones
 * and cameras would make them unfair without the game's own camera feed anyway.
 *
 * - `r6.head`: the share of a player's kills that are headshots, against everyone's.
 */

import type { GameModule, GameRules, MatchInput, Observation, SignalModule } from '../../types';
import { matchFiles, readColumns } from '../common/columns';
import type { GameEnv } from '../common/env';
import { groupMatches } from '../common/group';
import { NUM_COLUMNS, TEXT_COLUMNS, tableMatch } from '../common/table';

const R6_RULES: GameRules = {
  fovDeg: 100,
  vfovDeg: 70,
  lagSec: 0.15,
  memorySec: 4,
  calloutSec: 0.5,
  reactionFloorSec: 0.15,
  head: { up: 0, radius: 0.12 },
  body: { up: -0.4, radius: 0.25 },
  trackIsEye: true,
  // No speed limit: the replay's places are rounded and jitter (bursts of 10-14 m/s over a tenth of a second where a
  // sprint is 6), so on these replays the speed and teleport checks would only find the recording.
};

const KILLS = new WeakMap<MatchInput, { t: number; killer: number; victim: number; head: boolean }[]>();

const head: SignalModule = {
  id: 'r6.head',
  family: 'aim',
  games: ['r6siege'],
  judge: { kind: 'rate', tail: 'high', power: 0.3, cap: 1.2, minBaseline: 150 },
  observe(m) {
    return (KILLS.get(m) ?? []).map((k): Observation => ({ signal: 'r6.head', player: k.killer, target: k.victim, t0: k.t - 2, t1: k.t + 0.5, value: k.head ? 1 : 0, facts: { head: k.head ? 1 : 0 } }));
  },
};

export async function loadR6(files: File[]): Promise<MatchInput> {
  const mf = await matchFiles(files);
  if (!mf) throw new Error('no Siege table');
  const c = await readColumns(mf.table, NUM_COLUMNS, TEXT_COLUMNS);
  const { input, kills } = tableMatch(c, mf.name, { game: 'r6siege', rules: R6_RULES, scale: 1, rate: 30, position: ['position'], kill: ['kill'], shot: ['shot'], eye: 1.6, smooth: 7 });
  input.map = String((mf.manifest?.map as string | undefined) ?? '');
  KILLS.set(input, kills);
  return input;
}

export function r6Module(_env?: GameEnv): GameModule {
  return { game: 'r6siege', matches: (files) => groupMatches(files, 'r6'), load: loadR6, signals: [head] };
}
