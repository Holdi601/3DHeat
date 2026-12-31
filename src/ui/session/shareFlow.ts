/**
 * The host sharing several things at once (the panel's ticked items, the
 * loaded level, what the room's members lack): for items of the catalogue
 * folder the one question about game assets (`ShareAgreement.tsx`: what goes
 * out, to whom, the rights), unless the host agreed to them in this session
 * already; for its own data and laps one confirmation (or the panel's tick);
 * a warning per item marked confidential (the local configuration's folders
 * and words, the marker file: the host decides each), and one before anything
 * big. Then each is shared in turn and the room follows.
 */

import { int, t } from '../../i18n';
import { agreeShare, itemBytes, notAgreed, publishData, refreshShareIndex, shareItem, type CatalogEntry } from '../../session/assets';
import { geoFormatOf } from '../../data/geoTracks';
import { loadedData } from '../../session/dataRefs';
import { publishLaps } from '../../session/lapShare';
import { publishRoom } from '../../session/room';
import { shareTurn } from '../../session/shareTurn';
import type { LapTrace } from '../../race/lap';
import { useRaceStore } from '../../state/raceStore';
import { confirmDialog, toast } from '../shell/kit';
import { askAgreement } from './agreement';

/** Above this, the host is warned before it is shared: members fetch it all from this machine. */
export const BIG_SHARE = 512 * 1024 * 1024;

export const sizeText = (n: number) =>
  n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(1)} GiB` : n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MiB` : `${int(Math.max(1, Math.ceil(n / 1024)))} KiB`;

/** What sharing the loaded data sends, for the host's question: how many matches, files and bytes, and that it is nothing else. */
export function dataOut(of = loadedData()): string {
  const size = of.picked.reduce((n, p) => n + p.file.size, 0);
  return `${t('session.share.dataOut', { n: of.matches, files: of.picked.length, size: sizeText(size) })} ${t('session.share.dataAgain')}${of.picked.some((p) => geoFormatOf(p.file.name)) ? ` ${t('session.share.dataHome')}` : ''}`;
}

/** The host's loaded data as it is asked about: only this is shared (`publishData`). */
export interface AskedData {
  name: string;
  size: number;
  of: ReturnType<typeof loadedData>;
}

/** The loaded laps likewise. */
export interface AskedLaps {
  name: string;
  size: number;
  of?: readonly LapTrace[];
}

/**
 * Shares `items` (and the loaded data when `data`, the loaded laps when `laps`), after the warnings.
 * `rightsGiven`: the host ticked "I may share these" for its data already (no
 * extra question). `assetsAgreed`: the items' places the host answered the game
 * assets' notice for in the question it answered (the room's card). Returns how many were shared.
 */
export async function shareEntries(all: CatalogEntry[], opts: { rightsGiven?: boolean; assetsAgreed?: string[]; data?: AskedData | null; laps?: AskedLaps | null } = {}): Promise<number> {
  const data = opts.data ?? null;
  const laps = opts.laps ?? null;
  // The laps the host is asked about, in this session.
  const askedLaps = laps?.of ?? useRaceStore.getState().laps;
  const turn = shareTurn();
  if (!all.length && !data && !laps) return 0;
  const names = [...(data ? [data.name] : []), ...(laps ? [laps.name] : [])];
  let items = all;
  let asked = notAgreed(items);
  if (asked.length && !asked.every((i) => opts.assetsAgreed?.includes(i.path))) {
    const yes = await askAgreement(items);
    if (!yes) return 0;
    items = items.filter((i) => yes.includes(i.path));
    asked = asked.filter((i) => yes.includes(i.path));
  }
  const total = items.reduce((a, i) => a + itemBytes(i), 0) + (data?.size ?? 0) + (laps?.size ?? 0);
  if (names.length && !opts.rightsGiven && !(await confirmDialog(`${t('session.share.rightsConfirmMany', { list: names.join(', ') })}${data ? ` ${dataOut(data.of)}` : ''}`, t('session.share.share')))) return 0;
  // The question about game assets said how big they are.
  if (!asked.length && total > BIG_SHARE && !(await confirmDialog(t('session.share.bigWarn', { size: sizeText(total) }), t('session.share.shareAnyway')))) return 0;
  if (asked.length) {
    try {
      await agreeShare(asked.map((i) => i.path));
    } catch (e) {
      toast(t('session.share.refused', { why: e instanceof Error ? e.message : String(e) }), 'bad', 5000);
      return 0;
    }
  }
  let n = 0;
  for (const it of items) {
    if (turn !== shareTurn()) return n;
    // Marked confidential: the host decides for this one item, after a clear warning.
    let confidential = false;
    if (it.confidential) {
      confidential = await confirmDialog(t('session.share.confidentialWarn', { name: it.name }), t('session.share.shareConfidential'));
      if (!confidential) continue;
    }
    try {
      await shareItem(it.path, confidential, it.units);
      n++;
    } catch (e) {
      toast(t('session.share.refused', { why: `${it.name}: ${e instanceof Error ? e.message : String(e)}` }), 'bad', 5000);
    }
  }
  if (data) {
    try {
      if (turn === shareTurn() && (await publishData(data.of))) n++;
    } catch {
      toast(t('session.data.publishFailed'), 'bad');
    }
  }
  if (laps) {
    try {
      if (await publishLaps(laps.name, askedLaps, turn)) n++;
    } catch {
      toast(t('session.data.publishFailed'), 'bad');
    }
  }
  await refreshShareIndex();
  publishRoom();
  if (n) toast(t('session.share.sharedMany', { n }), 'good');
  return n;
}
