/**
 * The host's loaded laps, shared with the session: a race view of the host is laps, not match data, so without them a
 * member sees the shared cars and no race.
 *
 * As the loaded data is shared (`dataShare.ts`): after the host's Yes the laps go up to its session server, kept there
 * by hash, with a list of the files published last; a member fetches the list, then every file, checks each hash and
 * takes the laps in place of its own. The files hold the laps as the host has them in memory (`race/lapFile.ts`), so
 * nothing of the recordings' other contents, folders or paths is sent, every game's laps go the same way, and the ids
 * the view names (reference, focus, hidden laps, the clock's) are the host's.
 *
 * A file holds some laps, grouped in their order: another lap loaded sends only what is new.
 */

import type { LapTrace } from '../race/lap';
import { decodeLaps, encodeLaps } from '../race/lapFile';
import { useRaceStore } from '../state/raceStore';
import { base, fetchVerified } from './assets';
import { onShareOver, sameTurn, shareTurn } from './shareTurn';
import { fetchFiles, pool, publishBlob, readDataManifest, stillThere, usePublishProgress, type DataManifest, type DataManifestFile, type DataProgress } from './dataShare';

/** A file takes laps until it holds this many bytes of them (as they are in memory; about half of it is sent). */
export const PART_BYTES = 32 << 20;

const bytesOf = (l: LapTrace): number => Object.keys(l.channels).length * l.count * 4;

const FNV = 2166136261;
const mix = (h: number, s: string): number => {
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
};

const tags = new WeakMap<LapTrace, { of: string; tag: string }>();

/** What a lap is, in a few characters: its id, its size and points along its line (not its names: they follow the language and a car file loaded later). */
function lapTag(l: LapTrace): string {
  const of = `${l.id}|${Object.keys(l.channels).length}`;
  const had = tags.get(l);
  if (had?.of === of) return had.tag;
  let h = mix(FNV, `${of}|${l.game}|${l.count}|${Math.fround(l.seconds)}`);
  for (const name of ['x', 'z', 'time', 'speed']) {
    const c = l.channels[name];
    if (c) for (let k = 0; k < 32; k++) h = mix(h, String(c[Math.floor((k * (l.count - 1)) / 31)]));
  }
  const tag = h.toString(36);
  tags.set(l, { of, tag });
  return tag;
}

/** The loaded laps' tag: the same where the same laps are loaded under the same ids, in the same order. '' without laps. */
export function lapsTag(laps: readonly LapTrace[]): string {
  if (!laps.length) return '';
  return `${laps.length.toString(36)}-${mix(mix(FNV, laps.map(lapTag).join(',')), 'laps').toString(36)}-${mix(7, laps.map(lapTag).join(';')).toString(36)}`;
}

/** What sharing the laps sends, about: real laps (Forza, 65 channels) pack to 45 % of their numbers. */
export const lapsBytes = (laps: readonly LapTrace[]): number => Math.round(laps.reduce((n, l) => n + bytesOf(l), 0) * 0.45);

/** The laps in the files they are sent in. */
export function lapParts(laps: readonly LapTrace[], most = PART_BYTES): LapTrace[][] {
  const out: LapTrace[][] = [];
  let held = Infinity;
  for (const l of laps) {
    if (held >= most) {
      out.push([]);
      held = 0;
    }
    out[out.length - 1].push(l);
    held += bytesOf(l);
  }
  return out;
}

/** What the host shared last in this session: which laps, and their list. */
let last: { server: string; tag: string; manifest: string; files: number; size: number } | null = null;
/** Files sent in this session, by the laps in them. */
const sent = new Map<string, { server: string; hash: string; size: number }>();

export function publishedLaps(): { tag: string; manifest: string; files: number; size: number } | null {
  return last && last.server === base() ? last : null;
}

/** The session ended: what was shared in it is not shared in the next. */
export function forgetLapShare(): void {
  last = null;
  sent.clear();
}
onShareOver(forgetLapShare);

/** The host shares `laps`, those it was asked about, whatever is loaded by then; false when there are none. */
export async function publishLaps(name: string, laps: readonly LapTrace[] = useRaceStore.getState().laps, turn = shareTurn()): Promise<boolean> {
  sameTurn(turn);
  if (!laps.length) return false;
  const server = base();
  const tag = lapsTag(laps);
  const parts = lapParts(laps);
  const progress: DataProgress = { done: 0, all: parts.length, bytes: 0, total: lapsBytes(laps) };
  usePublishProgress.setState({ progress: { ...progress } });
  try {
    const files: DataManifestFile[] = new Array(parts.length);
    await pool(parts, 2, async (part, i) => {
      const key = lapsTag(part);
      const had = sent.get(key);
      let got = had && had.server === server && (await stillThere(had.hash)) ? had : null;
      if (!got) {
        const r = await publishBlob(new Blob([(await encodeLaps(part)) as Uint8Array<ArrayBuffer>]), 'shared-laps', turn);
        got = { server, hash: r.hash, size: r.size };
        sent.set(key, got);
      }
      files[i] = { path: `laps-${i + 1}.h3dlaps`, hash: got.hash, size: got.size };
      progress.done++;
      progress.bytes = Math.min(progress.total, progress.bytes + lapsBytes(part));
      usePublishProgress.setState({ progress: { ...progress } });
    });
    const manifest: DataManifest = { format: '3dheat-share', version: 1, kind: 'laps', name, files };
    const m = await publishBlob(new Blob([JSON.stringify(manifest)], { type: 'application/json' }), 'shared-laps-list', turn);
    last = { server, tag, manifest: m.hash, files: files.length, size: files.reduce((n, f) => n + f.size, 0) };
    return true;
  } finally {
    usePublishProgress.setState({ progress: null });
  }
}

/** A member takes the host's laps in place of its own: the list by its hash, then every file of it. */
export async function loadPublishedLaps(manifest: string, onProgress?: (p: DataProgress) => void): Promise<void> {
  const list = readDataManifest(await (await fetchVerified(manifest)).arrayBuffer(), 'laps');
  if (!list) throw new Error('manifest');
  const laps: LapTrace[] = [];
  for (const blob of await fetchFiles(list.files, onProgress)) laps.push(...(await decodeLaps(new Uint8Array(await blob.arrayBuffer()))));
  if (new Set(laps.map((l) => l.id)).size !== laps.length) throw new Error('laps');
  useRaceStore.getState().setLaps(laps);
}
