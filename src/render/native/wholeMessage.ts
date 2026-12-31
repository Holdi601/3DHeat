/** A message put together, for the tests: as the viewport has it once every part has come. */
import { type MessageBytes } from './messageParts';

export function wholeMessage(m: MessageBytes): Uint8Array {
  if (m instanceof Uint8Array) return m;
  const out = new Uint8Array(m.reduce((n, p) => n + (p instanceof Blob ? p.size : p.byteLength), 0));
  let at = 0;
  for (const p of m) {
    if (p instanceof Blob) throw new Error('a Blob is read a window at a time');
    // Made pieces in ranges that end between two numbers, as the parts may.
    for (let i = 0; i < p.byteLength; i += 7) out.set(p instanceof Uint8Array ? p.subarray(i, i + 7) : p.part(i, Math.min(7, p.byteLength - i)), at + i);
    at += p.byteLength;
  }
  return out;
}
