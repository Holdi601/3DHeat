/** Asks the worker (`worker.ts`); without one (a test), does it here. */

import type { Found } from './find';
import type { Link } from './links';
import type { JoinResult, SameRequest, SameResponse } from './worker';

let worker: Worker | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let seq = 0;
const waiting = new Map<number, { done: (r: SameResponse) => void; progress?: (f: number) => void }>();

/** The recordings it holds are let go of when nothing more is asked. */
const IDLE_MS = 90_000;

type Ask = { op: 'find'; files: File[] } | { op: 'join'; files: File[]; links: Link[] };

function ask(q: Ask, progress?: (f: number) => void): Promise<SameResponse> {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<SameResponse>) => {
      const w = waiting.get(e.data.id);
      if (!w) return;
      if ('progress' in e.data) {
        w.progress?.(e.data.progress);
        return;
      }
      waiting.delete(e.data.id);
      if (!waiting.size) idle = setTimeout(stop, IDLE_MS);
      w.done(e.data);
    };
    worker.onerror = () => stop();
  }
  clearTimeout(idle);
  const id = ++seq;
  return new Promise((done) => {
    waiting.set(id, { done, ...(progress ? { progress } : {}) });
    worker!.postMessage({ ...q, id } as SameRequest);
  });
}

function stop(): void {
  clearTimeout(idle);
  worker?.terminate();
  worker = null;
  for (const [id, w] of waiting) w.done({ id, error: 'stopped' });
  waiting.clear();
}

const here = () => typeof Worker === 'undefined';

export async function findIn(files: File[]): Promise<Found> {
  if (here()) return (await import('./find')).findSame(files);
  const r = await ask({ op: 'find', files });
  return 'found' in r ? r.found : { units: [], groups: [], open: false };
}

export async function joinIn(files: File[], links: Link[], onProgress?: (f: number) => void): Promise<JoinResult> {
  if (here()) return (await import('./find')).joinLinks(files, links, new Map(), onProgress);
  const r = await ask({ op: 'join', files, links }, onProgress);
  if ('result' in r) return r.result;
  throw new Error('error' in r ? r.error : 'stopped');
}
