/**
 * View messages too big for one: cut into pieces that each fit, and put together again by whoever gets them. A piece
 * is a view message like any other, `{ big: { id, i, n, k, part } }`; an app that does not know them finds no slice in
 * one and leaves it alone.
 *
 * What comes is nobody's word: a member has at most `OPEN` messages in the making here, each of at most `MAX_WHOLE`
 * characters in at most `MAX_PIECES`, its pieces in their order (the line keeps it) and within `OPEN_MS` of each other.
 */

/** The biggest message, characters: thousands of matches named. */
export const MAX_WHOLE = 1_000_000;
const MAX_PIECES = 128;
const OPEN = 2;
const OPEN_MS = 30_000;
/** Members with pieces half come at one time. */
const FROM = 64;

type BigKind = 'change' | 'state' | 'ask';
const KINDS: readonly string[] = ['change', 'state', 'ask'];

const enc = new TextEncoder();
/** The text's bytes on the line. */
export const utf8 = (s: string): number => enc.encode(s).length;

/** `json` as pieces of at most `bytes` each. */
export function cutBig(json: string, id: number, kind: BigKind, bytes: number): string[] {
  const parts: string[] = [];
  const room = bytes - 200;
  for (let at = 0; at < json.length; ) {
    let n = Math.min(json.length - at, room);
    while (n > 1 && utf8(JSON.stringify(json.slice(at, at + n))) > room) n = Math.floor(n * 0.7);
    parts.push(json.slice(at, at + n));
    at += n;
  }
  return parts.map((part, i) => JSON.stringify({ big: { id, i, n: parts.length, k: kind, part } }));
}

interface Open {
  id: number;
  n: number;
  kind: BigKind;
  parts: string[];
  size: number;
  at: number;
}

export class BigParts {
  private open = new Map<number, Open[]>();

  /** A message from `from`: undefined when it is no piece, null for a piece that makes nothing whole yet. */
  take(from: number, json: string, now: number): { kind: BigKind; json: string } | null | undefined {
    if (!json.startsWith('{"big":')) return undefined;
    let b: { id?: unknown; i?: unknown; n?: unknown; k?: unknown; part?: unknown } | null;
    try {
      b = (JSON.parse(json) as { big: typeof b }).big;
    } catch {
      return null;
    }
    if (!b || typeof b !== 'object' || !Number.isSafeInteger(b.id) || !Number.isSafeInteger(b.i) || !Number.isSafeInteger(b.n) || typeof b.part !== 'string' || typeof b.k !== 'string' || !KINDS.includes(b.k)) return null;
    const { id, i, n, part } = b as { id: number; i: number; n: number; part: string };
    if (n < 1 || n > MAX_PIECES || i < 0 || i >= n) return null;
    let mine = (this.open.get(from) ?? []).filter((o) => now - o.at < OPEN_MS);
    let o = mine.find((x) => x.id === id);
    if (i === 0) {
      mine = mine.filter((x) => x !== o);
      o = { id, n, kind: b.k as BigKind, parts: [], size: 0, at: now };
      mine.push(o);
      if (mine.length > OPEN) mine.shift();
    }
    // One missed, or more than a message may be: what came of it goes.
    if (o && (o.n !== n || o.parts.length !== i || o.size + part.length > MAX_WHOLE + 1000)) {
      mine = mine.filter((x) => x !== o);
      o = undefined;
    }
    if (o) {
      o.parts.push(part);
      o.size += part.length;
      o.at = now;
      if (o.parts.length === n) mine = mine.filter((x) => x !== o);
    }
    this.open.delete(from);
    if (mine.length) this.open.set(from, mine);
    if (this.open.size > FROM) this.open.delete(this.open.keys().next().value!);
    return o && o.parts.length === n ? { kind: o.kind, json: o.parts.join('') } : null;
  }

  drop(from: number): void {
    this.open.delete(from);
  }

  clear(): void {
    this.open.clear();
  }
}
