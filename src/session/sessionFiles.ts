/**
 * What a session's host shares of a game's maps and models, on a guest's
 * side: held in this page's memory by content hash, for as long as the host
 * shares it and the session lasts, and never written to this browser's
 * storage or this computer's Library. When the host stops sharing, or the
 * session ends, `dropTaken` lets go of it and of everything drawn from it.
 *
 * A model's bytes are read in the figure workers too: by the held file's own
 * address (`heldUrl`), which stops working with the drop.
 */

import type { Level } from '../render/level';
import { useStore } from '../state/store';

/** The browser cache the shared maps and models were kept in before 2026-12: cleared once per page. */
const OLD_CACHE = 'heat3d-assets-v1';

const held = new Map<string, { blob: Blob; url: string | null }>();

/** The items taken from the host, by their manifest's hash. */
interface Taken {
  kind: string;
  game: string;
  hashes: string[];
}
const taken = new Map<string, Taken>();

/** What came along with a host's level (its layouts), and how to take that back, by the level's manifest. */
const besideLevel = new Map<string, () => void>();

export function holdFile(hash: string, blob: Blob): void {
  if (!held.has(hash)) held.set(hash, { blob, url: null });
}

export const heldFile = (hash: string): Blob | null => held.get(hash)?.blob ?? null;

/** The held file's address for this page and its workers; '' when it is not held. */
export function heldUrl(hash: string): string {
  const h = held.get(hash);
  if (!h) return '';
  return (h.url ??= URL.createObjectURL(h.blob));
}

/** An item of the host's is in use here (its files are held). */
export function noteTaken(manifest: string, item: { kind: string; game: string }, hashes: string[]): void {
  taken.set(manifest, { kind: item.kind, game: item.game, hashes: [manifest, ...hashes] });
}

export const takenItems = (): { manifest: string; kind: string; game: string }[] => [...taken].map(([manifest, t]) => ({ manifest, kind: t.kind, game: t.game }));

/** The level just put on screen came from the host as the item `manifest`; `undo` takes back what came with it. */
export function noteHostLevel(manifest: string, undo: () => void): void {
  useStore.getState().patchLevel({ fromHost: manifest });
  besideLevel.set(manifest, undo);
}

/** The level is the host's: not one to keep on this computer. */
export const isHostLevel = (level: Level | null): boolean => level?.kind === 'model' && !!level.fromHost;

/**
 * Lets go of the taken items not in `keep` (the manifests still shared, or loaded in their place): the files, the map
 * on screen, the models, cars and names drawn from them. Returns the kinds that went.
 */
export async function dropTaken(keep: ReadonlySet<string> = new Set()): Promise<string[]> {
  const gone = [...taken].filter(([m]) => !keep.has(m));
  if (!gone.length) return [];
  for (const [m] of gone) taken.delete(m);
  // Another item of the same game and kind still here (a pack shared again with more of its models) keeps its place.
  const still = new Set([...taken.values()].map((t) => `${t.kind}|${t.game}`));
  const kinds = gone.filter(([, t]) => !still.has(`${t.kind}|${t.game}`)).map(([, t]) => t);
  for (const [m] of gone) {
    const level = useStore.getState().level;
    if (level?.kind === 'model' && level.fromHost === m) useStore.getState().setLevel(null);
    besideLevel.get(m)?.();
    besideLevel.delete(m);
  }
  const packs = kinds.filter((t) => ['catalog', 'model-pack', 'cars', 'figure-pack'].includes(t.kind));
  if (packs.length) {
    const { removeSharedPacks } = await import('./sharedPacks');
    await removeSharedPacks(packs);
  }
  // Counted now: another item may have come in while the packs went.
  const left = new Set([...taken.values()].flatMap((t) => t.hashes));
  for (const [hash, h] of held) {
    if (left.has(hash)) continue;
    if (h.url) URL.revokeObjectURL(h.url);
    held.delete(hash);
  }
  return kinds.map((t) => t.kind);
}

/** How much is held, for probes and tests. */
export const heldBytes = (): number => [...held.values()].reduce((a, h) => a + h.blob.size, 0);

/** Clears what an earlier version kept of hosts' maps and models in this browser. */
export async function clearOldAssets(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    await caches.delete(OLD_CACHE);
  } catch {
    /* no storage in this browser (a private window): nothing was kept */
  }
}
