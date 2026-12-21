/**
 * Matches that belong together: the same map, mode and type (the words of the
 * converters' file names, whatever a file itself is called). One click opens a
 * whole group, a mode with its types mixed, or everything of a map, as one load.
 */

import { t } from '../i18n';
import { confirmDialog, toast } from '../ui/shell/kit';
import { lib, type Filter, type Group } from './api';
import { size } from './games';
import { openItems } from './open';
import { useLibrary } from './store';

/** What opens as it is: a replay opens as its match, which is in the group itself. */
const OPENS = ['match', 'recording'];

/** More bytes than this at once are asked about first. */
const BIG = 4 * 2 ** 30;

/** The filter of one group within `f`: every field of the group exact, an unknown one as "none". */
export function groupFilter(f: Filter, g: Pick<Group, 'game' | 'map'> & Partial<Pick<Group, 'mode' | 'type'>>): Filter {
  const out: Filter = { ...f, game: [g.game ?? ''], map: [g.map ?? ''] };
  if (g.mode !== undefined) out.mode = [g.mode ?? ''];
  if (g.type !== undefined) out.type = [g.type ?? ''];
  return out;
}

/** The matches of one mode of a map, one group for each type. */
export interface ModeGroups {
  mode: string | null;
  count: number;
  bytes: number;
  seconds: number;
  groups: Group[];
}

export interface MapGroups {
  game: string | null;
  map: string | null;
  count: number;
  bytes: number;
  seconds: number;
  modes: ModeGroups[];
}

/** The groups under their map and mode, in the order given. */
export function byMap(groups: Group[]): MapGroups[] {
  const out: MapGroups[] = [];
  for (const g of groups) {
    let m = out[out.length - 1];
    if (!m || m.game !== g.game || m.map !== g.map) out.push((m = { game: g.game, map: g.map, count: 0, bytes: 0, seconds: 0, modes: [] }));
    let mode = m.modes[m.modes.length - 1];
    if (!mode || mode.mode !== g.mode) m.modes.push((mode = { mode: g.mode, count: 0, bytes: 0, seconds: 0, groups: [] }));
    for (const x of [m, mode]) {
      x.count += g.count;
      x.bytes += g.bytes;
      x.seconds += g.seconds;
    }
    mode.groups.push(g);
  }
  return out;
}

/** Opens everything of a filter that opens as it is, as one load and as a heat map. */
export async function openTogether(f: Filter): Promise<void> {
  try {
    const { groups } = await lib.groups(f);
    const n = groups.reduce((a, g) => a + g.count, 0);
    if (!n) {
      toast(t('library.group.none'), 'info', 5000);
      return;
    }
    // One map name in two games (a Normandy of each): they are not laid over each other, the user picks one.
    if (new Set(groups.map((g) => g.game)).size > 1) {
      const s = useLibrary.getState();
      s.set({ view: 'items' });
      s.setLayout('groups');
      s.setFilter(f);
      toast(t('library.group.games'), 'info', 5000);
      return;
    }
    const bytes = groups.reduce((a, g) => a + g.bytes, 0);
    if (bytes > BIG && !(await confirmDialog(t('library.group.big', { count: n, size: size(bytes) })))) return;
    const kind = f.kind?.length ? f.kind.filter((k) => OPENS.includes(k)) : OPENS;
    const { ids } = await lib.ids({ ...f, kind, missing: false }, 'started', false);
    await openItems(ids, 'heat');
  } catch (e) {
    toast((e as Error).message, 'bad', 5000);
  }
}
