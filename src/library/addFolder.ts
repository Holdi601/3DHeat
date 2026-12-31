/**
 * A folder given to the Library, and what became of it: added, not there, or
 * with nothing in it that the Library knows - the last was never said
 * (2026-12-31: "looking at it now", and then nothing happened any more).
 */

import { t } from '../i18n';
import { toast } from '../ui/shell/kit';
import { lib } from './api';

/** How often, and how many times, the look is asked about. */
export const ASK = { ms: 1500, times: 400 };

/** Why a folder was not taken, in the page's language; the server's own words for a reason not known here. */
export function whyNotAdded(message: string, path: string): string {
  return /^not a folder/.test(message) ? t('library.add.notThere', { path }) : message;
}

/** Adds a folder; false where it was not taken (and it was said why). */
export async function addFolder(path: string, watch: boolean): Promise<boolean> {
  const p = path.trim();
  if (!p) return false;
  try {
    const { id } = await lib.addRoot(p, watch);
    toast(t('library.add.added'), 'good');
    void tellEmpty(id, p, watch);
    return true;
  } catch (e) {
    toast(whyNotAdded((e as Error).message, p), 'bad', 8000);
    return false;
  }
}

/** Waits for the first look into the folder, and says so where it found nothing. */
export async function tellEmpty(id: number, path: string, watch: boolean): Promise<void> {
  for (let i = 0; i < ASK.times; i++) {
    await new Promise((go) => setTimeout(go, ASK.ms));
    const root = await lib
      .roots()
      .then((all) => all.find((x) => x.id === id))
      .catch(() => undefined);
    if (!root) return;
    if (root.lastScan === null) continue;
    if (!root.items) toast(t(watch ? 'library.add.nothingYet' : 'library.add.nothing', { path }), 'warn', 12_000);
    return;
  }
}
