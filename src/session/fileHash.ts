/**
 * The SHA-256 of a file a session sends, taken while it arrives and never with the file whole on the page: a shared map
 * of a gigabyte stood there twice, long collections followed, and one past 2 GB (a browser's longest array) was refused.
 */

import { Sha256 } from './sha256';

/** Up to this size the browser's own hash on the page: a list, a figure. */
const SMALL = 4 << 20;

const hex = (d: ArrayBuffer) => [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** A hash fed a file's pieces in order. `drop` when it is not wanted any more. */
export class FileHash {
  private worker: Worker | null = null;
  private first: Blob | null = null;
  private inline: Sha256 | null = null;
  private last: Promise<void> = Promise.resolve();
  private failed: Error | null = null;
  private tell: { resolve(h: string): void; reject(e: Error): void } | null = null;

  add(piece: Blob): void {
    if (!piece.size) return;
    if (!this.first && !this.worker && !this.inline) {
      this.first = piece;
      return;
    }
    this.begin();
    this.send(piece);
  }

  async hex(): Promise<string> {
    const only = this.first ?? (this.worker || this.inline ? null : new Blob([]));
    if (only && only.size <= SMALL) return hex(await crypto.subtle.digest('SHA-256', await only.arrayBuffer()));
    this.begin();
    if (!this.worker) {
      await this.last;
      return this.inline!.hex();
    }
    try {
      return await new Promise<string>((resolve, reject) => {
        if (this.failed) return reject(this.failed);
        this.tell = { resolve, reject };
        this.worker!.postMessage({});
      });
    } finally {
      this.drop();
    }
  }

  drop(): void {
    this.worker?.terminate();
    this.worker = null;
  }

  private begin(): void {
    if (this.worker || this.inline) return;
    const only = this.first;
    this.first = null;
    if (typeof Worker === 'undefined') this.inline = new Sha256();
    else {
      this.worker = new Worker(new URL('./fileHashWorker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<{ hash?: string; error?: string }>) => {
        if (e.data.hash) this.tell?.resolve(e.data.hash);
        else this.fail(new Error(e.data.error ?? 'not read'));
      };
      this.worker.onerror = (e) => this.fail(new Error(e.message || 'the hash worker did not start'));
    }
    if (only) this.send(only);
  }

  private fail(e: Error): void {
    this.failed ??= e;
    this.tell?.reject(this.failed);
  }

  private send(piece: Blob): void {
    if (this.worker) {
      this.worker.postMessage({ piece });
      return;
    }
    this.last = this.last.then(async () => {
      for (let at = 0; at < piece.size; at += SMALL) this.inline!.update(new Uint8Array(await piece.slice(at, at + SMALL).arrayBuffer()));
    });
  }
}

/** A whole file's SHA-256. */
export function fileSha256(file: Blob): Promise<string> {
  const h = new FileHash();
  h.add(file);
  return h.hex();
}

/** An answer's body as a file, in pieces the browser may keep outside the page's memory, with its SHA-256. */
export async function arrive(res: Response): Promise<{ file: Blob; hash: string }> {
  const parts: Blob[] = [];
  const h = new FileHash();
  try {
    let chunks: BlobPart[] = [], held = 0;
    const flush = () => {
      if (!held) return;
      const b = new Blob(chunks);
      chunks = [];
      held = 0;
      parts.push(b);
      h.add(b);
    };
    const reader = res.body?.getReader();
    for (;;) {
      const { done, value } = (await reader?.read()) ?? { done: true, value: undefined };
      if (done) break;
      chunks.push(value as BlobPart);
      held += value!.byteLength;
      if (held >= 8 << 20) flush();
    }
    flush();
    return { file: parts.length === 1 ? parts[0] : new Blob(parts), hash: await h.hex() };
  } finally {
    h.drop();
  }
}
