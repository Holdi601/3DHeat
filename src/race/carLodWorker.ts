/**
 * Builds a car's levels of detail off the page's thread (`carLods.ts`): a level
 * of a finely made car is hundreds of thousands of triangles, tens of
 * milliseconds of arithmetic that would otherwise hold up frames. The car's
 * data is read from the file here too, and kept for the car's other levels.
 */

import { buildLod, type LodCar, type LodMeshes, type LodOptions } from './carLods';

export interface LodRequest {
  id: number;
  blob: Blob;
  car: LodCar & { dataAt: number; dataBytes: number };
  lod: number;
  mirror: boolean;
  opts?: LodOptions;
}

export type LodReply = { id: number; meshes: LodMeshes } | { id: number; error: string };

/** The data of the cars asked for lately, after its gzip: a few, as each is a few megabytes. */
const kept = new Map<string, Promise<ArrayBuffer>>();
const KEEP = 6;

async function dataOf(r: LodRequest): Promise<ArrayBuffer> {
  const key = `${r.car.key}@${r.car.dataAt}`;
  let p = kept.get(key);
  if (!p) {
    const slice = r.blob.slice(r.car.dataAt, r.car.dataAt + r.car.dataBytes);
    p = new Response(slice.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    kept.set(key, p);
    while (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  } else {
    kept.delete(key);
    kept.set(key, p);
  }
  return p;
}

function transfers(m: LodMeshes): ArrayBuffer[] {
  return [...m.body, ...m.lamps, ...m.decals, ...m.wheels.flat()].map((a) => a.buffer as ArrayBuffer);
}

self.onmessage = async (e: MessageEvent<LodRequest>) => {
  const r = e.data;
  try {
    const raw = await dataOf(r);
    if (raw.byteLength !== r.car.rawBytes) throw new Error(`car file: ${r.car.key}: its data is ${raw.byteLength} bytes, not ${r.car.rawBytes}`);
    const meshes = buildLod(raw, r.car, r.lod, r.mirror, r.opts);
    (self as unknown as Worker).postMessage({ id: r.id, meshes } satisfies LodReply, transfers(meshes));
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: r.id, error: err instanceof Error ? err.message : String(err) } satisfies LodReply);
  }
};
