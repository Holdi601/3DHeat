/**
 * A column of text kept as numbers: each different text once, and per row the number of its text, in one, two or four
 * bytes. A recording says the same few names on millions of rows; as a string per row that is a pointer each in the
 * JavaScript heap, which every collection walks.
 */

import { ownText } from './ownText';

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
