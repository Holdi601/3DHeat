/**
 * The page's side of the World map's data worker: a question and its answer
 * as a promise. Questions that only the newest answer matters for (a dragged
 * band asks many times a second) keep one in hand and one waiting: the ones
 * between are dropped and answer null.
 */

import type { Ask, AskKind } from './dataHost';

type Settle = { resolve: (v: never) => void; reject: (e: Error) => void };

export class DataClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly open = new Map<number, Settle>();
  private readonly lanes = new Map<string, { busy: boolean; next: (() => void) | null; skip: (() => void) | null }>();
  onProgress: ((share: number | null, name: string) => void) | null = null;

  constructor(private readonly start: () => Worker = () => new Worker(new URL('./dataWorker.ts', import.meta.url), { type: 'module' })) {}

  private get w(): Worker {
    if (!this.worker) {
      const w = this.start();
      w.onmessage = (ev: MessageEvent<{ id: number; answer?: unknown; error?: string; progress?: number | null; text?: string }>) => {
        const m = ev.data;
        if (m.progress !== undefined) {
          this.onProgress?.(m.progress, m.text ?? '');
          return;
        }
        const s = this.open.get(m.id);
        this.open.delete(m.id);
        if (!s) return;
        if (m.error !== undefined) s.reject(new Error(m.error));
        else s.resolve(m.answer as never);
      };
      w.onerror = (ev) => {
        // The worker itself failed (memory): every open question ends, the next one starts it afresh.
        for (const s of this.open.values()) s.reject(new Error(ev.message || 'worker'));
        this.open.clear();
        this.worker?.terminate();
        this.worker = null;
        this.onRestart?.();
      };
      this.worker = w;
    }
    return this.worker;
  }

  /** The worker lost what it held. */
  onRestart: (() => void) | null = null;

  ask<K extends AskKind>(kind: K, args: Ask[K]['args'], transfer: Transferable[] = []): Promise<Ask[K]['answer']> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.open.set(id, { resolve: resolve as never, reject });
      this.w.postMessage({ id, kind, args }, transfer);
    });
  }

  /** As `ask`, but in a lane where only the newest waiting question is kept; null when a newer one took its place. */
  latest<K extends AskKind>(lane: string, kind: K, args: Ask[K]['args']): Promise<Ask[K]['answer'] | null> {
    let l = this.lanes.get(lane);
    if (!l) this.lanes.set(lane, (l = { busy: false, next: null, skip: null }));
    const q = l;
    return new Promise((resolve, reject) => {
      const go = () => {
        q.busy = true;
        this.ask(kind, args)
          .then(resolve, reject)
          .finally(() => {
            q.busy = false;
            const n = q.next;
            q.next = q.skip = null;
            n?.();
          });
      };
      if (!q.busy) go();
      else {
        q.skip?.();
        q.next = go;
        q.skip = () => resolve(null);
      }
    });
  }
}

/** One for the page: the data outlives a change of tab. */
export const globeData = new DataClient();
