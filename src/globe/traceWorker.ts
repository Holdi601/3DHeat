/** One of the workers that read aircraft traces (src/globe/tracesRead.ts). */

import { batchBuffers, readPack, type TracePack } from './tracesRead';

self.onmessage = async (ev: MessageEvent<TracePack>) => {
  try {
    const batch = await readPack(ev.data);
    (self as unknown as Worker).postMessage({ batch }, batchBuffers(batch));
  } catch (err) {
    (self as unknown as Worker).postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};
