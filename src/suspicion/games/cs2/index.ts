/**
 * Counter-Strike 2 for the suspicious-play detector: which picked files are
 * CS2 matches with a `view` sidecar, how to read one, and the CS2-only
 * signals.
 */

import { isSidecar } from '../../../data/filePick';
import { sidecarOf } from '../../../data/container';
import type { GameModule } from '../../types';
import { CS2_RULES, readCs2, type Cs2Extra } from './read';
import { cs2MoreSignals } from './more';
import { cs2Signals } from './signals';


/** `<stem>.view.parquet` -> `<stem>`. */
export function viewStem(name: string): string | null {
  const m = /^(.*)\.view\.(parquet|pq)$/i.exec(name);
  return m ? m[1] : null;
}

export const cs2Game: GameModule = {
  game: 'cs2',
  async matches(files) {
    // A match is its view sidecar with its table beside it (loose, or a container's table of the same stem).
    const tables = new Map<string, File>();
    const docs = new Map<string, File>();
    const views: [string, File][] = [];
    for (const f of files) {
      const v = viewStem(f.name);
      if (v) views.push([v, f]);
      else if (/\.match\.json$/i.test(f.name)) docs.set(f.name.replace(/\.match\.json$/i, ''), f);
      else if (/\.parquet$/i.test(f.name) && !isSidecar(f.name)) tables.set(f.name.replace(/\.parquet$/i, ''), f);
    }
    // Tables out of a container carry their view sidecar inside it (1.5.0 and later).
    for (const [stem, table] of tables) {
      if (views.some(([v]) => v === stem)) continue;
      const inside = await sidecarOf(table, 'view').catch(() => null);
      if (inside) views.push([stem, inside]);
    }
    const out: File[][] = [];
    for (const [stem, view] of views) {
      const table = tables.get(stem);
      if (!table) continue;
      const doc = docs.get(stem);
      out.push(doc ? [table, view, doc] : [table, view]);
    }
    return out;
  },
  async load(files) {
    const [table, view, doc] = files;
    const { input, extra } = await readCs2({ table, view, doc });
    input.rules = { ...CS2_RULES, maxGroundSpeed: 300 * 0.0254, maxStep: 1.5 };
    input.gameData = extra;
    return input;
  },
  signals: [...cs2Signals((m) => m.gameData as Cs2Extra | undefined), ...cs2MoreSignals((m) => m.gameData as Cs2Extra | undefined)],
};
