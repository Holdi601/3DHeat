/**
 * A level's parts' names, classes and reasons as the model worker hands them over: one buffer of names, one of
 * classes and one of reason numbers, with the few distinct reasons beside them. Copied as arrays of strings and
 * objects (31,000 parts) they were a 40 ms frame on the page's thread as the result arrived; as buffers they are
 * handed over, and unpacked in a few milliseconds.
 */

import type { PartClass } from './classify';
import type { Msg } from './msg';

export interface PackedParts {
  /** The names in UTF-8, each ended by a zero byte. */
  names: Uint8Array;
  /** Each part's class, a number in `CLASSES`. */
  classes: Uint8Array;
  /** Each part's reason, a number in `reasons`. */
  reasonOf: Uint32Array;
  /** The distinct reasons. */
  reasons: Msg[];
}

const CLASSES: readonly PartClass[] = ['ground', 'structure', 'water'];

export function packParts(names: readonly string[], classes: readonly PartClass[], reasons: readonly Msg[]): PackedParts {
  const distinct = new Map<string, number>();
  const table: Msg[] = [];
  const reasonOf = new Uint32Array(reasons.length);
  reasons.forEach((r, i) => {
    const key = JSON.stringify(r);
    let at = distinct.get(key);
    if (at === undefined) {
      at = table.length;
      distinct.set(key, at);
      table.push(r);
    }
    reasonOf[i] = at;
  });
  return {
    names: new TextEncoder().encode(names.map((n) => n.replace(/\0/g, '') + '\0').join('')),
    classes: Uint8Array.from(classes, (c) => Math.max(0, CLASSES.indexOf(c))),
    reasonOf,
    reasons: table,
  };
}

export function unpackParts(p: PackedParts, say: (m: Msg) => string): { names: string[]; classes: PartClass[]; reasons: string[] } {
  const text = new TextDecoder().decode(p.names);
  const names = text.length ? text.slice(0, -1).split('\0') : [];
  const classes = Array.from(p.classes, (c) => CLASSES[c] ?? 'ground');
  const said = p.reasons.map(say);
  const reasons = Array.from(p.reasonOf, (r) => said[r] ?? '');
  return { names, classes, reasons };
}

/** The buffers to hand over with a packed table. */
export const partBuffers = (p: PackedParts): ArrayBuffer[] => [p.names.buffer, p.classes.buffer, p.reasonOf.buffer] as ArrayBuffer[];
