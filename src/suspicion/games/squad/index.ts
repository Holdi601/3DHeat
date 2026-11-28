/**
 * Squad for the detector: the converter's table (`squad-demo`: soldiers up to
 * 8 times a second with their body's turn and the view's pitch, shots with
 * their way, deaths). No map geometry is read and Squad shows no enemy
 * markers, so the information signals have no line of sight to work with;
 * the generic aim and movement ones run on the soldiers (on foot: a sprint is
 * about 6 m/s; vehicles are rows of their own and are not judged). Bots (`bot <id>`) are left out.
 */

import type { GameModule, GameRules, MatchInput } from '../../types';
import { matchFiles, readColumns } from '../common/columns';
import type { GameEnv } from '../common/env';
import { groupMatches } from '../common/group';
import { NUM_COLUMNS, TEXT_COLUMNS, tableMatch } from '../common/table';

const SQUAD_RULES: GameRules = {
  fovDeg: 100,
  vfovDeg: 70,
  lagSec: 0.25,
  memorySec: 8,
  calloutSec: 1.5,
  reactionFloorSec: 0.2,
  head: { up: 1.6, radius: 0.13 },
  body: { up: 1.2, radius: 0.3 },
  trackIsEye: false,
  maxGroundSpeed: 8,
  maxStep: 12,
};

export async function loadSquad(files: File[]): Promise<MatchInput> {
  const mf = await matchFiles(files);
  if (!mf) throw new Error('no Squad table');
  const c = await readColumns(mf.table, NUM_COLUMNS, TEXT_COLUMNS);
  // Unreal centimetres; the table's pitch is the view's, its yaw the body's.
  const { input } = tableMatch(c, mf.name, { game: 'squad', rules: SQUAD_RULES, scale: 0.01, rate: 8, position: ['position'], kill: ['death', 'wounded'], shot: ['fire'], eye: 1.6, notPlayer: /^bot \d+$/i });
  return input;
}

export function squadModule(_env?: GameEnv): GameModule {
  return { game: 'squad', matches: (files) => groupMatches(files, 'squad'), load: loadSquad, signals: [] };
}
