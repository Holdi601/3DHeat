/// <reference lib="webworker" />
import { DataHost, transfers, type Asset, type AskKind } from './dataHost';

/** The World map's data off the main thread: one question at a time, answered in order (picture tiles as they get ready) (`dataClient.ts`). */

const URLS: Record<Asset, string> = {
  'countries-50m': new URL('../assets/globe/countries-50m.bin', import.meta.url).href,
  'countries-10m': new URL('../assets/globe/countries-10m.bin', import.meta.url).href,
  'provinces-10m': new URL('../assets/globe/provinces-10m.bin', import.meta.url).href,
  places: new URL('../assets/globe/places.bin', import.meta.url).href,
  population: new URL('../assets/globe/population.bin', import.meta.url).href,
};

const scope = self as unknown as DedicatedWorkerGlobalScope;

const host = new DataHost(
  async (a) => {
    const r = await fetch(URLS[a]);
    if (!r.ok) throw new Error(`${a}: ${r.status}`);
    return r.arrayBuffer();
  },
  (share, text) => scope.postMessage({ progress: share, text }),
);

let chain: Promise<void> = Promise.resolve();

scope.onmessage = (ev: MessageEvent<{ id: number; kind: AskKind; args: never }>) => {
  const { id, kind, args } = ev.data;
  const answerIt = async () => {
    try {
      const answer = await host.on[kind](args);
      scope.postMessage({ id, answer }, transfers(kind, answer));
    } catch (err) {
      scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
    }
  };
  // Picture tiles only read: they do not wait for a count, nor for each other's file reads.
  if (kind === 'gridTile') void answerIt();
  else chain = chain.then(answerIt);
};
