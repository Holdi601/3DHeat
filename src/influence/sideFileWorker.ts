/**
 * Reads a match's influence side file off the main thread (`sideFile.ts`): from its `.3dheat` container's
 * `influences` member, or a loose `<match>.influences.parquet`.
 */

import { isContainer, openContainer } from '../data/container';
import { INFLUENCE_ROLE, readInfluenceSide } from './sideFileRead';

export interface SideRequest {
  id: number;
  file: File;
  keys: string[];
}

self.onmessage = async (e: MessageEvent<SideRequest>) => {
  const { id, file, keys } = e.data;
  try {
    const f = isContainer(file.name) ? await (await openContainer(file)).member(INFLUENCE_ROLE) : file;
    if (!f) postMessage({ id, status: 'missing', version: '', rows: [] });
    else postMessage({ id, ...(await readInfluenceSide(f, keys)) });
  } catch (err) {
    postMessage({ id, status: 'unreadable', version: '', rows: [], error: err instanceof Error ? err.message : String(err) });
  }
};
