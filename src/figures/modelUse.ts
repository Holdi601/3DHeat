/**
 * How many of the loaded data's units are drawn as a game model (a model
 * pack's, `modelpack.ts`) under the unit models chosen now, for the panels
 * that say so (`ui/panels/UnitModels.tsx`): each unit by its first row, as
 * the replay works out its figure (`FigureReplay.kindOf`). Of those, how many
 * are the data's own game's models and how many another game's (a vehicle the
 * game's pack lacks, drawn with the same vehicle from another pack), so the
 * panel never passes a borrowed model off as the game's own.
 */

import { drop as dropPart, missing as missingPart } from '../load/register';
import { t } from '../i18n';
import type { Dataset } from '../state/types';
import { personRows } from '../data/flight';
import { modelPackIndexStamp } from './figurepack';
import { modelChoiceStamp, modelGameOf } from './modelChoice';
import { FigureReplay } from './replay';

export interface ModelUse {
  /** Units with a figure (vehicles, people), and of them those drawn as a game model. */
  units: number;
  models: number;
  /** Of `models`, those of another game's pack than `game` (all of them when no game is given). */
  borrowed: number;
}

const memo = new WeakMap<Dataset, { key: string; use: ModelUse }>();

/** `game`: the data's own game (`catalogSelection.dataPackGame`), whose models are not counted as borrowed. */
export function modelUse(d: Dataset, game: string | null = null): ModelUse {
  const key = `${modelChoiceStamp()}|${modelPackIndexStamp()}|${game ?? ''}`;
  const had = memo.get(d);
  if (had?.key === key) return had.use;
  const use: ModelUse = { units: 0, models: 0, borrowed: 0 };
  const fr = new FigureReplay();
  const pr = d.personId && fr.namesUnits(d) ? personRows(d) : null;
  if (pr) {
    for (let p = 0; p + 1 < pr.start.length; p++) {
      if (pr.start[p + 1] <= pr.start[p]) continue;
      const kind = fr.kindOf(d, pr.rows[pr.start[p]]);
      if (!kind) continue;
      use.units++;
      const g = modelGameOf(kind);
      if (!g) continue;
      use.models++;
      if (g !== game) use.borrowed++;
    }
  }
  memo.set(d, { key, use });
  // Units drawn as simple figures for want of a model on this PC: said in the load line (load/register.ts).
  if (use.units > use.models) missingPart('units-simple', 'figures', t('load.why.unitsSimple', { count: use.units - use.models }));
  else dropPart('units-simple');
  return use;
}
