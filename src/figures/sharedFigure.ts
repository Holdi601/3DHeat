/**
 * A unit model of a pack a session's host shared, made into its pack figure
 * where it is asked for (the page or the pack worker): read from this
 * browser's cache of shared files by its SHA-256, checked again, and turned
 * into the figure as the servers turn a local pack's units
 * (`figureFromModelGlb`, then the pack figure's encoding). The address is
 * `shared:<sha256>:<scale>` (`session/sharedPacks.ts`). A figure of a shared
 * figure pack is a file of its own already, the figure as the pack has it:
 * `shared-figure:<sha256>`.
 */

import { encodePackFigure, type PackFigure } from './figurepackBin';
import { figureFromModelGlb } from './modelpack';

/** The cache the session's shared files are kept in (`session/assets.ts`). */
export const SHARED_CACHE = 'heat3d-assets-v1';
export const sharedCacheKey = (hash: string) => `https://heat3d.invalid/a/${hash}`;

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sharedFigureBytes(at: string): Promise<Uint8Array | null> {
  const m = /^shared(?::([0-9a-f]{64}):([0-9.]+)|-figure:([0-9a-f]{64}))$/.exec(at);
  if (!m || typeof caches === 'undefined') return null;
  const hash = m[1] ?? m[3];
  try {
    const hit = await (await caches.open(SHARED_CACHE)).match(sharedCacheKey(hash));
    if (!hit) return null;
    const buf = await hit.arrayBuffer();
    if ((await sha256Hex(buf)) !== hash) return null;
    if (m[3]) return encodePackFigure(JSON.parse(new TextDecoder().decode(buf)) as PackFigure);
    const scale = Number(m[2]);
    return encodePackFigure(figureFromModelGlb(new Uint8Array(buf), scale > 0 ? scale : 1));
  } catch {
    return null;
  }
}
