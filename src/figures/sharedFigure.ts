/**
 * A unit model of a pack a session's host shared, made into its pack figure
 * where it is asked for (the page or the pack worker): read from the page's
 * memory by its own address (`session/sessionFiles.ts`; gone once the host
 * stops sharing it), checked by its SHA-256 again, and turned
 * into the figure as the servers turn a local pack's units
 * (`figureFromModelGlb`, then the pack figure's encoding). The address is
 * `shared:<sha256>:<scale>:<address>` (`session/sharedPacks.ts`). A figure of a shared
 * figure pack is a file of its own already, the figure as the pack has it:
 * `shared-figure:<sha256>:<address>`.
 */

import { encodePackFigure, type PackFigure } from './figurepackBin';
import { figureFromModelGlb } from './modelpack';

/** The parts of a shared file's address: its hash, a model's scale, and where its bytes are; null for another address. */
export function sharedAt(at: string): { hash: string; scale: number; figure: boolean; url: string } | null {
  const m = /^shared(?::([0-9a-f]{64}):([0-9.]+)|-figure:([0-9a-f]{64})):(blob:.+)$/.exec(at);
  if (!m) return null;
  const scale = Number(m[2]);
  return { hash: m[1] ?? m[3], scale: scale > 0 ? scale : 1, figure: !!m[3], url: m[4] };
}

/** A shared file's bytes, checked; null once it is no longer shared. */
export async function sharedBytes(at: string): Promise<Uint8Array | null> {
  const s = sharedAt(at);
  if (!s) return null;
  try {
    const buf = await (await fetch(s.url)).arrayBuffer();
    return (await sha256Hex(buf)) === s.hash ? new Uint8Array(buf) : null;
  } catch {
    return null;
  }
}

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sharedFigureBytes(at: string): Promise<Uint8Array | null> {
  const s = sharedAt(at);
  const buf = s && (await sharedBytes(at));
  if (!s || !buf) return null;
  try {
    return encodePackFigure(s.figure ? (JSON.parse(new TextDecoder().decode(buf)) as PackFigure) : figureFromModelGlb(buf, s.scale));
  } catch {
    return null;
  }
}
