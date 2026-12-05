/**
 * How many of the loaded data's units are drawn as a game model (a model
 * pack's, `modelpack.ts`) under the unit models chosen now, for the panels
 * that say so (`ui/panels/UnitModels.tsx`): each unit by its first row, as
 * the replay works out its figure (`FigureReplay.kindOf`).
 */

import type { Dataset } from '../state/types';
import { personRows } from '../data/flight';
import { modelPackIndexStamp } from './figurepack';
import { modelChoiceStamp, modelGameOf } from './modelChoice';
import { FigureReplay } from './replay';

export interface ModelUse {
  /** Units with a figure (vehicles, people), and of them those drawn as a game model. */
  units: number;
  models: number;
}

const memo = new WeakMap<Dataset, { key: string; use: ModelUse }>();

export function modelUse(d: Dataset): ModelUse {
  const key = `${modelChoiceStamp()}|${modelPackIndexStamp()}`;
  const had = memo.get(d);
  if (had?.key === key) return had.use;
  const use: ModelUse = { units: 0, models: 0 };
  const fr = new FigureReplay();
  const pr = d.personId && fr.knowsTypes(d) ? personRows(d) : null;
  if (pr) {
    for (let p = 0; p + 1 < pr.start.length; p++) {
      if (pr.start[p + 1] <= pr.start[p]) continue;
      const kind = fr.kindOf(d, pr.rows[pr.start[p]]);
      if (!kind) continue;
      use.units++;
      if (modelGameOf(kind)) use.models++;
    }
  }
  memo.set(d, { key, use });
  return use;
}
