/**
 * A column of text kept as numbers: each different text once, and per row the number of its text, in one, two or four
 * bytes. A recording says the same few names on millions of rows; as a string per row that is a pointer each in the
 * JavaScript heap, which every collection walks.
 */

import { ownText } from './ownText';

/** Room for `n` ids of `words` texts, in as few bytes as those need. */
export const idsFor = (words: number, n: number) => (words <= 256 ? new Uint8Array(n) : words <= 65_536 ? new Uint16Array(n) : new Uint32Array(n));

export class Words {
  constructor(
    readonly ids: Uint8Array | Uint16Array | Uint32Array,
    readonly words: readonly string[],
  ) {}

  get length(): number {
    return this.ids.length;
  }

  at(i: number): string {
    return this.words[this.ids[i]];
  }

  /** `n` rows, `texts` on the rows named and '' on the others. */
  static few(n: number, rows: Uint32Array, texts: readonly string[]): Words {
    const words = [...new Set(['', ...texts])];
    const id = new Map(words.map((w, i) => [w, i]));
    const ids = idsFor(words.length, n);
    rows.forEach((r, k) => (ids[r] = id.get(texts[k])!));
    return new Words(ids, words);
  }

  /** The column with `texts` put in, each before the row `before` names (going up). */
  inserted(before: Uint32Array, texts: readonly string[]): Words {
    const wanted = new Set(texts);
    const id = new Map<string, number>();
    const words = this.words.slice();
    words.forEach((w, i) => wanted.has(w) && id.set(w, i));
    for (const w of wanted) if (!id.has(w)) id.set(w, words.push(w) - 1);
    return new Words(inserted(this.ids, idsFor(words.length, this.length + before.length), before, texts.map((w) => id.get(w)!)), words);
  }

  /** A string per row, for a small table. */
  all(): string[] {
    return Array.from(this.ids, (id) => this.words[id]);
  }

  /**
   * As a block holds a category column: ids counted in the order the texts first come, texts no row has left out.
   */
  inOrder(): { ids: Uint32Array; labels: string[] } {
    const to = new Int32Array(this.words.length).fill(-1);
    const labels: string[] = [];
    const ids = new Uint32Array(this.ids.length);
    for (let i = 0; i < ids.length; i++) {
      const w = this.ids[i];
      if (to[w] < 0) {
        to[w] = labels.length;
        labels.push(this.words[w]);
      }
      ids[i] = to[w];
    }
    return { ids, labels };
  }
}

/** A column of numbers most rows have none of: the rows that have one, going up, and theirs. The others read NaN. */
export class FewNumbers {
  constructor(
    readonly length: number,
    readonly rows: Uint32Array,
    readonly values: Float64Array,
  ) {}

  at(i: number): number {
    let a = 0;
    let b = this.rows.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (this.rows[m] < i) a = m + 1;
      else b = m;
    }
    return this.rows[a] === i ? this.values[a] : NaN;
  }

  /** The column with a number for every row. */
  all(): Float64Array {
    const out = new Float64Array(this.length).fill(NaN);
    this.rows.forEach((r, k) => (out[r] = this.values[k]));
    return out;
  }
}

/** What a column of a table has on a row. */
export const valueAt = (d: Float64Array | readonly string[] | Words | FewNumbers, i: number): number | string => (d instanceof Words || d instanceof FewNumbers ? d.at(i) : d[i]);

/** `from` with `values` put in, each before the row of `from` that `before` names (going up), written to `into`. */
export function inserted<T extends Float64Array | Uint8Array | Uint16Array | Uint32Array>(from: Float64Array | Uint8Array | Uint16Array | Uint32Array, into: T, before: Uint32Array, values: ArrayLike<number>): T {
  let at = 0;
  for (let k = 0; k <= before.length; k++) {
    const to = k < before.length ? before[k] : from.length;
    into.set(from.subarray(at, to), at + k);
    if (k < before.length) into[to + k] = values[k];
    at = to;
  }
  return into;
}

/** Rows in one piece of a column being built. */
const PIECE = 1 << 16;

type Ids = Uint8Array | Uint16Array | Uint32Array;

/** A `Words` column a row at a time. */
export class WordsBuilder {
  readonly words: string[] = [];
  private readonly map = new Map<string, number>();
  private readonly pieces: Ids[] = [];
  private piece: Ids | null = null;
  private n = 0;

  /** `before`: rows already there without this column; they read `empty`. */
  constructor(
    private readonly before = 0,
    empty = '',
  ) {
    if (before) this.id(empty);
  }

  /** The number of a text, for `push`; kept from here on. */
  id(s: string): number {
    const hit = this.map.get(s);
    if (hit !== undefined) return hit;
    const own = ownText(s);
    const id = this.words.length;
    this.words.push(own);
    this.map.set(own, id);
    return id;
  }

  /** The next row's text. */
  add(s: string): void {
    this.push(this.id(s));
  }

  push(id: number): void {
    const at = this.n % PIECE;
    if (at === 0) {
      this.piece = new (this.width(this.words.length))(PIECE);
      this.pieces.push(this.piece);
    } else if (id > 0xffff ? this.piece!.BYTES_PER_ELEMENT < 4 : id > 0xff && this.piece!.BYTES_PER_ELEMENT < 2) {
      const wider = new (this.width(id + 1))(PIECE);
      wider.set(this.piece!);
      this.piece = this.pieces[this.pieces.length - 1] = wider;
    }
    this.piece![at] = id;
    this.n++;
  }

  private width(words: number): Uint8ArrayConstructor | Uint16ArrayConstructor | Uint32ArrayConstructor {
    return words <= 0x100 ? Uint8Array : words <= 0x10000 ? Uint16Array : Uint32Array;
  }

  finish(): Words {
    const ids = new (this.width(this.words.length))(this.before + this.n);
    let at = this.before;
    for (let k = 0; k < this.pieces.length; k++) {
      const left = this.before + this.n - at;
      ids.set(left < PIECE ? this.pieces[k].subarray(0, left) : this.pieces[k], at);
      at += PIECE;
      this.pieces[k] = NO_IDS;
    }
    this.pieces.length = 0;
    return new Words(ids, this.words);
  }
}
const NO_IDS = new Uint8Array(0);

/** A column of doubles a row at a time, without knowing how many: pieces, put together once at the end. */
export class NumbersBuilder {
  private readonly pieces: Float64Array[] = [];
  private piece: Float64Array | null = null;
  private n = 0;

  /** `before`: rows already there without this column; they read NaN. */
  constructor(private readonly before = 0) {}

  get length(): number {
    return this.before + this.n;
  }

  push(v: number): void {
    const at = this.n % PIECE;
    if (at === 0) this.pieces.push((this.piece = new Float64Array(PIECE)));
    this.piece![at] = v;
    this.n++;
  }

  finish(): Float64Array {
    const total = this.before + this.n;
    const out = new Float64Array(total);
    out.fill(NaN, 0, this.before);
    let at = this.before;
    for (let k = 0; k < this.pieces.length; k++) {
      const left = total - at;
      out.set(left < PIECE ? this.pieces[k].subarray(0, left) : this.pieces[k], at);
      at += PIECE;
      this.pieces[k] = NO_NUMBERS;
    }
    this.pieces.length = 0;
    return out;
  }
}
const NO_NUMBERS = new Float64Array(0);
