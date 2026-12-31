/**
 * One file's SHA-256 off the page (`fileHash.ts`): its pieces in order, each read here and let go. A file that comes as
 * one piece of moderate size is given to the browser's own hash, which is several times faster.
 */

import { Sha256 } from './sha256';

/** Read at a time. */
const READ = 8 << 20;
/** One piece up to this size is hashed whole. */
export const WHOLE = 256 << 20;

const hash = new Sha256();
let one: Blob | null = null;
let fed = false;
let last: Promise<void> = Promise.resolve();

async function take(b: Blob): Promise<void> {
  for (let at = 0; at < b.size; at += READ) hash.update(new Uint8Array(await b.slice(at, at + READ).arrayBuffer()));
}

async function end(): Promise<string> {
  if (!one) return hash.hex();
  if (one.size <= WHOLE) {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', await one.arrayBuffer()));
    return [...d].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  await take(one);
  return hash.hex();
}

self.onmessage = (e: MessageEvent<{ piece?: Blob }>) => {
  const { piece } = e.data;
  last = last.then(async () => {
    if (!piece) {
      self.postMessage({ hash: await end() });
      return;
    }
    if (!fed) {
      fed = true;
      one = piece;
      return;
    }
    if (one) await take(one);
    one = null;
    await take(piece);
  });
  last.catch((err) => self.postMessage({ error: err instanceof Error ? err.message : String(err) }));
};
