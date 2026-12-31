/**
 * Which picked files are one game's matches: `.3dheat` containers by their
 * manifest's `game`, loose tables by their footer's hints (`game`, `kind`)
 * together with their sidecars (`<stem>.<role>.parquet`) and match document.
 */

import { openContainer } from '../../../data/container';
import { tableHints } from './columns';

/** The names a game goes by in manifests and table hints. */
const NAMES: Record<string, RegExp> = {
  warthunder: /^(warthunder|war thunder|warthunder-replay)$/i,
  dcs: /^(dcs|dcs world|acmi|tacview)$/i,
  il2: /^(il2|il-2|il-2 sturmovik)$/i,
  squad: /^(squad|squad-demo)$/i,
  dota: /^(dota|dota2|dota 2|dota-replay)$/i,
  valorant: /^(valorant|vct)$/i,
  wows: /^(wows|world of warships|wows-replay)$/i,
  wot: /^(wot|world of tanks|wot-replay)$/i,
  r6: /^(r6|r6siege|rainbow six siege|r6-replay)$/i,
};

export function isGame(name: unknown, game: string): boolean {
  return typeof name === 'string' && !!NAMES[game]?.test(name.trim());
}

/** Groups `files` into this game's matches: one entry per container, or per loose table with its sidecars. */
export async function groupMatches(files: File[], game: string, accept?: (hints: Record<string, unknown> | null, manifest: Record<string, unknown> | null) => boolean): Promise<File[][]> {
  const out: File[][] = [];
  const tables = files.filter((f) => /\.parquet$/i.test(f.name));
  const stem = (f: File) => f.name.replace(/\.parquet$/i, '');
  for (const f of files) {
    if (/\.3dheat$/i.test(f.name)) {
      try {
        const c = await openContainer(f);
        const m = c.manifest as unknown as Record<string, unknown>;
        if (isGame(m.game, game) || accept?.(null, m)) out.push([f]);
      } catch {
        // Not a container this viewer reads: not this game's.
      }
    }
  }
  for (const f of tables) {
    const s = stem(f);
    // A sidecar (`<stem>.<role>`) goes with its table.
    if (tables.some((g) => g !== f && s.startsWith(stem(g) + '.'))) continue;
    let hints: Record<string, unknown> | null = null;
    try {
      hints = await tableHints(f);
    } catch {
      continue;
    }
    if (!(isGame(hints?.game, game) || isGame(hints?.kind, game) || accept?.(hints, null))) continue;
    const side = tables.filter((g) => g !== f && stem(g).startsWith(s + '.'));
    const doc = files.filter((g) => g.name.toLowerCase() === `${s.toLowerCase()}.match.json`);
    out.push([f, ...side, ...doc]);
  }
  return out;
}
